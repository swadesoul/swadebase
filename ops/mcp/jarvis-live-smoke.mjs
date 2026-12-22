// Live smoke for swade_jarvis_ask / swade_jarvis_job through the real service (guard, founder actor).
import pg from '/opt/swadebase-adapters/node_modules/pg/lib/index.js';
import {makeService} from './service.mjs';
import {buildServer} from './protocol.mjs';
const pool = new pg.Pool({max: 2});
const actor = {id: process.argv[2], scopes: ['ecosystem:read', 'tasks:write'], email: 'swadesoul@gmail.com', client_id: 'jarvis-live-smoke'};
const ro = {...actor, scopes: ['ecosystem:read']};
const svc = makeService({pool}); const out = {};
try {
  out.tools = Object.keys(buildServer(svc, actor)._registeredTools || {}).filter(n => n.includes('jarvis'));
  const a = await svc.jarvisAsk(actor, {prompt: 'Name three things a radio DJ does, in one short line.', max_tokens: 80, wait_seconds: 90});
  out.ask = {status: a.job.status, worker: a.job.worker, model: a.job.model, seconds: a.job.seconds, result: (a.job.result || '').slice(0, 160), workers: a.workers};
  const j = await svc.jarvisJob(actor, {id: a.job.id}); out.job_lookup = j.job.status;
  try { await svc.jarvisAsk(ro, {prompt: 'x'}); out.readonly = 'NOT BLOCKED'; } catch (e) { out.readonly = 'blocked: ' + e.code; }
} catch (e) { out.error = (e.code || '') + ' ' + e.message.slice(0, 200); }
await pool.end(); console.log(JSON.stringify(out, null, 1));
