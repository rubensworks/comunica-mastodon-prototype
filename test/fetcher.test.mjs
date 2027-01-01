import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFetcher } from '../src/core/fetcher.js';

function fakeNetwork() {
  const calls = [];
  const gates = new Map();
  const fetch = (url, init) => {
    calls.push(url);
    return new Promise((resolve, reject) => {
      gates.set(url, () => resolve(new Response(`{"url":"${url}"}`, { status: url.includes('secret') ? 401 : 200 })));
      init.signal?.addEventListener('abort', () => reject(init.signal.reason));
    });
  };
  return { fetch, calls, open: url => gates.get(url)?.() };
}

test('the cache answers repeats and merges concurrent requests for a document', async () => {
  const net = fakeNetwork();
  const seen = [];
  const f = createFetcher({ fetch: net.fetch, cache: true, onRequest: (e, stage) => seen.push(`${stage} ${e.tag}`) });
  const a = f.forTag('walk')('https://a.example/1');
  const b = f.forTag('author')('https://a.example/1');
  await new Promise(r => setTimeout(r));
  net.open('https://a.example/1');
  assert.deepEqual(await Promise.all([(await a).json(), (await b).json()]), [{ url: 'https://a.example/1' }, { url: 'https://a.example/1' }]);
  const c = await f.forTag('post')('https://a.example/1');
  assert.equal((await c).url, 'https://a.example/1');
  assert.equal(net.calls.length, 1, 'one network request');
  assert.deepEqual(seen, ['start walk', 'end walk', 'cache author', 'cache post']);
});

test('a refused document is cached too', async () => {
  const net = fakeNetwork();
  const f = createFetcher({ fetch: net.fetch, cache: true });
  const first = f.forTag('x')('https://a.example/secret');
  await new Promise(r => setTimeout(r));
  net.open('https://a.example/secret');
  assert.equal((await first).status, 401);
  assert.equal((await f.forTag('x')('https://a.example/secret')).status, 401);
  assert.equal(net.calls.length, 1);
});

test('a shared request keeps going while someone still waits for it', async () => {
  const net = fakeNetwork();
  const f = createFetcher({ fetch: net.fetch, cache: true });
  const leaving = new AbortController();
  const a = f.forTag('x', { signal: leaving.signal })('https://a.example/2');
  const b = f.forTag('x')('https://a.example/2');
  await new Promise(r => setTimeout(r));
  leaving.abort();
  await assert.rejects(a);
  net.open('https://a.example/2');
  assert.equal((await b).status, 200);
});

test('a request nobody waits for any more is cancelled', async () => {
  const net = fakeNetwork();
  const f = createFetcher({ fetch: net.fetch, cache: true, perHost: 1 });
  const leaving = new AbortController();
  const first = f.forTag('x', { signal: leaving.signal })('https://a.example/3');
  const queued = f.forTag('x', { signal: leaving.signal })('https://a.example/4');
  await new Promise(r => setTimeout(r));
  leaving.abort();
  await assert.rejects(first);
  await assert.rejects(queued);
  assert.deepEqual(net.calls, ['https://a.example/3'], 'the queued request never starts');
  assert.deepEqual(f.pending(), { active: 0, queued: 0 });
});

test('low priority requests wait for the others', async () => {
  const net = fakeNetwork();
  const f = createFetcher({ fetch: net.fetch, maxActive: 1 });
  const busy = f.forTag('x')('https://a.example/busy');
  const low = f.forTag('author', { priority: 'low' })('https://b.example/low');
  const normal = f.forTag('walk')('https://c.example/normal');
  await new Promise(r => setTimeout(r));
  net.open('https://a.example/busy');
  await busy;
  await new Promise(r => setTimeout(r));
  net.open('https://c.example/normal');
  await normal;
  await new Promise(r => setTimeout(r));
  net.open('https://b.example/low');
  await low;
  assert.deepEqual(net.calls, ['https://a.example/busy', 'https://c.example/normal', 'https://b.example/low']);
});
