// CORS proxy for ActivityPub and JSON-LD GETs, written against the fetch API so it runs unchanged on
// Cloudflare Workers (proxy/worker.js) and in Node (scripts/proxy.mjs).
// Browsers can't read Mastodon's ActivityPub documents from another site: they carry no CORS headers.

const ACCEPT = 'application/activity+json, application/ld+json;q=0.9';
const JSON_TYPE = /^application\/(?:[\w.-]+\+)?json\s*(?:;|$)/i;
// Literal private addresses only. Names that resolve to private addresses are unreachable from a Worker anyway.
const isPrivateHost = host => /(?:^|\.)localhost\.?$/i.test(host)
  || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/.test(host)
  || /^\[(?:::1?\]|f[cd]|fe80|::ffff:)/i.test(host);
const MAX_REDIRECTS = 3;

export function createProxy({
  allowedOrigins = ['https://traversodon.rubensworks.net', 'https://rubensworks.github.io'],
  requireOrigin = false,
  allowLocal = false,
  userAgent = 'comunica-mastodon-prototype/0.1 (proxy)',
  timeoutMs = 15000,
  fetch = globalThis.fetch,
} = {}) {
  const origins = new Set(allowedOrigins);
  const allowedTarget = url => url.protocol === 'https:' && !isPrivateHost(url.hostname) || allowLocal && /^https?:$/.test(url.protocol);

  return async function handle(request) {
    const { pathname, searchParams } = new URL(request.url);
    const origin = request.headers.get('origin');
    const cors = origin && origins.has(origin)
      ? {
          'access-control-allow-origin': origin,
          'access-control-allow-headers': 'accept',
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-expose-headers': 'link',
          'access-control-allow-private-network': 'true',
          vary: 'Origin',
        }
      : { vary: 'Origin' };
    const reply = (status, text) => new Response(text, { status, headers: { ...cors, 'content-type': 'text/plain; charset=utf-8' } });

    if (request.method === 'OPTIONS') return reply(204, null);
    if (request.method !== 'GET') return reply(405, 'Only GET');
    if (pathname === '/proxy/health') return reply(200, 'ok');
    if (pathname !== '/proxy') return reply(404, 'Not found');
    // Without this, any website could use a hosted proxy as a free relay.
    if (requireOrigin && !(origin && origins.has(origin))) return reply(403, 'Origin not allowed');

    let url;
    try {
      url = new URL(searchParams.get('url'));
    } catch {
      return reply(400, 'Missing or invalid url parameter');
    }
    const clientAccept = request.headers.get('accept') ?? '';
    const headers = { accept: /json/i.test(clientAccept) ? clientAccept : ACCEPT, 'user-agent': userAgent };
    // The browser's cache revalidates a stored copy with these, so that an unchanged document comes back as a bodiless 304.
    for (const h of ['if-none-match', 'if-modified-since']) {
      const v = request.headers.get(h);
      if (v) headers[h] = v;
    }

    let upstream;
    try {
      for (let hop = 0; ; hop++) {
        if (!allowedTarget(url)) return reply(400, 'Only public https URLs');
        upstream = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
        const next = upstream.status >= 300 && upstream.status < 400 && upstream.headers.get('location');
        if (!next) break;
        if (hop === MAX_REDIRECTS) return reply(502, 'Too many redirects');
        url = new URL(next, url);
      }
    } catch (e) {
      return reply(504, `Upstream failed: ${e.name}`);
    }

    const type = upstream.headers.get('content-type') ?? '';
    if (upstream.ok && !JSON_TYPE.test(type)) return reply(415, 'Only ActivityPub and JSON-LD documents are proxied');
    const out = new Headers(cors);
    for (const h of ['content-type', 'link', 'cache-control', 'etag', 'last-modified']) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    return new Response(upstream.ok ? upstream.body : null, { status: upstream.status, headers: out });
  };
}
