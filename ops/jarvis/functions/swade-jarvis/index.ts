// Swade Jarvis worker API (added 2026-12-22). Same pattern as swade-video-prada.
// Workers (Prada RTX 5080 first) pull OpenJarvis jobs; nothing on Prada is exposed to the internet.
//   POST {action:"claim", worker}                     -> next queued job or {job:null}
//   POST {action:"complete", worker, id, result, model, seconds}
//   POST {action:"fail", worker, id, error, retry?}
//   POST {action:"heartbeat", worker, info}
//   GET  ?worker=<name>                               -> queue counts + worker heartbeats
// Auth: Bearer <worker token>; only its SHA-256 is stored (swadebase_ops.jarvis_workers.token_sha256).
// Heavy jobs go to Prada only 22:00-06:00 America/Chicago (founder rule); light jobs any time it is online.
import { sha256Hex, timingSafeEqual } from '../_swade-video/core.ts';
import { db, errorResponse, json } from '../_swade-video/runtime.ts';

class Http extends Error { constructor(public status: number, msg: string) { super(msg); } }
const UUID = /^[0-9a-f-]{36}$/i;
const NAME = /^[a-z0-9-]{3,40}$/;
const STALE_CLAIM = '15 minutes';
const MAX_ATTEMPTS = 3;

async function auth(req: Request, worker: string) {
  if (!NAME.test(worker)) throw new Http(400, 'Bad worker');
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new Http(401, 'Unauthorized');
  const [row] = await db()`select token_sha256 from swadebase_ops.jarvis_workers where name = ${worker} and enabled`;
  if (!row?.token_sha256 || !timingSafeEqual(await sha256Hex(token), String(row.token_sha256))) throw new Http(401, 'Unauthorized');
}

function heavyWindow(): boolean {
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  return hm >= '22:00' || hm < '06:00';
}

async function claim(worker: string, waitMs = 0) {
  const sql = db();
  await sql`update swadebase_ops.jarvis_jobs set status = case when attempts >= ${MAX_ATTEMPTS} then 'failed' else 'queued' end,
      error = case when attempts >= ${MAX_ATTEMPTS} then 'worker did not finish after ' || attempts || ' tries' else error end,
      worker = null where status = 'claimed' and claimed_at < now() - ${STALE_CLAIM}::interval`;
  const heavyOk = heavyWindow();
  // Long-poll: hold the request open (checking every 400 ms) so a new job is picked up within a fraction of a second.
  const deadline = Date.now() + Math.min(Math.max(0, waitMs), 25000);
  for (;;) {
    const [job] = await sql`update swadebase_ops.jarvis_jobs set status = 'claimed', claimed_at = now(), attempts = attempts + 1,
        worker = ${worker}, error = null
      where id = (select id from swadebase_ops.jarvis_jobs where status = 'queued' and (${heavyOk} or not heavy)
                  order by priority, created_at for update skip locked limit 1)
      returning id, prompt, system_prompt, agent, heavy, max_tokens, attempts`;
    if (job || Date.now() >= deadline) return { job: job ?? null, heavy_window: heavyOk };
    await new Promise((r) => setTimeout(r, 100)); // 100 ms: live voice has a 1.5 s budget
  }
}

async function complete(worker: string, id: string, result: string, model: string, seconds: number | null) {
  const [row] = await db()`update swadebase_ops.jarvis_jobs set status = 'done', finished_at = now(), result = ${result.slice(0, 60000)},
      model = ${model.slice(0, 120)}, meta = meta || (${JSON.stringify({ seconds })})::text::jsonb
    where id = ${id} and status = 'claimed' and worker = ${worker} returning id`;
  if (!row) throw new Http(409, 'That job is no longer claimed by this worker');
  return { ok: true, id };
}

async function fail(worker: string, id: string, error: string, retry: boolean) {
  const [row] = await db()`update swadebase_ops.jarvis_jobs
    set status = case when ${retry} and attempts < ${MAX_ATTEMPTS} then 'queued' else 'failed' end,
        worker = case when ${retry} and attempts < ${MAX_ATTEMPTS} then null else worker end,
        error = ${error.slice(0, 1000)},
        finished_at = case when ${retry} and attempts < ${MAX_ATTEMPTS} then null else now() end
    where id = ${id} and status = 'claimed' and worker = ${worker} returning id, status`;
  return { ok: !!row, ...(row ?? {}) };
}

async function overview() {
  const counts = await db()`select status, count(*)::int as n from swadebase_ops.jarvis_jobs group by status`;
  const workers = await db()`select name, role, enabled, last_heartbeat, info from swadebase_ops.jarvis_workers order by role`;
  return { counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), workers, heavy_window: heavyWindow() };
}

Deno.serve(async (req) => {
  try {
    if (req.method === 'GET') {
      await auth(req, new URL(req.url).searchParams.get('worker') ?? '');
      return json(await overview());
    }
    if (req.method !== 'POST') throw new Http(405, 'Use GET or POST');
    const b = await req.json().catch(() => ({})) as Record<string, unknown>;
    const worker = String(b.worker ?? '');
    await auth(req, worker);
    const id = String(b.id ?? '');
    switch (b.action) {
      case 'claim': return json(await claim(worker, Number(b.wait_ms) || 0));
      case 'complete': {
        if (!UUID.test(id)) throw new Http(400, 'Bad id');
        const s = Number(b.seconds);
        return json(await complete(worker, id, String(b.result ?? ''), String(b.model ?? ''), Number.isFinite(s) && s >= 0 ? s : null));
      }
      case 'fail':
        if (!UUID.test(id)) throw new Http(400, 'Bad id');
        return json(await fail(worker, id, String(b.error ?? 'worker failed'), b.retry === true));
      case 'heartbeat': {
        const info = typeof b.info === 'object' && b.info ? b.info : {};
        await db()`update swadebase_ops.jarvis_workers set last_heartbeat = now(), info = (${JSON.stringify(info)})::text::jsonb where name = ${worker}`;
        return json({ ok: true, heavy_window: heavyWindow() });
      }
      default: throw new Http(400, 'Unknown action');
    }
  } catch (e) {
    if (e instanceof Http) return json({ error: e.message }, e.status);
    return errorResponse(e);
  }
});
