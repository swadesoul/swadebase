// Live smoke (2026-12-22): SSS Brain free voice through the real service (guard, founder actor). Prints no secrets.
import pg from '/opt/swadebase-adapters/node_modules/pg/lib/index.js';
import {makeService} from './service.mjs';
const pool = new pg.Pool({max: 3});
const actor = {id: process.argv[2], scopes: ['ecosystem:read'], email: 'swadesoul@gmail.com', client_id: 'voice-live-smoke'};
const svc = makeService({pool}); const out = [];
for (const question of ['What is Maestro Radio?', 'Give me one tip for a radio DJ intro.', 'What does SWADEBASE do?']) {
  const t = Date.now();
  try { const r = await svc.voiceReply(actor, {question, history: [{role: 'user', text: 'Hey Swarvis'}, {role: 'assistant', text: "I'm here."}]});
    out.push({question, ms: Date.now() - t, status: r.status, model: r.model, reason: r.reason, answer: (r.answer || '').slice(0, 140)}); }
  catch (e) { out.push({question, error: e.code + ' ' + e.message.slice(0, 120)}); }
}
await pool.end(); console.log(JSON.stringify(out, null, 1));
