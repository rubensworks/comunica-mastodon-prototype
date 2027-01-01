// Comunica's browser Accept header is cut to 128 bytes and ends in */*, which makes Rails apps such as
// Mastodon ignore it and serve HTML. Document requests therefore ask for ActivityStreams explicitly.
export const AP_ACCEPT = 'application/activity+json, application/ld+json;q=0.9';

import { CONTEXTS } from './contexts.js';

const bundledContext = url => CONTEXTS[url.replace(/^http:/, 'https:').replace(/#.*$/, '')];

// Polite fetch wrapper: per-host and global concurrency limits, timeouts, optional proxy, and a request log.
export function createFetcher({
  fetch: baseFetch = globalThis.fetch.bind(globalThis),
  proxy = '',
  perHost = 2,
  maxActive = 6,
  timeoutMs = 15000,
  userAgent = '',
  onRequest = () => {},
  signal,
} = {}) {
  const log = [];
  const queue = [];
  const hostActive = new Map();
  let active = 0;
  signal?.addEventListener('abort', () => {
    for (const job of queue.splice(0)) job.reject(signal.reason);
  }, { once: true });

  function pump() {
    for (let i = 0; i < queue.length && active < maxActive; i++) {
      const job = queue[i];
      if ((hostActive.get(job.host) ?? 0) >= perHost) continue;
      queue.splice(i--, 1);
      active++;
      hostActive.set(job.host, (hostActive.get(job.host) ?? 0) + 1);
      job.run().finally(() => {
        active--;
        hostActive.set(job.host, hostActive.get(job.host) - 1);
        pump();
      });
    }
  }

  function forTag(tag, { direct = false } = {}) {
    return (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input.url ?? String(input));
      const context = bundledContext(url);
      if (context) return Promise.resolve(withUrl(new Response(JSON.stringify(context), { headers: { 'content-type': 'application/ld+json' } }), url));
      const host = new URL(url).host;
      if (signal?.aborted) return Promise.reject(signal.reason);
      return new Promise((resolve, reject) => {
        queue.push({ host, reject, run: async () => {
          const entry = { url, host, tag, status: 0, ms: 0 };
          const t0 = Date.now();
          log.push(entry);
          onRequest(entry, 'start');
          const timeout = AbortSignal.timeout(timeoutMs);
          const signals = AbortSignal.any([init.signal, signal, timeout].filter(Boolean));
          try {
            const headers = new Headers(init.headers);
            if (userAgent) headers.set('user-agent', userAgent);
            if (headers.get('accept')?.includes('application/n-quads')) headers.set('accept', AP_ACCEPT);
            const useProxy = proxy && !direct;
            const res = await baseFetch(useProxy ? proxy + encodeURIComponent(url) : url, { ...init, headers, signal: signals });
            entry.status = res.status;
            entry.ms = Date.now() - t0;
            onRequest(entry, 'end');
            resolve(useProxy ? withUrl(res, url) : res);
          } catch (error) {
            entry.status = -1;
            entry.error = error.name === 'TimeoutError' ? 'timeout' : (error.message || error.name);
            entry.ms = Date.now() - t0;
            onRequest(entry, 'end');
            reject(error);
          }
        } });
        pump();
      });
    };
  }

  return { forTag, log };
}

// A proxied response must report the original URL, since Comunica uses it as the document IRI.
function withUrl(res, url) {
  const copy = new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperty(copy, 'url', { value: url });
  return copy;
}
