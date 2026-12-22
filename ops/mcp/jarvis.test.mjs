import test from 'node:test';
import assert from 'node:assert/strict';
import {makeJarvis} from './jarvis.mjs';

function fakePool(script) {
  const calls = [];
  return {calls, query: async (sql, args) => { calls.push({sql, args}); return {rows: script(sql, args, calls.length)}; }};
}
const actor = {id: 'u1', scopes: ['tasks:write', 'ecosystem:read']};
const guardOk = async () => {};

test('ask queues a job and returns the answer once done', async () => {
  let reads = 0;
  const pool = fakePool(sql => {
    if (sql.includes('count(*)::int n')) return [{n: 0}];
    if (sql.startsWith('insert')) return [{id: '11111111-1111-1111-1111-111111111111', status: 'queued', meta: {}}];
    if (sql.includes('jarvis_workers')) return [{name: 'prada', role: 'primary', enabled: true, heartbeat_age_s: 5}];
    reads++; return [{id: '11111111-1111-1111-1111-111111111111', status: reads > 1 ? 'done' : 'claimed', worker: 'prada', result: 'hi', meta: {seconds: 2}}];
  });
  const out = await makeJarvis({pool, guard: guardOk, pollMs: 1}).jarvisAsk(actor, {prompt: 'hello', wait_seconds: 5});
  assert.equal(out.job.status, 'done');
  assert.equal(out.job.result, 'hi');
  assert.equal(out.job.seconds, 2);
  assert.equal(out.note, undefined);
});

test('ask returns the id to check later when wait is 0', async () => {
  const pool = fakePool(sql => sql.includes('count(*)') ? [{n: 0}] : sql.includes('jarvis_workers') ? [] : [{id: '22222222-2222-2222-2222-222222222222', status: 'queued', meta: {}}]);
  const out = await makeJarvis({pool, guard: guardOk, pollMs: 1}).jarvisAsk(actor, {prompt: 'x', wait_seconds: 0});
  assert.equal(out.job.status, 'queued');
  assert.match(out.note, /swade_jarvis_job/);
});

test('ask rejects empty prompt and enforces the open-job cap', async () => {
  const j = makeJarvis({pool: fakePool(() => [{n: 20}]), guard: guardOk});
  await assert.rejects(j.jarvisAsk(actor, {prompt: '  '}), {code: 'invalid_input'});
  await assert.rejects(j.jarvisAsk(actor, {prompt: 'ok'}), {code: 'rate_limited'});
});

test('ask needs tasks:write; job lookup is scoped to the requester', async () => {
  const pool = fakePool(() => []);
  const j = makeJarvis({pool, guard: async (_a, scope) => { if (scope === 'tasks:write') throw Object.assign(Error('no'), {code: 'forbidden'}); }});
  await assert.rejects(j.jarvisAsk(actor, {prompt: 'x'}), {code: 'forbidden'});
  await assert.rejects(j.jarvisJob(actor, {id: '33333333-3333-3333-3333-333333333333'}), {code: 'not_found'});
  assert.deepEqual(pool.calls.at(-1).args, ['33333333-3333-3333-3333-333333333333', 'u1']);
  await assert.rejects(j.jarvisJob(actor, {id: 'nope'}), {code: 'invalid_input'});
});
