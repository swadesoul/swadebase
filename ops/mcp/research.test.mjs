import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {makeResearch} from './research.mjs';

const actor = {id: 'f', scopes: ['ecosystem:read']};
const guard = async (a, s) => { if (!a.scopes.includes(s)) throw Object.assign(Error('forbidden'), {code: 'forbidden'}); };
const okFetch = (map) => async (url, init) => { const path = url.replace(/^https?:\/\/[^/]+/, ''); const [status, body] = map[path]; return {ok: status < 400, status, json: async () => body}; };
function fakeSpawn(stdout, code = 0) { return () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; setImmediate(() => { c.stdout.emit('data', stdout); c.emit('close', code); }); return c; }; }

test('godseye tools list + call return text, need read scope', async () => {
  const r = makeResearch({guard, token: () => 'x'.repeat(40), fetchImpl: okFetch({
    '/tools': [200, {tools: [{name: 'get_earthquakes', description: 'quakes', inputSchema: {}}]}],
    '/call': [200, {result: {content: [{type: 'text', text: '32 earthquakes'}]}}]})});
  assert.equal((await r.godseyeTools(actor)).tools.length, 1);
  const c = await r.godseye(actor, {tool: 'get_earthquakes'}); assert.equal(c.text, '32 earthquakes'); assert.equal(c.is_error, false);
  await assert.rejects(r.godseye({id: 'x', scopes: []}, {tool: 'get_earthquakes'}), /forbidden/);
  await assert.rejects(r.godseye(actor, {tool: 'Bad Name!'}), /tool must be/);
});

test('sensitive tool refusal from bridge surfaces as forbidden', async () => {
  const r = makeResearch({guard, token: () => 'x'.repeat(40), fetchImpl: okFetch({'/call': [403, {error: 'Tool find_alpr_cameras is not enabled on SWADEBASE (founder-only).'}]})});
  await assert.rejects(r.godseye(actor, {tool: 'find_alpr_cameras'}), e => e.code === 'forbidden' && /founder-only/.test(e.message));
});

test('missing bridge token is an honest unavailable', async () => {
  const r = makeResearch({guard, token: () => ''});
  await assert.rejects(r.godseye(actor, {tool: 'get_earthquakes'}), e => e.code === 'unavailable');
});

test('research returns trimmed clusters and validates topic', async () => {
  const raw = JSON.stringify({window_days: 30, generated_at: 'now', source_status: {hackernews: 'ok'}, clusters: [{title: 'Tidal bans AI music', source: 'hackernews', url: 'https://x', summary: 's'}]});
  const r = makeResearch({guard, spawnImpl: fakeSpawn('log line\n' + raw)});
  const out = await r.researchRecent(actor, {topic: 'AI music on radio'});
  assert.equal(out.items.length, 1); assert.equal(out.items[0].title, 'Tidal bans AI music'); assert.equal(out.window_days, 30);
  await assert.rejects(r.researchRecent(actor, {topic: 'x'}), /topic must be/);
  await assert.rejects(r.researchRecent(actor, {topic: 'rm -rf /; $(boom)'}), /topic must be/);
});

test('research engine failure is reported, not faked', async () => {
  const r = makeResearch({guard, spawnImpl: fakeSpawn('', 1)});
  await assert.rejects(r.researchRecent(actor, {topic: 'AI music'}), e => e.code === 'upstream_error');
});
