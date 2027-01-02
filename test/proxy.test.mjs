import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProxy } from '../proxy/handler.js';

const PAGE = 'https://rubensworks.github.io';
const NOTE = 'https://mastodon.example/users/alice/statuses/1';
const ask = (handle, target, headers = { origin: PAGE }) =>
  handle(new Request(`https://proxy.example/proxy?url=${encodeURIComponent(target)}`, { headers }));

function upstream(routes) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const route = routes[String(url)];
    if (!route) return new Response('missing', { status: 404 });
    return new Response(route.body ?? null, { status: route.status ?? 200, headers: route.headers ?? {} });
  };
  return { fetch, calls };
}

test('forwards ActivityPub documents with CORS for the allowed page', async () => {
  const up = upstream({ [NOTE]: { body: '{"id":"x"}', headers: { 'content-type': 'application/activity+json', link: '<a>; rel="x"' } } });
  const res = await ask(createProxy({ fetch: up.fetch }), NOTE);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"id":"x"}');
  assert.equal(res.headers.get('access-control-allow-origin'), PAGE);
  assert.equal(res.headers.get('access-control-expose-headers'), 'link');
  assert.equal(res.headers.get('link'), '<a>; rel="x"');
  assert.match(up.calls[0].init.headers.accept, /activity\+json/);
});

test('passes on refusals such as 401 for servers that require signed requests', async () => {
  const up = upstream({ [NOTE]: { status: 401, body: 'Request not signed', headers: { 'content-type': 'text/plain' } } });
  const res = await ask(createProxy({ fetch: up.fetch }), NOTE);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('access-control-allow-origin'), PAGE);
});

test('passes validators both ways, so that the browser cache can revalidate through the proxy', async () => {
  const etag = 'W/"abc"';
  const fetch = async (url, init) => new Response(init.headers['if-none-match'] === etag ? null : '{"id":"x"}', {
    status: init.headers['if-none-match'] === etag ? 304 : 200,
    headers: { 'content-type': 'application/activity+json', etag, 'last-modified': 'Sat, 02 Jan 2027 08:00:00 GMT', 'cache-control': 'max-age=60, public' },
  });
  const handle = createProxy({ fetch });
  const first = await ask(handle, NOTE);
  assert.equal(first.headers.get('etag'), etag);
  assert.equal(first.headers.get('last-modified'), 'Sat, 02 Jan 2027 08:00:00 GMT');
  const again = await ask(handle, NOTE, { origin: PAGE, 'if-none-match': etag });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), '');
  assert.equal(again.headers.get('etag'), etag);
  assert.equal(again.headers.get('access-control-allow-origin'), PAGE);
});

test('refuses to relay anything that is not JSON', async () => {
  const up = upstream({ [NOTE]: { body: '<html>', headers: { 'content-type': 'text/html' } } });
  assert.equal((await ask(createProxy({ fetch: up.fetch }), NOTE)).status, 415);
});

test('refuses private and non-https targets, also after a redirect', async () => {
  const up = upstream({ [NOTE]: { status: 302, headers: { location: 'http://127.0.0.1/secret' } } });
  const handle = createProxy({ fetch: up.fetch });
  for (const target of ['http://mastodon.example/x', 'https://localhost/x', 'https://10.0.0.1/x', 'https://[::1]/x']) {
    assert.equal((await ask(handle, target)).status, 400, target);
  }
  assert.equal((await ask(handle, NOTE)).status, 400);
  assert.equal(up.calls.length, 1, 'the redirect target is never fetched');
});

test('follows public redirects', async () => {
  const ctx = 'https://contexts.example/as.jsonld';
  const up = upstream({
    'https://w3id.example/as': { status: 301, headers: { location: ctx } },
    [ctx]: { body: '{}', headers: { 'content-type': 'application/ld+json' } },
  });
  const res = await ask(createProxy({ fetch: up.fetch }), 'https://w3id.example/as');
  assert.equal(res.status, 200);
});

test('a hosted proxy only serves the allowed pages', async () => {
  const up = upstream({ [NOTE]: { body: '{}', headers: { 'content-type': 'application/activity+json' } } });
  const handle = createProxy({ fetch: up.fetch, requireOrigin: true });
  assert.equal((await ask(handle, NOTE, {})).status, 403);
  const other = await ask(handle, NOTE, { origin: 'https://elsewhere.example' });
  assert.equal(other.status, 403);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  assert.equal((await ask(handle, NOTE)).status, 200);
  assert.equal(up.calls.length, 1);
});

test('answers health checks and preflights', async () => {
  const handle = createProxy({ fetch: upstream({}).fetch });
  assert.equal(await (await handle(new Request('https://proxy.example/proxy/health'))).text(), 'ok');
  const pre = await handle(new Request('https://proxy.example/proxy?url=x', { method: 'OPTIONS', headers: { origin: PAGE } }));
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
});

test('the Worker entry uses the configured origins and refuses others', async () => {
  const { default: worker } = await import('../proxy/worker.js');
  const toml = await (await import('node:fs/promises')).readFile(new URL('../proxy/wrangler.toml', import.meta.url), 'utf8');
  const env = { ALLOWED_ORIGINS: toml.match(/ALLOWED_ORIGINS = "([^"]+)"/)[1], USER_AGENT: 'test' };
  const health = await worker.fetch(new Request('https://w.example/proxy/health', { headers: { origin: PAGE } }), env);
  assert.equal(health.headers.get('access-control-allow-origin'), PAGE);
  const refused = await worker.fetch(new Request(`https://w.example/proxy?url=${encodeURIComponent(NOTE)}`, { headers: { origin: 'https://elsewhere.example' } }), env);
  assert.equal(refused.status, 403);
});
