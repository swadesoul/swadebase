// Research + world tools for the Ecosystem MCP (2026-12-22, Claude, founder-directed).
// - swade_godseye_tools / swade_godseye: God's Eye View 0.4.0 via the loopback bridge (127.0.0.1:4174).
//   Plate-reader, live-camera and military tools stay off at the bridge (founder-only switch).
// - swade_research_recent: last30days (MIT) headless research, quick profile, browser sessions never read.
import {spawn} from 'node:child_process';
const err = (code, message, status = 400) => Object.assign(Error(message), {code, status});
const BRIDGE = process.env.GEV_BRIDGE_URL || 'http://127.0.0.1:4174';
const L30_DIR = process.env.LAST30DAYS_HOME || '/opt/last30days-skill';
const L30_CONFIG = process.env.LAST30DAYS_CONFIG_DIR || '/var/lib/swadeops/last30days';
const TOPIC = /^[\p{L}\p{N} .,'&:+#/()-]{3,160}$/u;

export function makeResearch({guard, fetchImpl = fetch, spawnImpl = spawn, token = () => process.env.GEV_BRIDGE_TOKEN || ''}) {
  async function bridge(path, init = {}) {
    const t = token(); if (!t) throw err('unavailable', "God's Eye View bridge is not configured on this server.", 503);
    let r;
    try { r = await fetchImpl(BRIDGE + path, {...init, headers: {'x-gev-bridge-token': t, 'content-type': 'application/json'}, signal: AbortSignal.timeout(55000)}); }
    catch { throw err('unavailable', "God's Eye View is not reachable right now.", 503); }
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw err(r.status === 403 ? 'forbidden' : 'upstream_error', body.error || `God's Eye View answered ${r.status}.`, r.status === 403 ? 403 : 502);
    return body;
  }
  async function godseyeTools(actor) {
    await guard(actor, 'ecosystem:read');
    const {tools = []} = await bridge('/tools');
    return {tools: tools.map(t => ({name: t.name, description: (t.description || '').slice(0, 300), input: t.inputSchema})),
      note: 'Public data feeds. Plate-reader, live-camera and military tools are disabled on SWADEBASE.'};
  }
  async function godseye(actor, {tool, arguments: args = {}}) {
    await guard(actor, 'ecosystem:read');
    if (typeof tool !== 'string' || !/^[a-z_]{3,60}$/.test(tool)) throw err('invalid_input', 'tool must be a God\'s Eye View tool name from swade_godseye_tools.');
    if (JSON.stringify(args).length > 8000) throw err('invalid_input', 'arguments too large.');
    const {result} = await bridge('/call', {method: 'POST', body: JSON.stringify({tool, arguments: args})});
    const text = (result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').slice(0, 20000);
    return {tool, is_error: !!result?.isError, text, source: "God's Eye View 0.4.0 (public feeds; data accuracy varies by feed)"};
  }
  function runL30(topic, days) {
    return new Promise((resolve, reject) => {
      const env = {PATH: process.env.PATH, HOME: L30_CONFIG, LAST30DAYS_CONFIG_DIR: L30_CONFIG, BROWSER_CONSENT: 'false', FROM_BROWSER: 'off', AGENTCOOKIE: 'off', PYTHONDONTWRITEBYTECODE: '1'};
      const child = spawnImpl('python3', ['-I', `${L30_DIR}/skills/last30days/scripts/last30days.py`, topic, '--quick', '--emit=json', '--days', String(days)], {cwd: L30_DIR, env, stdio: ['ignore', 'pipe', 'pipe']});
      let out = '', errOut = ''; const t = setTimeout(() => { child.kill('SIGTERM'); reject(err('timeout', 'Research took longer than 90 seconds; try a narrower topic.', 504)); }, 90000);
      child.stdout.on('data', d => { out += d; if (out.length > 4e6) child.kill('SIGTERM'); });
      child.stderr.on('data', d => { errOut += d; if (errOut.length > 2e5) errOut = errOut.slice(-1e5); });
      child.on('error', e => { clearTimeout(t); reject(err('unavailable', 'Research engine could not start.', 503)); });
      child.on('close', code => { clearTimeout(t);
        const start = out.indexOf('{'); if (code !== 0 && start < 0) return reject(err('upstream_error', 'Research engine failed.', 502));
        try { resolve(JSON.parse(out.slice(start))); } catch { reject(err('upstream_error', 'Research engine returned unreadable output.', 502)); } });
    });
  }
  async function researchRecent(actor, {topic, days = 30, limit = 12}) {
    await guard(actor, 'ecosystem:read');
    if (typeof topic !== 'string' || !TOPIC.test(topic.trim())) throw err('invalid_input', 'topic must be 3-160 plain characters.');
    const d = Math.min(Math.max(Number(days) || 30, 1), 30), n = Math.min(Math.max(Number(limit) || 12, 1), 25);
    const raw = await runL30(topic.trim(), d);
    const items = (raw.clusters?.length ? raw.clusters : raw.results || []).slice(0, n).map(x => ({
      title: (x.title || x.headline || '').slice(0, 200), source: x.source || x.sources?.[0] || '', url: x.url || x.link || x.items?.[0]?.url || '',
      summary: (x.summary || x.text || '').slice(0, 600), date: x.date || x.published_at || x.created_at || ''}));
    return {topic: topic.trim(), window_days: raw.window_days || d, generated_at: raw.generated_at, source_status: raw.source_status, items,
      note: 'Public posts from the last N days; community opinion, not verified fact. Cite the item URL when using it.'};
  }
  return {godseyeTools, godseye, researchRecent};
}
