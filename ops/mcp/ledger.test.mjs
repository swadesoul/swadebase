import test from 'node:test';
import assert from 'node:assert/strict';
import {makeLedger, parseLocks, redact} from './ledger.mjs';
// Fake credential-shaped fixtures, assembled at runtime so no literal key appears in source.
const FAKE_STRIPE = ['sk', 'live', 'ABCDEFGHIJKLMNOP1234'].join('_');
const FAKE_GH = 'gh' + 'p_' + 'ABCDEFGHIJKLMNOPQRSTUVWX12';
const FAKE_TOK = 'abcdefghijklmnopqrstuvwxyz'.concat(String(123456));

function fakePool() {
  const rows = []; let id = 100; const calls = [];
  return {rows, calls, async query(sql, args) {
    calls.push(sql);
    if (/insert into/.test(sql)) { const r = {id: ++id, created_at: '2026-12-19T17:00:00Z', title: args[0], body: args[1], meta: args[2]}; rows.push(r); return {rows: [{id: r.id, created_at: r.created_at}]}; }
    if (/source='system-ledger'/.test(sql)) return {rows: rows.filter(r => r.meta.actor_id === args[0] && r.meta.idempotency_key === args[1])};
    if (/needs_approval and/.test(sql)) return {rows: [{id: 7, created_at: 'x', source: 'cos', title: `Approve deploy token=${FAKE_TOK}`}]};
    return {rows: [{id: 5, title: 'Change', body: `used ${FAKE_STRIPE} here`, kind: 'change'}]};
  }};
}
const actor = {id: 'founder-1', scopes: ['ecosystem:read', 'tasks:write']};
const guardOk = async (a, scope) => { if (!a.scopes.includes(scope)) throw Object.assign(Error('forbidden'), {code: 'forbidden'}); };
const now = Date.parse('2026-12-19T17:00:00Z');
const lockText = [
  '# 2026-12-19T16:30:00+00:00 | claude-x | resinglab.com | deploy frontend | 25 minutes',
  '# 2026-12-19T16:40:00+00:00 | bot-y | maestro | deploy | 10 minutes | released',
  '# 2026-12-19T10:00:00+00:00 | stale-z | swosting | deploy | 5 minutes',
  'not a lock line'].join('\n');

test('parseLocks keeps only active, non-stale, unreleased locks', () => {
  const l = parseLocks(lockText, now);
  assert.equal(l.length, 1); assert.equal(l[0].holder, 'claude-x'); assert.equal(l[0].target, 'resinglab.com');
});

test('redact removes credentials', () => {
  assert.equal(redact(`key ${FAKE_STRIPE} end`), 'key [redacted] end');
  assert.match(redact(`token=${FAKE_TOK}`), /\[redacted\]/);
  assert.equal(redact('nothing secret here'), 'nothing secret here');
});

test('checkin returns changes, approvals, locks and daily summary, all redacted', async () => {
  const pool = fakePool();
  const ledger = makeLedger({pool, guard: guardOk, readText: async () => lockText.replace(/2026-12-19T16:30/, new Date(Date.now() - 600e3).toISOString().slice(0, 16)), listDaily: async () => ['2026-12-17.md', '2026-12-18.md', 'INDEX.md']});
  const out = await ledger.checkin(actor, {});
  assert.equal(out.recent_changes.length, 1);
  assert.ok(!JSON.stringify(out).includes(FAKE_STRIPE) && !JSON.stringify(out).includes(FAKE_TOK));
  assert.equal(out.awaiting_approval.length, 1);
  assert.equal(out.active_deploy_locks.length, 1);
  assert.equal(out.latest_daily_summary, '/opt/swadebase/docs/daily/2026-12-18.md');
});

test('checkin degrades honestly when lock file is unreadable', async () => {
  const ledger = makeLedger({pool: fakePool(), guard: guardOk, readText: async () => { throw Error('nope'); }, listDaily: async () => []});
  const out = await ledger.checkin(actor, {site: 'maestro'});
  assert.match(out.locks_note, /could not be read/);
});

test('checkin requires read scope and rejects bad site', async () => {
  const ledger = makeLedger({pool: fakePool(), guard: guardOk, readText: async () => '', listDaily: async () => []});
  await assert.rejects(ledger.checkin({id: 'x', scopes: []}, {}), /forbidden/);
  await assert.rejects(ledger.checkin(actor, {site: "x'; drop"}), /site must/);
});

test('record writes one entry, replays idempotently, rejects conflicts', async () => {
  const pool = fakePool(); const ledger = makeLedger({pool, guard: guardOk});
  const entry = {ai_name: 'gemini', site: 'maestro', title: 'Fixed shout-out queue', what_changed: 'Queue now approves in order.', status: 'LIVE VERIFIED', idempotency_key: 'gem-20261219-001'};
  const a = await ledger.record(actor, entry); assert.equal(a.recorded, true); assert.equal(pool.rows.length, 1);
  assert.equal(pool.rows[0].meta.site, 'maestro'); assert.equal(pool.rows[0].meta.ai_name, 'gemini');
  const b = await ledger.record(actor, entry); assert.equal(b.replayed, true); assert.equal(pool.rows.length, 1);
  await assert.rejects(ledger.record(actor, {...entry, what_changed: 'different'}), /different entry/);
});

test('record enforces honest status, scope and no secrets', async () => {
  const ledger = makeLedger({pool: fakePool(), guard: guardOk});
  const base = {ai_name: 'claude', site: 'swadebase', title: 't', what_changed: 'w', status: 'STAGED', idempotency_key: 'cl-20261219-002'};
  await assert.rejects(ledger.record(actor, {...base, status: 'DONE'}), /status must be/);
  await assert.rejects(ledger.record({id: 'r', scopes: ['ecosystem:read']}, base), /forbidden/);
  await assert.rejects(ledger.record(actor, {...base, what_changed: `set ${FAKE_GH}`}), /credential/);
  // a clean entry still passes after a rejected one (regex state reset)
  assert.equal((await ledger.record(actor, base)).recorded, true);
});
