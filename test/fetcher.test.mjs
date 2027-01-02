import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFetcher, pathKind, proxyMemory } from '../src/core/fetcher.js';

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

test('tells which requests of a tag are queued and since when the others run', async () => {
  const net = fakeNetwork();
  const f = createFetcher({ fetch: net.fetch, perHost: 1 });
  const before = Date.now();
  const running = f.forTag('x')('https://a.example/5');
  const queued = f.forTag('x')('https://a.example/6');
  f.forTag('y')('https://b.example/7');
  await new Promise(r => setTimeout(r));
  const { queued: waiting, active } = f.busy('x');
  assert.equal(waiting, 1);
  assert.deepEqual(active.map(r => r.url), ['https://a.example/5']);
  assert.ok(active[0].since >= before && active[0].since <= Date.now());
  net.open('https://a.example/5');
  await running;
  await new Promise(r => setTimeout(r));
  net.open('https://a.example/6');
  await queued;
  assert.deepEqual(f.busy('x'), { queued: 0, active: [] });
  assert.equal(f.busy('y').active.length, 1);
  net.open('https://b.example/7');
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

// A network where some kinds of paths refuse cross-origin reads, as browsers report them: a TypeError.
function corsNetwork(refused = () => false) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    if (init.signal?.aborted) throw init.signal.reason;
    if (url.startsWith(PROXY)) return new Response('proxied', { status: decodeURIComponent(url.slice(PROXY.length)).includes('secret') ? 401 : 200 });
    if (url.includes('abort')) throw new DOMException('stopped', 'AbortError');
    if (refused(url)) throw new TypeError('Failed to fetch');
    return new Response('direct', { status: url.includes('secret') ? 401 : 200 });
  };
  return { fetch, calls };
}
const PROXY = 'https://proxy.example/proxy?url=';
const via = url => PROXY + encodeURIComponent(url);
const memoryStorage = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), data };
};

test('path kinds are a host, a first path segment and a number of segments', () => {
  assert.equal(pathKind('https://m.example/users/alice'), 'm.example users/2');
  assert.equal(pathKind('https://m.example/users/alice/outbox?page=true'), 'm.example users/3');
  assert.equal(pathKind('https://s.example/'), 's.example /0');
});

test('requests go directly to servers that allow it', async () => {
  const net = corsNetwork();
  const seen = [];
  const f = createFetcher({ fetch: net.fetch, proxy: PROXY, memory: proxyMemory(null), onRequest: (e, stage) => stage === 'end' && seen.push(e.route) });
  assert.equal(await (await f.forTag('x')('https://s.example/ruben')).text(), 'direct');
  assert.deepEqual(net.calls, ['https://s.example/ruben']);
  assert.deepEqual(seen, ['direct']);
});

test('a refused direct request is retried through the proxy, and its kind of path goes there next time', async () => {
  const net = corsNetwork(url => url.includes('/outbox'));
  const entries = [];
  const f = createFetcher({ fetch: net.fetch, proxy: PROXY, memory: proxyMemory(null), onRequest: (e, stage) => stage === 'end' && entries.push(e) });
  const first = await f.forTag('outbox')('https://m.example/users/alice/outbox');
  assert.equal(await first.text(), 'proxied');
  assert.equal(first.url, 'https://m.example/users/alice/outbox', 'a proxied response keeps its own URL');
  assert.equal(await (await f.forTag('outbox')('https://m.example/users/bob/outbox?page=true')).text(), 'proxied');
  assert.equal(await (await f.forTag('author')('https://m.example/users/bob')).text(), 'direct', 'another kind still goes directly');
  assert.deepEqual(net.calls, [
    'https://m.example/users/alice/outbox', via('https://m.example/users/alice/outbox'),
    via('https://m.example/users/bob/outbox?page=true'),
    'https://m.example/users/bob',
  ]);
  assert.deepEqual(entries.map(e => [e.route, e.status, Boolean(e.refused)]), [['direct', -1, true], ['proxy', 200, false], ['proxy', 200, false], ['direct', 200, false]]);
  assert.deepEqual(f.log.map(e => e.route), ['direct', 'proxy', 'proxy', 'direct'], 'every network request is logged');
});

