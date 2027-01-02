// The service worker of the home screen app. It keeps the app shell, the pages and built files that vite.config.js
// lists at build time, so the app opens without the network. It never touches other requests: fediverse documents,
// the proxy and fonts go to the network as they would without it.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const PREFIX = 'traversodon-shell-';
const CACHE = `${PREFIX}${VERSION}`;
// How long a page waits for the network before the kept copy answers.
const NETWORK_WAIT = 3000;

const scope = self.registration.scope;
const shell = new Set(FILES.map(f => new URL(f, scope).href));
const PAGES = { [scope]: scope, [new URL('index.html', scope).href]: scope, [new URL('findings.html', scope).href]: new URL('findings.html', scope).href };
// Built files carry a hash of their contents in their name, so a kept copy of one is never stale.
const hashed = url => url.startsWith(new URL('assets/', scope).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([...shell].map(url => new Request(url, { cache: hashed(url) ? 'default' : 'no-cache' })));
    await self.skipWaiting();
  })());
});

// Keeps the previous shell too: a page that is still open may load a file of its version later.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const ours = (await caches.keys()).filter(k => k.startsWith(PREFIX) && k !== CACHE);
    await Promise.all(ours.slice(0, -1).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  url.hash = '';
  if (request.mode === 'navigate') {
    if (PAGES[url.href]) event.respondWith(page(event, PAGES[url.href]));
  } else if (shell.has(url.href)) {
    event.respondWith(kept(url.href).then(copy => copy ?? fetch(request)));
  }
});

// Pages come from the network, so a new version shows at once, and from the shell when the network fails or is slow.
// The shell itself changes only when a new service worker installs, so its pages always match its files.
async function page(event, key) {
  const network = fetch(event.request);
  event.waitUntil(network.then(() => {}, () => {}));
  const slow = new Promise(resolve => setTimeout(resolve, NETWORK_WAIT, null));
  const answer = await Promise.race([network.catch(() => null), slow]);
  if (answer) return answer;
  return (await kept(key)) ?? network;
}

// This version's copy, else the previous version's.
async function kept(key) {
  return (await (await caches.open(CACHE)).match(key)) ?? caches.match(key);
}
