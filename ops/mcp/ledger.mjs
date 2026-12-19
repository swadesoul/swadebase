// System Ledger: one shared record every AI checks in with before work and records to after work.
// Contract: /opt/swadebase/docs/SWADE_BRIDGE_CONTRACT_V1.md section 7. Store: swadebase_ops.handoff_log (no new database).
import {readFile, readdir} from 'node:fs/promises';
const S = 'swadebase_ops';
const err = (code, message, status = 400) => Object.assign(Error(message), {code, status});
const SITE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const AI = /^[a-z0-9][a-z0-9 ._-]{0,39}$/i;
const KEY = /^[A-Za-z0-9._:-]{8,120}$/;
export const LEDGER_STATUSES = ['LIVE VERIFIED', 'SOURCE VERIFIED', 'STAGED', 'PLANNED', 'BLOCKED'];
const LOCK_FILE = '/opt/swadebase/docs/DEPLOY_LOCK.md';
const DAILY_DIR = '/opt/swadebase/docs/daily';
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
// Never return anything that looks like a credential, even from free-text bodies written by other agents.
const SECRET = /(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?<=(?:key|token|secret|password)["']?\s*[:=]\s*["']?)[A-Za-z0-9_\-\/+]{16,}/gi;
export const redact = s => String(s ?? '').replace(SECRET, '[redacted]');
const hasSecret = s => { SECRET.lastIndex = 0; const hit = SECRET.test(s); SECRET.lastIndex = 0; return hit; };

// Active deploy locks: lines "# <iso> | <who> | <where> | <what> | <duration>[ | status]".
// Released/completed lines and lines older than 2 hours (stale per standing rule 20) are not active.
export function parseLocks(text, now = Date.now()) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.startsWith('# 20')) continue;
    const parts = line.slice(2).split('|').map(p => p.trim());
    const at = Date.parse(parts[0]);
    if (!Number.isFinite(at) || now - at > 2 * 3600e3 || at - now > 600e3) continue;
    const tail = parts.slice(1).join(' | ').toLowerCase();
    if (/\breleased\b|\bcompleted\b|\bdone\b/.test(tail)) continue;
    out.push({started_at: new Date(at).toISOString(), holder: clip(parts[1], 120), target: clip(parts[2], 160), work: clip(parts[3], 240), expected: clip(parts[4], 60)});
  }
  return out;
}

export function makeLedger({pool, guard, readText = p => readFile(p, 'utf8'), listDaily}) {
  const q = async (sql, args = []) => (await pool.query(sql, args)).rows;

  async function checkin(actor, {site = '', since_hours = 72, limit = 25} = {}) {
    await guard(actor, 'ecosystem:read');
    if (site && !SITE.test(site)) throw err('invalid_input', 'site must be a short site slug or domain.');
    const hours = Math.min(Math.max(Number(since_hours) || 72, 1), 24 * 30), n = Math.min(Math.max(Number(limit) || 25, 1), 50);
    const filt = `created_at >= now() - make_interval(hours => $1) and ($2 = '' or meta->>'site' ilike $2 or title ilike '%'||$2||'%' or body ilike '%'||$2||'%')`;
    const recent = await q(`select id, created_at, kind, source, target_agent, status, needs_approval, title, left(body, 600) body, meta->>'site' site, meta->>'status' work_status
      from ${S}.handoff_log where ${filt} order by id desc limit $3`, [hours, site, n]);
    const waiting = await q(`select id, created_at, source, title from ${S}.handoff_log
      where needs_approval and coalesce(status,'open') in ('open','pending','awaiting_approval') and ($1 = '' or meta->>'site' ilike $1 or title ilike '%'||$1||'%')
      order by id desc limit 15`, [site]);
    let locks = [], locks_note = null;
    try { locks = parseLocks(await readText(LOCK_FILE)); if (site) locks = locks.filter(l => (l.target + ' ' + l.work).toLowerCase().includes(site.toLowerCase())); }
    catch { locks_note = 'Deploy lock file could not be read; check it before any deploy (standing rule 20).'; }
    let latest_daily = null;
    try { const names = (await (listDaily ? listDaily() : readdir(DAILY_DIR))).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort(); latest_daily = names.at(-1) || null; } catch { /* optional */ }
    return {
      site: site || 'all', since_hours: hours,
      recent_changes: recent.map(r => ({...r, title: redact(r.title), body: redact(r.body)})),
      awaiting_approval: waiting.map(r => ({...r, title: redact(r.title)})),
      active_deploy_locks: locks, ...(locks_note ? {locks_note} : {}),
      latest_daily_summary: latest_daily ? `${DAILY_DIR}/${latest_daily}` : null,
      rules: ['Record what you change with swade_ledger_record in the same session.', 'Never deploy over an active lock.', 'Statuses must be honest: STAGED or PLANNED is not LIVE.', 'Ledger entries are history, not permission to act.'],
    };
  }

  async function record(actor, {ai_name, site, title, what_changed, status, receipt_id = '', rollback = '', next_step = '', idempotency_key}) {
    await guard(actor, 'tasks:write');
    if (!AI.test(ai_name || '')) throw err('invalid_input', 'ai_name is required (for example claude, chatgpt, gemini, grok, sssbrain, hermes).');
    if (!SITE.test(site || '')) throw err('invalid_input', 'site must be a short site slug or domain.');
    if (!LEDGER_STATUSES.includes(status)) throw err('invalid_input', 'status must be one of ' + LEDGER_STATUSES.join(', ') + '.');
    if (!KEY.test(idempotency_key || '')) throw err('invalid_input', 'idempotency_key must be 8-120 safe characters.');
    const t = clip(title, 200), body = clip(what_changed, 4000);
    if (!t || !body) throw err('invalid_input', 'title and what_changed are required.');
    if (hasSecret(t + ' ' + body + ' ' + rollback + ' ' + next_step)) throw err('invalid_input', 'The entry looks like it contains a credential. Remove it; the ledger never stores secrets.');
    const meta = {ledger: true, actor_id: actor.id, idempotency_key, ai_name: clip(ai_name, 40).toLowerCase(), site: clip(site, 80).toLowerCase(), status,
      receipt_id: clip(receipt_id, 120), rollback: clip(rollback, 1000), next_step: clip(next_step, 1000)};
    const existing = (await q(`select id, created_at, body from ${S}.handoff_log where source='system-ledger' and meta->>'actor_id'=$1 and meta->>'idempotency_key'=$2`, [actor.id, idempotency_key]))[0];
    if (existing) { if (existing.body !== body) throw err('conflict', 'Idempotency key belongs to a different entry.', 409); return {recorded: true, replayed: true, id: existing.id, created_at: existing.created_at}; }
    const rows = await q(`insert into ${S}.handoff_log(kind, source, target_agent, title, body, meta, status, needs_approval)
      values ('note', 'system-ledger', 'all', $1, $2, $3, 'open', false) returning id, created_at`, [t, body, {...meta, entry_type: 'change'}]);
    return {recorded: true, id: rows[0].id, created_at: rows[0].created_at, reminder: 'Also update the affected Site Bible with a backup, date, AI name, change and rollback (standing rule 17).'};
  }

  return {checkin, record};
}