test('concurrent refused requests of a new kind all fall back', async () => {
  const net = corsNetwork(url => url.includes('/outbox'));
  const f = createFetcher({ fetch: net.fetch, proxy: PROXY, memory: proxyMemory(null) });
  const texts = await Promise.all(['a', 'b', 'c'].map(u => f.forTag('outbox')(`https://m.example/users/${u}/outbox`).then(r => r.text())));
  assert.deepEqual(texts, ['proxied', 'proxied', 'proxied']);
});

test('HTTP errors and aborts are answers, not reasons to use the proxy', async () => {
  const net = corsNetwork();
  const f = createFetcher({ fetch: net.fetch, proxy: PROXY, memory: proxyMemory(null) });
  assert.equal((await f.forTag('x')('https://m.example/users/secret')).status, 401);
  await assert.rejects(f.forTag('x')('https://m.example/abort'), { name: 'AbortError' });
  assert.deepEqual(net.calls, ['https://m.example/users/secret', 'https://m.example/abort']);
});

test('direct requests never use the proxy, and without a proxy everything is direct', async () => {
  const refused = url => url.includes('/outbox');
  const withProxy = corsNetwork(refused);
  const f = createFetcher({ fetch: withProxy.fetch, proxy: PROXY, memory: proxyMemory(null) });
  await assert.rejects(f.forTag('api', { direct: true })('https://m.example/users/a/outbox'), TypeError);
  assert.deepEqual(withProxy.calls, ['https://m.example/users/a/outbox']);
  const alone = corsNetwork(refused);
  const g = createFetcher({ fetch: alone.fetch, memory: proxyMemory(null) });
  await assert.rejects(g.forTag('outbox')('https://m.example/users/a/outbox'), TypeError);
  assert.deepEqual(alone.calls, ['https://m.example/users/a/outbox']);
});

test('refused kinds are remembered in storage for a day', async () => {
  let now = 1000;
  const storage = memoryStorage();
  const net = corsNetwork(url => url.includes('/outbox'));
  const f = createFetcher({ fetch: net.fetch, proxy: PROXY, memory: proxyMemory(storage, () => now) });
  await f.forTag('outbox')('https://m.example/users/a/outbox');
  assert.deepEqual(JSON.parse(storage.data.get('traversodon:needs-proxy')), { 'm.example users/3': 1000 });

  const later = proxyMemory(storage, () => now);
  assert.equal(later.has('m.example users/3'), true, 'a new page load skips the direct attempt');
  now += 24 * 60 * 60 * 1000;
  assert.equal(later.has('m.example users/3'), false, 'a day later, the direct request is tried again');
  assert.equal(proxyMemory(storage, () => now).has('m.example users/3'), false);
  assert.equal(proxyMemory({ getItem: () => 'not json', setItem: () => { throw new Error('full'); } }).has('x'), false, 'broken storage is ignored');
});

test('a fresh request revalidates with the server, and later requests share its answer', async () => {
  let version = 1;
  const inits = [];
  const fetch = async (url, init) => {
    inits.push(init);
    return new Response(`{"v":${version}}`, { status: 200 });
  };
  const f = createFetcher({ fetch, cache: true });
  const url = 'https://a.example/outbox?page=true';
  assert.deepEqual(await (await f.forTag('outbox')(url)).json(), { v: 1 });
  version = 2;
  assert.deepEqual(await (await f.forTag('outbox')(url)).json(), { v: 1 }, 'from the cache');
  assert.equal(new TextDecoder().decode((await f.stored(url, null)).body), '{"v":1}', 'what the cache holds, without asking');
  assert.deepEqual(await (await f.forTag('refresh', { fresh: true })(url)).json(), { v: 2 });
  assert.equal(inits[1].cache, 'no-cache', 'the browser cache revalidates instead of answering');
  assert.equal(inits[0].cache, undefined);
  assert.deepEqual(await (await f.forTag('outbox')(url)).json(), { v: 2 }, 'the fresh answer replaced the cached one');
  assert.equal(inits.length, 2);
  assert.equal(await f.stored('https://a.example/never'), null);
});

