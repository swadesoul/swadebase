// SWADEBASE fallback Jarvis worker (2026-12-22). Prada (RTX 5080) is the primary worker; this one takes a job only when
// Prada's heartbeat is older than PRADA_STALE_S, or the job has waited longer than MAX_WAIT_S (Prada busy, or a heavy job
// outside Prada's 10 PM-6 AM window). Answers with the local OpenJarvis (127.0.0.1:8031, CPU Ollama).
import pg from '/opt/swadebase-adapters/node_modules/pg/lib/index.js';
const PRADA_STALE_S = 180, MAX_WAIT_S = 600, IDLE_MS = 10000, HEARTBEAT_MS = 60000, STALE_CLAIM = '15 minutes';
const JARVIS = 'http://127.0.0.1:8031', MODEL = process.env.JARVIS_FALLBACK_MODEL || 'llama3.2:3b', KEY = process.env.OPENJARVIS_API_KEY || '';
const pool = new pg.Pool({max: 2});
const log = m => console.log(new Date().toISOString(), m);
let lastHb = 0, stop = false;
process.on('SIGTERM', () => { stop = true; });

async function heartbeat() {
  if (Date.now() - lastHb < HEARTBEAT_MS) return;
  await pool.query(`update swadebase_ops.jarvis_workers set last_heartbeat = now(), info = $1::jsonb where name = 'swadebase'`,
    [JSON.stringify({state: 'online', model: MODEL, role: 'fallback'})]);
  lastHb = Date.now();
}

async function claim() {
  await pool.query(`update swadebase_ops.jarvis_jobs set status = case when attempts >= 3 then 'failed' else 'queued' end, worker = null
    where status = 'claimed' and claimed_at < now() - $1::interval`, [STALE_CLAIM]);
  const {rows} = await pool.query(`
    with prada as (select coalesce(extract(epoch from now() - last_heartbeat), 1e9) as age, enabled from swadebase_ops.jarvis_workers where name = 'prada')
    update swadebase_ops.jarvis_jobs set status = 'claimed', claimed_at = now(), attempts = attempts + 1, worker = 'swadebase', error = null
    where id = (select j.id from swadebase_ops.jarvis_jobs j, prada p where j.status = 'queued'
                  and (p.age > $1 or not p.enabled or j.created_at < now() - make_interval(secs => $2))
                order by j.priority, j.created_at for update skip locked limit 1)
    returning id, prompt, system_prompt, max_tokens, heavy, attempts`, [PRADA_STALE_S, MAX_WAIT_S]);
  return rows[0];
}

async function answer(job) {
  const messages = [...(job.system_prompt ? [{role: 'system', content: job.system_prompt}] : []), {role: 'user', content: job.prompt}];
  const t = Date.now();
  const r = await fetch(`${JARVIS}/v1/chat/completions`, {method: 'POST', signal: AbortSignal.timeout(600000),
    headers: {'content-type': 'application/json', authorization: `Bearer ${KEY}`},
    body: JSON.stringify({model: MODEL, messages, max_tokens: job.max_tokens})});
  if (!r.ok) throw new Error(`OpenJarvis answered ${r.status}`);
  const out = await r.json();
  return {text: out.choices?.[0]?.message?.content ?? '', seconds: Math.round((Date.now() - t) / 100) / 10};
}

log(`fallback worker starting (model ${MODEL})`);
while (!stop) {
  try {
    await heartbeat();
    const job = await claim();
    if (!job) { await new Promise(r => setTimeout(r, IDLE_MS)); continue; }
    log(`claimed ${job.id} (heavy=${job.heavy}, try ${job.attempts})`);
    try {
      const {text, seconds} = await answer(job);
      await pool.query(`update swadebase_ops.jarvis_jobs set status = 'done', finished_at = now(), result = left($2, 60000), model = $3,
        meta = meta || $4::jsonb where id = $1 and status = 'claimed' and worker = 'swadebase'`, [job.id, text, MODEL, JSON.stringify({seconds})]);
      log(`done ${job.id} in ${seconds}s`);
    } catch (e) {
      await pool.query(`update swadebase_ops.jarvis_jobs set status = case when attempts < 3 then 'queued' else 'failed' end,
        worker = case when attempts < 3 then null else worker end, error = left($2, 1000),
        finished_at = case when attempts < 3 then null else now() end where id = $1 and status = 'claimed' and worker = 'swadebase'`, [job.id, String(e.message)]);
      log(`failed ${job.id}: ${e.message}`);
    }
  } catch (e) { log(`loop error: ${e.message}`); await new Promise(r => setTimeout(r, 30000)); }
}
await pool.end();
