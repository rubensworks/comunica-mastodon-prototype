import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverGate } from '../src/core/server-gate.js';

// A request that records when it runs and answers with the given status once released.
function recorder() {
  const runs = [];
  const request = status => () => new Promise(resolve => runs.push({ status, resolve: () => resolve({ status }) }));
  const settle = async () => {
    await new Promise(r => setTimeout(r, 0));
    runs.find(r => !r.done)?.resolve();
    const run = runs.find(r => !r.done);
    if (run) run.done = true;
    await new Promise(r => setTimeout(r, 0));
  };
  return { runs, request, settle };
}

test('skips the requests to a server once it refused the first, when the limit is 1', async () => {
  const gate = serverGate(1);
  const { runs, request, settle } = recorder();
  const results = [gate('a', request(401)), gate('a', request(200)), gate('a', request(200))];
  await settle();
  assert.deepEqual(await Promise.all(results), [{ status: 401 }, { status: 401, skipped: true }, { status: 401, skipped: true }]);
  assert.equal(runs.length, 1, 'only the first request is made');
});

test('lets every request through at once after a 200', async () => {
  const gate = serverGate(1);
  const { runs, request, settle } = recorder();
  const results = [gate('a', request(200)), gate('a', request(200)), gate('a', request(404))];
  await new Promise(r => setTimeout(r, 0));
  assert.equal(runs.length, 1, 'the others wait for the first');
  await settle();
  assert.equal(runs.length, 3, 'then run together');
  for (const r of runs.slice(1)) r.resolve();
  assert.deepEqual(await Promise.all(results), [{ status: 200 }, { status: 200 }, { status: 404 }]);
});

test('keeps asking until the limit of refusals, and a 200 in between opens the server', async () => {
  const gate = serverGate(2);
  const { runs, request, settle } = recorder();
  const mixed = [gate('a', request(401)), gate('a', request(200)), gate('a', request(401))];
  await settle();
  await settle();
  await settle();
  assert.deepEqual(await Promise.all(mixed), [{ status: 401 }, { status: 200 }, { status: 401 }], 'one server that refuses one account and serves another');
  const refusing = [gate('b', request(403)), gate('b', request(403)), gate('b', request(200))];
  await settle();
  await settle();
  assert.deepEqual(await Promise.all(refusing), [{ status: 403 }, { status: 403 }, { status: 403, skipped: true }]);
  assert.equal(runs.length, 5);
});

test('servers are independent, and a failed request does not count as a refusal', async () => {
  const gate = serverGate(1);
  await assert.rejects(gate('a', () => Promise.reject(new Error('timeout'))));
  assert.deepEqual(await gate('a', () => Promise.resolve({ status: 401 })), { status: 401 });
  assert.deepEqual(await gate('b', () => Promise.resolve({ status: 200 })), { status: 200 });
  assert.deepEqual(await gate('a', () => Promise.resolve({ status: 200 })), { status: 401, skipped: true });
});
