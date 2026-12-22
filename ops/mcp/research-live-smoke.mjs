// Live smoke for God's Eye + last30days MCP tools (real guard, founder actor). Run as swadeops with service env.
import pg from '/opt/swadebase-adapters/node_modules/pg/lib/index.js';
import {makeService} from './service.mjs';
import {buildServer} from './protocol.mjs';
const pool = new pg.Pool({max: 2});
const actor = {id: process.argv[2], scopes: ['ecosystem:read'], email: 'swadesoul@gmail.com', client_id: 'research-live-smoke'};
const svc = makeService({pool}); const out = {};
try {
  out.tools_registered = Object.keys(buildServer(svc, actor)._registeredTools || {}).filter(n => /godseye|research_recent/.test(n));
  const t = await svc.godseyeTools(actor); out.godseye_tools = t.tools.length;
  const q = await svc.godseye(actor, {tool: 'get_earthquakes', arguments: {}});
  out.earthquakes_now = q.text.slice(0, 220).replace(/\n/g, ' ');
  try { await svc.godseye(actor, {tool: 'get_cctv_snapshot', arguments: {}}); out.sensitive = 'NOT BLOCKED'; } catch (e) { out.sensitive = 'blocked: ' + e.message.slice(0, 80); }
  const r = await svc.researchRecent(actor, {topic: 'AI radio DJs', days: 30, limit: 3});
  out.research = {items: r.items.length, first: r.items[0]?.title?.slice(0, 90), status: r.source_status};
} catch (e) { out.error = (e.code || '') + ' ' + e.message.slice(0, 200); }
await pool.end(); console.log(JSON.stringify(out, null, 1));
