// Ecosystem MCP: OpenJarvis job queue (2026-12-22). Prada (RTX 5080) answers first; SWADEBASE fallback when Prada is offline.
const S = 'swadebase_ops';
const UUID = /^[0-9a-f-]{36}$/i;
const err = (code, message, status = 400) => Object.assign(Error(message), {code, status});
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function makeJarvis({pool, guard, pollMs = 1500}) {
  const q = async (sql, args = []) => (await pool.query(sql, args)).rows;
  const shape = j => j && ({id: j.id, status: j.status, worker: j.worker, model: j.model, heavy: j.heavy, result: j.result,
    error: j.error, seconds: j.meta?.seconds ?? null, created_at: j.created_at, finished_at: j.finished_at});
  const COLS = 'id,status,worker,model,heavy,result,error,meta,created_at,finished_at';

  async function workers() {
    return q(`select name, role, enabled, round(extract(epoch from now()-last_heartbeat))::int as heartbeat_age_s from ${S}.jarvis_workers order by role`);
  }

  async function ask(actor, {prompt, system_prompt = null, heavy = false, max_tokens = 800, wait_seconds = 45}) {
    await guard(actor, 'tasks:write');
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20000) throw err('invalid_input', 'prompt must be 1-20000 characters.');
    if (system_prompt != null && (typeof system_prompt !== 'string' || system_prompt.length > 8000)) throw err('invalid_input', 'system_prompt must be at most 8000 characters.');
    const open = (await q(`select count(*)::int n from ${S}.jarvis_jobs where requested_by = $1 and status in ('queued','claimed')`, [actor.id]))[0].n;
    if (open >= 20) throw err('rate_limited', 'You already have 20 Jarvis jobs waiting; check them with swade_jarvis_job first.', 429);
    const [job] = await q(`insert into ${S}.jarvis_jobs (prompt, system_prompt, heavy, max_tokens, requested_by, source)
      values ($1,$2,$3,$4,$5,'mcp') returning ${COLS}`, [prompt, system_prompt, !!heavy, Math.min(Math.max(1, max_tokens | 0), 4000), actor.id]);
    const deadline = Date.now() + Math.min(Math.max(0, wait_seconds | 0), 110) * 1000;
    let cur = job;
    while (Date.now() < deadline && !['done', 'failed', 'canceled'].includes(cur.status)) {
      await sleep(pollMs);
      cur = (await q(`select ${COLS} from ${S}.jarvis_jobs where id = $1`, [job.id]))[0];
    }
    const out = {job: shape(cur), workers: await workers()};
    if (!['done', 'failed'].includes(cur.status)) out.note = 'Still working; call swade_jarvis_job with this id to get the answer.';
    if (heavy) out.heavy_note = 'Heavy jobs run on Prada only 10 PM-6 AM Central, or on SWADEBASE after waiting 10 minutes.';
    return out;
  }

  async function job(actor, {id}) {
    await guard(actor, 'ecosystem:read');
    if (!UUID.test(String(id))) throw err('invalid_input', 'id must be a job id from swade_jarvis_ask.');
    const [row] = await q(`select ${COLS} from ${S}.jarvis_jobs where id = $1 and requested_by = $2`, [id, actor.id]);
    if (!row) throw err('not_found', 'Job not found for this account.', 404);
    return {job: shape(row), workers: await workers()};
  }

  /**
   * Fast lane for live voice (2026-12-22): only when Prada is online. Queues a top-priority job and waits at most
   * waitMs (voice budget). Returns {answer, model} or null; a job nobody picked up in time is canceled.
   */
  async function quickAnswer({system = null, prompt, maxTokens = 80, waitMs = 1400, requestedBy = 'voice'}) {
    const [p] = await q(`select enabled, extract(epoch from now()-last_heartbeat) as age from ${S}.jarvis_workers where name='prada'`);
    if (!p?.enabled || p.age == null || Number(p.age) > 120) return null;
    const [row] = await q(`insert into ${S}.jarvis_jobs (prompt, system_prompt, max_tokens, priority, requested_by, source)
      values ($1,$2,$3,0,$4,'voice') returning id`, [String(prompt).slice(0, 20000), system ? String(system).slice(0, 8000) : null, Math.min(Math.max(1, maxTokens | 0), 400), requestedBy]);
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await sleep(Math.min(100, pollMs));
      const [j] = await q(`select status, worker, model, result from ${S}.jarvis_jobs where id=$1`, [row.id]);
      if (j?.status === 'done' && String(j.result || '').trim()) return {answer: String(j.result).trim(), model: `jarvis/${j.worker}/${j.model}`};
      if (j?.status === 'failed' || j?.status === 'canceled') return null;
    }
    await q(`update ${S}.jarvis_jobs set status='canceled', finished_at=now(), error='voice budget passed' where id=$1 and status='queued'`, [row.id]);
    return null;
  }

  return {jarvisAsk: ask, jarvisJob: job, quickAnswer};
}
