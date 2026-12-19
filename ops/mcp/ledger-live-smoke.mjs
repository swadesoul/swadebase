// Live smoke for the System Ledger tools: real DB, real guard/entry check, founder actor, tool registration.
// Usage (root): set -a; . /opt/swade-secrets/swadebase-adapters.env; set +a; node ledger-live-smoke.mjs <founder_user_id>
import pg from '/opt/swadebase-adapters/node_modules/pg/lib/index.js';
import {makeService} from './service.mjs';
import {buildServer} from './protocol.mjs';
const founder = process.argv[2];
const url = process.env.DATABASE_URL || process.env.SWADEBASE_DB_URL || process.env.PG_URL;
if (!founder || !(url || process.env.PGHOST)) { console.error('missing founder id or database env'); process.exit(2); }
const pool = new pg.Pool(url ? {connectionString: url, max: 2} : {max: 2});
const actor = {id: founder, scopes: ['ecosystem:read', 'operator:plan', 'tasks:write'], email: 'swadesoul@gmail.com', client_id: 'ledger-live-smoke'};
const svc = makeService({pool});
const out = {};
try {
  const c = await svc.ledgerCheckin(actor, {since_hours: 48, limit: 5});
  out.checkin = {recent: c.recent_changes.length, awaiting: c.awaiting_approval.length, locks: c.active_deploy_locks.length, daily: c.latest_daily_summary, lock_note: c.locks_note || null, entry: !!c.entry_context};
  const key = 'claude-ledger-go-live-20261219';
  const r = await svc.ledgerRecord(actor, {ai_name: 'claude', site: 'swadebase', title: 'System Ledger MCP tools live (swade_ledger_checkin / swade_ledger_record)',
    what_changed: 'Added ops/mcp/ledger.mjs and two Ecosystem MCP tools so every AI checks in before work and records after. Store: swadebase_ops.handoff_log. 7 new tests; full MCP suite 136 pass, 1 skipped, 0 fail. Adapter service restarted; health 200; anonymous 401.',
    status: 'LIVE VERIFIED', rollback: 'Restore service.mjs and protocol.mjs from /opt/swadebase/backups/mcp-ledger-20261219T165306Z, remove ledger*.mjs, restart swadebase-adapters.',
    next_step: 'Per-site token audience + tenant scopes; read-only HTTPS check-in for AIs without MCP.', idempotency_key: key});
  const replay = await svc.ledgerRecord(actor, {ai_name: 'claude', site: 'swadebase', title: 'x', what_changed: 'Added ops/mcp/ledger.mjs and two Ecosystem MCP tools so every AI checks in before work and records after. Store: swadebase_ops.handoff_log. 7 new tests; full MCP suite 136 pass, 1 skipped, 0 fail. Adapter service restarted; health 200; anonymous 401.', status: 'LIVE VERIFIED', idempotency_key: key});
  out.record = {id: r.id, replayed_first: !!r.replayed, replay_same_id: replay.id === r.id};
  let denied = false; try { await svc.ledgerRecord({...actor, scopes: ['ecosystem:read']}, {ai_name: 'x', site: 'y', title: 't', what_changed: 'w', status: 'STAGED', idempotency_key: 'deny-check-0001'}); } catch (e) { denied = /permission|forbidden/i.test(e.message + e.code); }
  out.read_only_cannot_record = denied;
  const server = buildServer(svc, actor);
  const names = Object.keys(server._registeredTools || server.server?._registeredTools || {});
  out.tools_registered = names.filter(n => n.startsWith('swade_ledger'));
  out.total_tools = names.length;
} catch (e) { out.error = e.code || e.message; }
await pool.end();
console.log(JSON.stringify(out));
