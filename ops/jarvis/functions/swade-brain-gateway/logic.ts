// Pure routing logic for swade-brain-gateway (testable without a database).
export type ChatBody = Record<string, unknown> & { model?: string; messages?: unknown[]; stream?: boolean };

const MAX_JARVIS_CHARS = 12000;

function partText(p: unknown): { text: string; image: boolean } {
  if (typeof p === 'string') return { text: p, image: false };
  if (p && typeof p === 'object') {
    const o = p as Record<string, unknown>;
    if (o.type === 'text' && typeof o.text === 'string') return { text: o.text, image: false };
    if (o.type === 'image_url' || o.type === 'input_image' || o.type === 'input_audio' || o.type === 'file') return { text: '', image: true };
  }
  return { text: '', image: false };
}

export function messageText(m: unknown): { role: string; text: string; media: boolean } {
  const o = (m ?? {}) as Record<string, unknown>;
  const role = String(o.role ?? 'user');
  const c = o.content;
  if (typeof c === 'string') return { role, text: c, media: false };
  if (Array.isArray(c)) {
    const parts = c.map(partText);
    return { role, text: parts.map((p) => p.text).join(''), media: parts.some((p) => p.image) };
  }
  return { role, text: '', media: c != null };
}

/** Why a fast-model chat request must stay on OpenAI, or null when Jarvis can answer it. */
export function jarvisBlocker(body: ChatBody): string | null {
  if (body.tools || body.functions || body.tool_choice || body.function_call) return 'tools';
  const rf = body.response_format as Record<string, unknown> | undefined;
  if (rf && rf.type && rf.type !== 'text') return 'structured_output';
  if (typeof body.n === 'number' && body.n > 1) return 'n>1';
  if (!Array.isArray(body.messages) || !body.messages.length) return 'no_messages';
  let chars = 0;
  for (const m of body.messages) {
    const t = messageText(m);
    if (t.media) return 'media';
    if (t.role === 'tool' || t.role === 'function') return 'tools';
    if ((m as Record<string, unknown>).tool_calls) return 'tools';
    chars += t.text.length;
  }
  if (chars > MAX_JARVIS_CHARS) return 'too_long';
  return null;
}

/** Turn an OpenAI messages array into a Jarvis system prompt + single prompt. */
export function toJarvisPrompt(messages: unknown[]): { system: string | null; prompt: string } {
  const all = messages.map(messageText);
  const system = all.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => m.text).join('\n\n').slice(0, 8000);
  const convo = all.filter((m) => m.role !== 'system' && m.role !== 'developer');
  const last = convo[convo.length - 1];
  const history = convo.slice(0, -1).slice(-8)
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.text}`).join('\n');
  const prompt = history ? `Conversation so far:\n${history}\n\nUser: ${last?.text ?? ''}` : (last?.text ?? '');
  return { system: system || null, prompt: prompt.slice(0, 20000) };
}

export function maxTokens(body: ChatBody): number {
  const v = Number(body.max_completion_tokens ?? body.max_tokens ?? 800);
  return Number.isFinite(v) ? Math.min(Math.max(1, Math.floor(v)), 4000) : 800;
}

/** Body for the OpenAI fallback: newer OpenAI models (gpt-5*, o*) reject max_tokens and want max_completion_tokens. */
export function fallbackBody(body: ChatBody, model: string): ChatBody {
  const out: ChatBody = { ...body, model };
  if (/^(gpt-5|o\d)/i.test(model) && out.max_tokens != null) {
    if (out.max_completion_tokens == null) out.max_completion_tokens = out.max_tokens;
    delete out.max_tokens;
  }
  return out;
}

/** OpenAI-shaped completion (JSON or SSE) for a Jarvis answer. */
export function completionResponse(body: ChatBody, text: string, model: string): Response {
  const id = `chatcmpl-jarvis-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  if (!body.stream) {
    return new Response(JSON.stringify({ id, object: 'chat.completion', created, model,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage }),
      { headers: { 'content-type': 'application/json', 'x-swade-route': 'jarvis' } });
  }
  const enc = new TextEncoder();
  const chunk = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);
  const base = { id, object: 'chat.completion.chunk', created, model };
  const includeUsage = !!(body.stream_options as Record<string, unknown> | undefined)?.include_usage;
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(chunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }));
      c.enqueue(chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
      if (includeUsage) c.enqueue(chunk({ ...base, choices: [], usage }));
      c.enqueue(enc.encode('data: [DONE]\n\n'));
      c.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-swade-route': 'jarvis' } });
}

/** Path after the function name: "/swade-brain-gateway/v1/chat/completions" -> "chat/completions". */
export function upstreamPath(pathname: string): string | null {
  const i = pathname.indexOf('/v1/');
  if (i < 0) return null;
  const p = pathname.slice(i + 4);
  return /^[a-z0-9/_.-]{1,120}$/i.test(p) && !p.includes('..') ? p : null;
}
