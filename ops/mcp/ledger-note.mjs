// Write one System Ledger entry through the real service (guard + redaction). Usage: node ledger-note.mjs <founder-id> <json-file>
import fs from 'node:fs';
import pg from '/opt/swadebase-adapters/node_modules/pg/lib/index.js';
import {makeService} from './service.mjs';
const pool = new pg.Pool({max: 2});
const actor = {id: process.argv[2], scopes: ['ecosystem:read', 'tasks:write'], email: 'swadesoul@gmail.com', client_id: 'claude-ledger-note'};
try { const r = await makeService({pool}).ledgerRecord(actor, JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))); console.log(JSON.stringify({id: r.entry?.id ?? r.id, replayed: r.replayed ?? false})); }
catch (e) { console.log('ERR', e.code, e.message); }
await pool.end();
