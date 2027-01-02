// Comunica's browser Accept header is cut to 128 bytes and ends in */*, which makes Rails apps such as
// Mastodon ignore it and serve HTML. Document requests therefore ask for ActivityStreams explicitly.
export const AP_ACCEPT = 'application/activity+json, application/ld+json;q=0.9';
// Static hosts serve ActivityPub files as plain application/json; read their embedded @context anyway.
export const QUERY_CONTEXT = { lenient: true, '@comunica/actor-rdf-parse-jsonld:parserOptions': { ignoreMissingContextLinkHeader: true } };

// Comunica 5.6 loses property path results when queries over the same document overlap in one engine,
// so such queries run one after another; queries over other documents still run in parallel.
export function oneAtATimePerSource() {
  const tails = new Map();
  return (key, fn) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    tail.then(() => tails.get(key) === tail && tails.delete(key));
    return run;
  };
}

import { CONTEXTS } from './contexts.js';

const bundledContext = url => CONTEXTS[url.replace(/^http:/, 'https:').replace(/#.*$/, '')];
export const isBundledContext = url => Boolean(bundledContext(url));
// Statuses that say something about the document itself, so asking again soon would not change them.
const CACHEABLE = new Set([200, 401, 403, 404, 410]);

// Servers allow cross-origin reads per kind of path: Mastodon does for actors and its API, not for outboxes.
export function pathKind(url) {
  const u = new URL(url);
  const segments = u.pathname.split('/').filter(Boolean);
  return `${u.host} ${segments[0] ?? ''}/${segments.length}`;
}

const NEEDS_PROXY = 'traversodon:needs-proxy';
const NEEDS_SIGNING = 'traversodon:needs-signing';
const NEEDS_PROXY_MS = 24 * 60 * 60 * 1000;
// Statuses of servers that only answer signed requests, which a signing proxy can make.
const UNSIGNED_REFUSED = new Set([401, 403]);

// The kinds of paths that refused a direct request, kept for a day so that they go straight to the proxy.
export function proxyMemory(storage, now = Date.now, key = NEEDS_PROXY) {
  const read = () => {
    try {
      return JSON.parse(storage?.getItem(key) ?? '{}') ?? {};
    } catch {
      return {};
    }
  };
  const fresh = at => now() - at < NEEDS_PROXY_MS;
  const known = new Map(Object.entries(read()).filter(([, at]) => fresh(at)));
  return {
    has: kind => known.has(kind) && (fresh(known.get(kind)) || !known.delete(kind)),
    add(kind) {
      known.set(kind, now());
      const stored = Object.fromEntries(Object.entries({ ...read(), ...Object.fromEntries(known) }).filter(([, at]) => fresh(at)));
      try {
        storage?.setItem(key, JSON.stringify(stored));
      } catch {}
    },
  };
}

const browserStorage = () => {
  try {
    return globalThis.document ? globalThis.localStorage : null;
  } catch {
    return null;
  }
};

// Polite fetch wrapper: per-host and global concurrency limits, timeouts, a request log,
// an optional proxy for documents that servers refuse to share cross-origin,
// and optionally a cache that also merges concurrent requests for the same document.
// With proxySigns, the proxy signs requests (hermit-crab proxy), so documents refused unsigned are asked again through it.
export function createFetcher({
  fetch: baseFetch = globalThis.fetch.bind(globalThis),
  proxy = '',
  proxySigns = false,
  perHost = 2,
  maxActive = 6,
  timeoutMs = 15000,
  userAgent = '',
  onRequest = () => {},
  signal,
  cache = false,
  cacheMs = 10 * 60 * 1000,
  cacheSize = 800,
  memory = proxyMemory(browserStorage()),
  signingMemory = proxyMemory(browserStorage(), Date.now, NEEDS_SIGNING),
} = {}) {
  const log = [];
  const queue = [];
  const hostActive = new Map();
  const store = new Map();
  const running = new Set();
  let active = 0;
  signal?.addEventListener('abort', () => {
    for (const job of [...queue]) job.cancel(signal.reason);
  }, { once: true });

  function pump() {
    for (const low of [false, true]) {
      for (let i = 0; i < queue.length && active < maxActive; i++) {
        const job = queue[i];
        if (job.low !== low || (hostActive.get(job.host) ?? 0) >= perHost) continue;
        queue.splice(i--, 1);
        active++;
        job.since = Date.now();
        running.add(job);
        hostActive.set(job.host, (hostActive.get(job.host) ?? 0) + 1);
        job.run().finally(() => {
          active--;
          running.delete(job);
          hostActive.set(job.host, hostActive.get(job.host) - 1);
          pump();
        });
      }
    }
  }

  // One network request, shared by every caller that asks for the same document while it is pending.
  function createJob({ url, host, tag, init, headers, direct, low, key }) {
    const controller = new AbortController();
    const job = { url, host, tag, low, waiters: 0 };
    job.result = new Promise((resolve, reject) => {
      job.cancel = reason => {
        const i = queue.indexOf(job);
        if (i >= 0) {
          queue.splice(i, 1);
          reject(reason);
        }
        controller.abort(reason);
      };
      const attempt = async route => {
        const entry = { url, host, tag, status: 0, ms: 0, route };
        const t0 = Date.now();
        log.push(entry);
        onRequest(entry, 'start');
        try {
          const signals = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
          const res = await baseFetch(route === 'proxy' ? proxy + encodeURIComponent(url) : url, { ...init, headers, signal: signals });
          const body = await res.arrayBuffer();
          entry.status = res.status;
          entry.signed = route === 'proxy' && res.headers.get('hermit-crab-signed') === 'true';
          entry.ms = Date.now() - t0;
          onRequest(entry, 'end');
          return { status: res.status, statusText: res.statusText, headers: [...res.headers], body, url: route === 'proxy' ? url : res.url || url, route, signed: entry.signed };
        } catch (error) {
          entry.status = -1;
          entry.error = error.name === 'TimeoutError' ? 'timeout' : (error.message || error.name);
          // Browsers report a refused cross-origin read as a TypeError, like a network failure.
          entry.refused = route === 'direct' && error.name === 'TypeError' && Boolean(proxy) && !direct;
          entry.ms = Date.now() - t0;
          onRequest(entry, 'end');
          throw error;
        }
      };
      job.run = async () => {
        const stop = [controller.signal, signal].find(s => s?.aborted);
        if (stop) return reject(stop.reason);
        const kind = pathKind(url);
        const signs = proxySigns && proxy && !direct;
        try {
          if (proxy && !direct && (memory.has(kind) || (signs && signingMemory.has(kind)))) return resolve(await attempt('proxy'));
          let record;
          try {
            record = await attempt('direct');
          } catch (error) {
            if (error.name !== 'TypeError' || !proxy || direct || controller.signal.aborted || signal?.aborted) throw error;
            memory.add(kind);
            return resolve(await attempt('proxy'));
          }
          if (signs && UNSIGNED_REFUSED.has(record.status) && !controller.signal.aborted && !signal?.aborted) {
            signingMemory.add(kind);
            return resolve(await attempt('proxy'));
          }
          resolve(record);
        } catch (error) {
          reject(error);
        }
      };
    });
    if (key) {
      store.delete(key);
      store.set(key, { at: Date.now(), job });
      const drop = () => store.get(key)?.job === job && store.delete(key);
      job.result.then(record => {
        if (!CACHEABLE.has(record.status)) drop();
        else if (store.size > cacheSize) store.delete(store.keys().next().value);
      }, drop);
    }
    queue.push(job);
    pump();
    return job;
  }

  const keyOf = (url, accept, direct) => `${direct ? 'direct ' : ''}${accept} ${url}`;

  // direct: never use the proxy, for requests that must go to the server itself.
  // fresh: ask the server again, past this cache and revalidating the browser's, and keep the answer for later requests.
  function forTag(tag, { direct = false, priority = 'normal', signal: callSignal, fresh = false } = {}) {
    return (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input.url ?? String(input));
      const context = bundledContext(url);
      if (context) return Promise.resolve(withUrl(new Response(JSON.stringify(context), { headers: { 'content-type': 'application/ld+json' } }), url));
      const stop = [signal, callSignal, init.signal].find(s => s?.aborted);
      if (stop) return Promise.reject(stop.reason);
      const host = new URL(url).host;
      const headers = new Headers(init.headers);
      if (userAgent) headers.set('user-agent', userAgent);
      if (headers.get('accept')?.includes('application/n-quads')) headers.set('accept', AP_ACCEPT);
      const key = cache && !headers.has('authorization') ? keyOf(url, headers.get('accept'), direct) : null;
      let hit = key && !fresh && store.get(key);
      if (hit && Date.now() - hit.at > cacheMs) {
        store.delete(key);
        hit = null;
      }
      const job = hit?.job ?? createJob({ url, host, tag, init: fresh ? { ...init, cache: 'no-cache' } : init, headers, direct, low: priority === 'low', key });
      job.waiters++;
      return new Promise((resolve, reject) => {
        let settled = false;
        const settle = () => {
          if (settled) return false;
          settled = true;
          job.waiters--;
          return true;
        };
        for (const s of [callSignal, init.signal].filter(Boolean)) {
          s.addEventListener('abort', () => {
            if (!settle()) return;
            if (job.waiters === 0) job.cancel(s.reason);
            reject(s.reason);
          }, { once: true });
        }
        job.result.then(record => {
          if (!settle()) return;
          if (hit) {
            const entry = { url, host, tag, status: record.status, ms: 0, cached: true, route: record.route, signed: record.signed };
            log.push(entry);
            onRequest(entry, 'cache');
          }
          resolve(toResponse(record));
        }, error => settle() && reject(error));
      });
    };
  }

  // The answer this cache holds for a document, however old, without asking the server.
  const stored = (url, accept = AP_ACCEPT) => store.get(keyOf(url, accept, false))?.job.result.catch(() => null) ?? Promise.resolve(null);

  // The requests a tag still waits for: how many are queued, and since when each running one has been on its way.
  const busy = tag => ({
    queued: queue.filter(job => job.tag === tag).length,
    active: [...running].filter(job => job.tag === tag).map(job => ({ url: job.url, since: job.since })),
  });

  return { forTag, stored, log, busy, pending: () => ({ active, queued: queue.length }) };
}

const NO_BODY = new Set([101, 204, 205, 304]);
function toResponse(record) {
  const res = new Response(NO_BODY.has(record.status) ? null : record.body.slice(0), { status: record.status, statusText: record.statusText, headers: record.headers });
  Object.defineProperty(res, 'url', { value: record.url });
  return res;
}

// A proxied response must report the original URL, since Comunica uses it as the document IRI.
function withUrl(res, url) {
  const copy = new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperty(copy, 'url', { value: url });
  return copy;
}
