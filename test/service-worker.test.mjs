import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { serviceWorker } from '../vite.config.js';

const SCOPE = 'https://pages.test/app/';

// The sw.js that the build writes for this bundle.
function build(bundle) {
  let source = null;
  serviceWorker().generateBundle.call({ emitFile: f => { source = f.source; } }, {}, Object.fromEntries(bundle.map(f => [f.fileName, f])));
  return source;
}
const BUNDLE = [
  { fileName: 'index.html', type: 'asset', source: '<html>1</html>' },
  { fileName: 'findings.html', type: 'asset', source: '<html>f</html>' },
  { fileName: 'assets/index-abc.js', type: 'chunk', code: 'app()' },
  { fileName: 'assets/index-abc.js.map', type: 'asset', source: '{}' },
  { fileName: 'assets/query-panel-def.js', type: 'chunk', code: 'panel()' },
];

function fakeCaches() {
  const store = new Map();
  const cacheOf = name => {
    const entries = store.get(name) ?? store.set(name, new Map()).get(name);
    return {
      entries,
      async addAll(requests) {
        for (const r of requests) entries.set(r.url, await globalFetch(r));
      },
      async put(key, response) { entries.set(String(key.url ?? key), response); },
      async match(key) { return entries.get(String(key.url ?? key))?.clone(); },
    };
  };
  let globalFetch;
  return {
    store,
    useFetch: f => { globalFetch = f; },
    api: {
      open: async name => cacheOf(name),
      keys: async () => [...store.keys()],
      delete: async name => store.delete(name),
      async match(key) {
        for (const name of store.keys()) {
          const hit = await cacheOf(name).match(key);
          if (hit) return hit;
        }
        return undefined;
      },
    },
  };
}

// Runs sw.js in a sandbox with fake caches and network. `network` maps URLs to bodies, or to null for a failure.
function worker(source, network, { caches = fakeCaches(), wait = 0 } = {}) {
  const handlers = {};
  const requests = [];
  const fetch = async request => {
    const url = request.url ?? String(request);
    requests.push({ url, cache: request.cache });
    if (wait) await new Promise(r => setTimeout(r, wait));
    const body = url in network ? network[url] : network[url.split('?')[0]];
    if (body === undefined) return new Response('missing', { status: 404 });
    if (body === null) throw new TypeError('network down');
    return new Response(body);
  };
  caches.useFetch(fetch);
  const self = {
    registration: { scope: SCOPE },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(source, { self, caches: caches.api, fetch, Request, Response, URL, setTimeout, Promise });
  const dispatch = async (type, props = {}) => {
    const waits = [];
    let response = null;
    handlers[type]({ ...props, waitUntil: p => waits.push(p), respondWith: p => { response = p; } });
    if (type !== 'fetch') await Promise.all(waits);
    return response && (await response);
  };
  return {
    requests, caches,
    install: () => dispatch('install'),
    activate: () => dispatch('activate'),
    get: (url, mode = 'cors') => dispatch('fetch', { request: { url, method: 'GET', mode } }),
  };
}

const shellUrls = ['', 'assets/index-abc.js', 'assets/query-panel-def.js', 'findings.html', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon.svg', 'manifest.webmanifest'].map(f => SCOPE + f);
const online = Object.fromEntries(shellUrls.map(u => [u, `body of ${u}`]));

test('the build lists the app shell: pages, built files, the manifest and the icons, not source maps', () => {
  const source = build(BUNDLE);
  const files = JSON.parse(source.match(/const FILES = (\[.*\]);/)[1]);
  assert.deepEqual(files.map(f => new URL(f, SCOPE).href).sort(), [...shellUrls].sort());
  assert.notEqual(source.match(/const VERSION = "(\w+)"/)[1], build([...BUNDLE.slice(0, 2), { ...BUNDLE[2], code: 'app(2)' }, ...BUNDLE.slice(3)]).match(/const VERSION = "(\w+)"/)[1], 'a changed file changes the version');
});

test('installs the shell, revalidating the files that keep their name', async () => {
  const sw = worker(build(BUNDLE), online);
  await sw.install();
  assert.deepEqual(new Set(sw.requests.map(r => r.url)), new Set(shellUrls));
  for (const r of sw.requests) assert.equal(r.cache, r.url.includes('/assets/') ? 'default' : 'no-cache', r.url);
  const [name] = sw.caches.store.keys();
  assert.match(name, /^traversodon-shell-\w{12}$/);
});

test('leaves everything but the shell to the network', async () => {
  const sw = worker(build(BUNDLE), online);
  await sw.install();
  for (const url of ['https://mastodon.social/users/Gargron', 'https://fonts.gstatic.com/geist.woff2', `${SCOPE}proxy?url=https%3A%2F%2Fa.test%2F`, `${SCOPE}data/threads.json`]) {
    assert.equal(await sw.get(url), null, url);
    assert.equal(await sw.get(url, 'navigate'), null, `${url} opened as a page`);
  }
  const post = worker(build(BUNDLE), online);
  assert.equal(await post.get(`${SCOPE}assets/index-abc.js`).then(() => 'handled'), 'handled');
});

test('built files come from the shell, without the network', async () => {
  const network = { ...online };
  const sw = worker(build(BUNDLE), network);
  await sw.install();
  sw.requests.length = 0;
  for (const u of shellUrls) network[u] = null;
  assert.equal(await (await sw.get(`${SCOPE}assets/index-abc.js?v=1`)).text(), `body of ${SCOPE}assets/index-abc.js`);
  assert.equal(sw.requests.length, 0);
});

test('pages come from the network, and from the shell when it fails or is slow', async () => {
  const network = { ...online, [SCOPE]: 'new page', [`${SCOPE}index.html`]: 'new page' };
  const caches = fakeCaches();
  const sw = worker(build(BUNDLE), { ...online }, { caches });
  await sw.install();
  const live = worker(build(BUNDLE), network, { caches });
  assert.equal(await (await live.get(`${SCOPE}?home=local`, 'navigate')).text(), 'new page', 'a new version shows at once');
  assert.equal(await (await live.get(`${SCOPE}index.html`, 'navigate')).text(), 'new page');
  network[SCOPE] = null;
  assert.equal(await (await live.get(`${SCOPE}?launch`, 'navigate')).text(), `body of ${SCOPE}`, 'offline, the kept page');
  network[`${SCOPE}findings.html`] = null;
  assert.equal(await (await live.get(`${SCOPE}findings.html`, 'navigate')).text(), `body of ${SCOPE}findings.html`);
  const slow = worker(build(BUNDLE), { ...network, [SCOPE]: 'late page' }, { caches, wait: 3500 });
  const started = Date.now();
  assert.equal(await (await slow.get(SCOPE, 'navigate')).text(), `body of ${SCOPE}`, 'a slow network leaves the kept page to answer');
  assert.ok(Date.now() - started < 3400);
});

test('a new version keeps the previous shell, for pages still open, and drops older ones', async () => {
  const caches = fakeCaches();
  const versions = [1, 2, 3].map(n => build([{ ...BUNDLE[0], source: `<html>${n}</html>` }, ...BUNDLE.slice(1)]));
  for (const source of versions) {
    const sw = worker(source, online, { caches });
    await sw.install();
    await sw.activate();
  }
  const names = [...caches.store.keys()];
  assert.equal(names.length, 2);
  assert.ok(versions[2].includes(names[1].replace('traversodon-shell-', '')), 'the newest');
  assert.ok(versions[1].includes(names[0].replace('traversodon-shell-', '')), 'and the one before');
});
