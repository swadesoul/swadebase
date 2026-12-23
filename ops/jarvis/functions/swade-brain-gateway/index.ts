// SSS Brain gateway (added 2026-12-22). OpenAI-compatible: SSS Brain points SSSBRAIN_AI_BASE_URL here.
// - Fast/everyday chat (model == caller.jarvis_alias, e.g. "jarvis-everyday") goes to OpenJarvis on Prada (RTX 5080, no
//   outside credit) when Prada is online and the request is plain text. If Prada is offline, busy past jarvis_wait_ms,
//   or the request needs tools / structured output / images, it goes to OpenAI as caller.fallback_model (gpt-5.4-mini).
// - Everything else (main model, embeddings, audio, images, models list) passes straight through to OpenAI.
// Auth: the caller's bearer is its own OpenAI key; only its SHA-256 is stored here, and it is forwarded only to OpenAI.
import { sha256Hex, timingSafeEqual } from '../_swade-video/core.ts';
import { db, json } from '../_swade-video/runtime.ts';
import { completionResponse, fallbackBody, jarvisBlocker, maxTokens, toJarvisPrompt, upstreamPath, type ChatBody } from './logic.ts';

const OPENAI = 'https://api.openai.com/v1';
const PRADA_FRESH_S = 120;
const FORWARD_HEADERS = ['authorization', 'content-type', 'accept', 'openai-beta', 'openai-organization', 'openai-project'];

// upstream_base: where non-Jarvis traffic goes for this caller (OpenAI for SSS Brain; SWADEBASE's own LLM adapter for Brainiak).
type Caller = { name: string; jarvis_alias: string; fallback_model: string; jarvis_wait_ms: number; upstream_base: string };

async function caller(req: Request): Promise<Caller | null> {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const h = await sha256Hex(token);
  const rows = await db()`select name, token_sha256, jarvis_alias, fallback_model, jarvis_wait_ms, upstream_base
    from swadebase_ops.brain_gateway_callers where enabled`;
  const row = rows.find((r) => timingSafeEqual(h, String(r.token_sha256)));
  return row ? (row as unknown as Caller) : null;
}

function log(c: string, path: string, model: string | undefined, routed: string, reason: string | null, ms: number, status: number) {
  db()`insert into swadebase_ops.brain_gateway_log (caller, path, requested_model, routed_to, reason, ms, status)
    values (${c}, ${path}, ${model ?? null}, ${routed}, ${reason}, ${ms}, ${status})`.catch(() => {});
}

async function toOpenAI(req: Request, path: string, body: BodyInit | null, base: string = OPENAI): Promise<Response> {
  const headers = new Headers();
  for (const k of FORWARD_HEADERS) { const v = req.headers.get(k); if (v) headers.set(k, v); }
  const r = await fetch(`${base.replace(/\/+$/, '')}/${path}${new URL(req.url).search}`, { method: req.method, headers, body, signal: req.signal });
  const out = new Headers();
  for (const k of ['content-type', 'cache-control', 'x-request-id', 'openai-processing-ms']) { const v = r.headers.get(k); if (v) out.set(k, v); }
  return new Response(r.body, { status: r.status, headers: out });
}

async function pradaOnline(): Promise<boolean> {
  const [p] = await db()`select enabled, extract(epoch from now() - last_heartbeat) as age from swadebase_ops.jarvis_workers where name = 'prada'`;
  return !!p?.enabled && p.age != null && Number(p.age) < PRADA_FRESH_S;
}

async function askJarvis(c: Caller, body: ChatBody): Promise<{ text: string; model: string } | null> {
  const { system, prompt } = toJarvisPrompt(body.messages as unknown[]);
  const [job] = await db()`insert into swadebase_ops.jarvis_jobs (prompt, system_prompt, max_tokens, priority, requested_by, source)
    values (${prompt}, ${system}, ${maxTokens(body)}, 1, ${'gateway:' + c.name}, 'sssbrain-gateway') returning id`;
  const deadline = Date.now() + c.jarvis_wait_ms;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    const [j] = await db()`select status, worker, result, model from swadebase_ops.jarvis_jobs where id = ${job.id}`;
    if (j?.status === 'done' && String(j.result ?? '').trim()) return { text: String(j.result), model: `jarvis/${j.worker}/${j.model}` };
    if (j?.status === 'failed' || j?.status === 'canceled') return null;
  }
  // Too slow: take it back if nobody started it; a claimed job just finishes unused.
  await db()`update swadebase_ops.jarvis_jobs set status = 'canceled', finished_at = now(), error = 'gateway timeout, answered by OpenAI'
    where id = ${job.id} and status = 'queued'`;
  return null;
}

Deno.serve(async (req) => {
  const t0 = Date.now();
  const path = upstreamPath(new URL(req.url).pathname);
  if (!path) return json({ error: { message: 'Use /v1/<endpoint>' } }, 404);
  const c = await caller(req).catch(() => null);
  if (!c) return json({ error: { message: 'Unauthorized', type: 'invalid_request_error' } }, 401);

  if (req.method === 'POST' && path === 'chat/completions') {
    const raw = await req.text();
    let body: ChatBody;
    try { body = JSON.parse(raw); } catch { return json({ error: { message: 'Invalid JSON body' } }, 400); }
    if (body.model === c.jarvis_alias) {
      let reason = jarvisBlocker(body);
      if (!reason && !(await pradaOnline())) reason = 'prada_offline';
      if (!reason) {
        const a = await askJarvis(c, body).catch(() => null);
        if (a) { log(c.name, path, body.model, 'jarvis:prada', null, Date.now() - t0, 200); return completionResponse(body, a.text, a.model); }
        reason = 'jarvis_slow_or_failed';
      }
      const r = await toOpenAI(req, path, JSON.stringify(fallbackBody(body, c.fallback_model)), c.upstream_base);
      log(c.name, path, body.model, 'openai-fallback', reason, Date.now() - t0, r.status);
      return r;
    }
    const r = await toOpenAI(req, path, raw, c.upstream_base);
    log(c.name, path, body.model, 'openai', null, Date.now() - t0, r.status);
    return r;
  }
  const r = await toOpenAI(req, path, req.method === 'GET' || req.method === 'HEAD' ? null : await req.arrayBuffer(), c.upstream_base);
  log(c.name, path, undefined, 'openai', null, Date.now() - t0, r.status);
  return r;
});