// Servers that refuse unsigned reads of their actors, and a signing proxy that reads them.
function signingNetwork() {
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    if (url.startsWith(PROXY)) return new Response('signed', { status: 200, headers: { 'hermit-crab-signed': 'true' } });
    return new Response('{"error":"Request not signed"}', { status: url.includes('forbidden') ? 403 : 401 });
  };
  return { fetch, calls };
}

test('a signing proxy reads what servers refuse unsigned, and that kind of path goes there next time', async () => {
  const net = signingNetwork();
  const storage = memoryStorage();
  const entries = [];
  const f = createFetcher({
    fetch: net.fetch, proxy: PROXY, proxySigns: true, memory: proxyMemory(null),
    signingMemory: proxyMemory(storage, Date.now, 'traversodon:needs-signing'), onRequest: (e, stage) => stage === 'end' && entries.push(e),
  });
  assert.equal(await (await f.forTag('profile')('https://m.example/users/carol')).text(), 'signed');
  assert.equal(await (await f.forTag('profile')('https://m.example/users/dave')).text(), 'signed');
  assert.equal(await (await f.forTag('profile')('https://m.example/forbidden')).text(), 'signed', 'also after a 403');
  assert.deepEqual(net.calls, [
    'https://m.example/users/carol', via('https://m.example/users/carol'),
    via('https://m.example/users/dave'),
    'https://m.example/forbidden', via('https://m.example/forbidden'),
  ]);
  assert.deepEqual(entries.map(e => [e.route, e.status, e.signed]), [
    ['direct', 401, false], ['proxy', 200, true], ['proxy', 200, true], ['direct', 403, false], ['proxy', 200, true],
  ]);
  assert.deepEqual(Object.keys(JSON.parse(storage.data.get('traversodon:needs-signing'))), ['m.example users/2', 'm.example forbidden/1']);
});

test('refusals stay answers without a signing proxy, and for requests that must go to the server itself', async () => {
  const net = signingNetwork();
  const cors = createFetcher({ fetch: net.fetch, proxy: PROXY, memory: proxyMemory(null), signingMemory: proxyMemory(null) });
  assert.equal((await cors.forTag('profile')('https://m.example/users/carol')).status, 401);
  const signing = createFetcher({ fetch: net.fetch, proxy: PROXY, proxySigns: true, memory: proxyMemory(null), signingMemory: proxyMemory(null) });
  assert.equal((await signing.forTag('api', { direct: true })('https://m.example/users/carol')).status, 401);
  assert.deepEqual(net.calls, ['https://m.example/users/carol', 'https://m.example/users/carol']);
});

test('a cached document keeps whether it was signed', async () => {
  const net = signingNetwork();
  const entries = [];
  const f = createFetcher({
    fetch: net.fetch, proxy: PROXY, proxySigns: true, cache: true, memory: proxyMemory(null), signingMemory: proxyMemory(null),
    onRequest: (e, stage) => stage !== 'start' && entries.push(e),
  });
  await f.forTag('profile')('https://m.example/users/carol');
  await f.forTag('profile')('https://m.example/users/carol');
  assert.deepEqual(entries.map(e => [e.route, e.cached ?? false, e.signed]), [['direct', false, false], ['proxy', false, true], ['proxy', true, true]]);
});

test('what a CORS proxy says about signing is not taken for a signature', async () => {
  const f = createFetcher({
    fetch: async () => new Response('{}', { headers: { 'hermit-crab-signed': 'true' } }),
    memory: proxyMemory(null), onRequest: (e, stage) => stage === 'end' && assert.equal(e.signed, false),
  });
  await f.forTag('x')('https://m.example/users/carol');
});
