import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import {
  PENDING_KEY, PUBLIC, SCOPES, SESSION_KEY, SignedOut, c2sAccount, createActivity, deleteActivity, discover, finishSignIn,
  isReturn, signInUrl, updateActivity,
} from '../src/core/c2s.js';

const ORIGIN = 'https://social.example';
const ACTOR = `${ORIGIN}/ap/test`;
const AUTHORIZE = `${ORIGIN}/oauth/authorize`;
const TOKEN = `${ORIGIN}/oauth/token`;
const REVOKE = `${ORIGIN}/oauth/revoke`;
const CLIENT = 'https://app.example/client.json';
const REDIRECT = 'https://app.example/';

const memory = (entries = {}) => {
  const data = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
};
const stored = (s, k) => JSON.parse(s.getItem(k));
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

// A server that answers the URLs in `routes`, each with a response or a function of the request, and 404 otherwise.
function server(routes) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push({ url, ...init, body: init.body == null ? undefined : String(init.body) });
    const route = routes[url];
    if (route instanceof Error) throw route;
    if (typeof route === 'function') return route(init);
    return route ? route.clone() : json({ error: 'Not found' }, 404);
  };
  return { fetch, requests };
}

const actorDoc = (extra = {}) => ({
  '@context': 'https://www.w3.org/ns/activitystreams', id: ACTOR, type: 'Person', preferredUsername: 'test',
  outbox: `${ACTOR}/outbox`, followers: `${ACTOR}/followers`,
  endpoints: { oauthAuthorizationEndpoint: AUTHORIZE, oauthTokenEndpoint: TOKEN }, ...extra,
});
const metadataDoc = (issuer = ORIGIN) => ({ issuer, authorization_endpoint: AUTHORIZE, token_endpoint: TOKEN, revocation_endpoint: REVOKE });
const WEBFINGER = `https://example.org/.well-known/webfinger?resource=${encodeURIComponent('acct:test@example.org')}`;

test('an account is found from its handle: WebFinger, the actor, its OAuth endpoints and the server metadata', async () => {
  const { fetch, requests } = server({
    [WEBFINGER]: json({ links: [{ rel: 'http://webfinger.net/rel/profile-page', href: `${ORIGIN}/@test` }, { rel: 'self', type: 'application/activity+json', href: ACTOR }] }),
    [ACTOR]: json(actorDoc()),
    [`${ORIGIN}/.well-known/oauth-authorization-server`]: json(metadataDoc()),
  });
  assert.deepEqual(await discover(' @test@example.org ', { fetch }), {
    actor: ACTOR, handle: '@test@example.org', outbox: `${ACTOR}/outbox`, followers: `${ACTOR}/followers`,
    authorize: AUTHORIZE, token: TOKEN, revoke: REVOKE, issuer: ORIGIN,
  });
  assert.equal(requests[0].headers.accept, 'application/jrd+json');
  assert.match(requests[1].headers.accept, /^application\/activity\+json/);
});

test('the metadata of an issuer with a path is found under the well-known path, and must name that issuer', async () => {
  const base = `${ORIGIN}/social`;
  const { fetch, requests } = server({
    [ACTOR]: json(actorDoc({ endpoints: { oauthAuthorizationEndpoint: `${base}/oauth/authorize`, oauthTokenEndpoint: `${base}/oauth/token` } })),
    [`${ORIGIN}/.well-known/oauth-authorization-server`]: json(metadataDoc('https://other.example')),
    [`${ORIGIN}/.well-known/oauth-authorization-server/social`]: json({ ...metadataDoc(base), revocation_endpoint: `${base}/oauth/revoke` }),
  });
  const found = await discover(ACTOR, { fetch });
  assert.equal(found.issuer, base);
  assert.equal(found.revoke, `${base}/oauth/revoke`);
  assert.equal(found.handle, null);
  assert.deepEqual(requests.map(r => r.url).slice(1), [`${ORIGIN}/.well-known/oauth-authorization-server`, `${ORIGIN}/.well-known/oauth-authorization-server/social`]);
});

test('without endpoints on the actor, the metadata names them; without either, the server offers no posting', async () => {
  const bare = actorDoc({ endpoints: undefined });
  const withMetadata = server({ [ACTOR]: json(bare), [`${ORIGIN}/.well-known/oauth-authorization-server`]: json(metadataDoc()) });
  assert.equal((await discover(ACTOR, withMetadata)).authorize, AUTHORIZE);
  const mastodon = server({ [ACTOR]: json(bare), [`${ORIGIN}/.well-known/oauth-authorization-server`]: json({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/oauth/authorize` }) });
  await assert.rejects(discover(ACTOR, mastodon), /social\.example does not offer ActivityPub’s client-to-server API, so Traversodon can’t post there/);
});

test('discovery says what went wrong', async () => {
  await assert.rejects(discover('not a handle', server({})), /not an @user@server handle or a link/);
  await assert.rejects(discover('@nobody@example.org', server({})), /example\.org does not know @nobody@example\.org/);
  await assert.rejects(discover(ACTOR, server({ [ACTOR]: new TypeError('Failed to fetch') })), /social\.example did not answer, or does not let this page read it/);
  await assert.rejects(discover(ACTOR, server({ [ACTOR]: json({ ...actorDoc(), id: 'https://elsewhere.example/ap/test' }) })), /did not answer with an account/);
  await assert.rejects(discover(ACTOR, server({ [ACTOR]: json({ ...actorDoc(), outbox: undefined }) })), /did not answer with an account/);
});

const FOUND = { actor: ACTOR, handle: '@test@example.org', outbox: `${ACTOR}/outbox`, followers: `${ACTOR}/followers`, authorize: AUTHORIZE, token: TOKEN, revoke: REVOKE, issuer: ORIGIN };

test('the sign-in page gets the client id, the redirect URI, all scopes and an S256 challenge; the tab keeps the rest', async () => {
  const pending = memory();
  const url = new URL(await signInUrl({ ...FOUND, authorize: `${AUTHORIZE}?keep=1` }, { clientId: CLIENT, redirectUri: REDIRECT, pending, crypto: webcrypto }));
  const kept = stored(pending, PENDING_KEY);
  assert.equal(url.origin + url.pathname, AUTHORIZE);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    keep: '1', response_type: 'code', client_id: CLIENT, redirect_uri: REDIRECT, scope: SCOPES.join(' '), state: kept.state,
    code_challenge: createHash('sha256').update(kept.verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  assert.match(kept.verifier, /^[\w-]{43}$/);
  assert.equal(kept.token, TOKEN);
  assert.equal(kept.clientId, CLIENT);
});

const pendingFor = (extra = {}) => memory({ [PENDING_KEY]: { ...FOUND, clientId: CLIENT, redirectUri: REDIRECT, verifier: 'v'.repeat(43), state: 'st', ...extra } });
const tokens = (extra = {}) => json({ access_token: 'a1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'r1', scope: SCOPES.join(' '), activitypub_actor_id: ACTOR, ...extra });

test('the code is traded for tokens, which are kept with the account', async () => {
  const pending = pendingFor();
  const storage = memory();
  const { fetch, requests } = server({ [TOKEN]: tokens() });
  const params = new URLSearchParams({ code: 'c0de', state: 'st', iss: ORIGIN });
  assert.ok(isReturn(params, pending));
  const done = await finishSignIn(params, { pending, storage, fetch, now: () => 1000 });
  assert.equal(pending.getItem(PENDING_KEY), null, 'the pending sign-in is used once');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers['content-type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].body)), {
    grant_type: 'authorization_code', code: 'c0de', redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: 'v'.repeat(43),
  });
  const session = {
    actor: ACTOR, handle: '@test@example.org', outbox: `${ACTOR}/outbox`, followers: `${ACTOR}/followers`, token: TOKEN, revoke: REVOKE,
    clientId: CLIENT, access: 'a1', refresh: 'r1', expires: 1000 + 3600 * 1000, scope: SCOPES.join(' '),
  };
  assert.deepEqual(done.session, session);
  assert.deepEqual(stored(storage, SESSION_KEY), session);
});

test('an answer for another sign-in is left alone, and refusals and errors say why', async () => {
  const storage = memory();
  const other = pendingFor();
  assert.equal(await finishSignIn(new URLSearchParams({ code: 'c', state: 'other' }), { pending: other, storage, fetch: server({}).fetch }), null);
  assert.ok(other.getItem(PENDING_KEY), 'the Mastodon sign-in may still need its own');
  assert.equal(isReturn(new URLSearchParams({ code: 'c' }), other), false);
  await assert.rejects(finishSignIn(new URLSearchParams({ error: 'access_denied', state: 'st' }), { pending: pendingFor(), storage }), /^Error: Sign-in was cancelled\.$/);
  await assert.rejects(finishSignIn(new URLSearchParams({ error: 'invalid_scope', error_description: 'Ask for scopes', state: 'st' }), { pending: pendingFor(), storage }), /Sign-in failed: Ask for scopes/);
  await assert.rejects(finishSignIn(new URLSearchParams({ code: 'c', state: 'st', iss: 'https://evil.example' }), { pending: pendingFor(), storage }), /from another server/);
  const refused = server({ [TOKEN]: json({ error: 'invalid_grant', error_description: 'The code is not valid, or expired' }, 400) });
  await assert.rejects(finishSignIn(new URLSearchParams({ code: 'c', state: 'st' }), { pending: pendingFor(), storage, fetch: refused.fetch }), /Sign-in failed: The code is not valid, or expired/);
  assert.equal(storage.getItem(SESSION_KEY), null);
});

test('the server may sign in another of its accounts than the one typed, but not one elsewhere', async () => {
  const other = `${ORIGIN}/ap/other`;
  const storage = memory();
  const { fetch } = server({ [TOKEN]: tokens({ activitypub_actor_id: other }), [other]: json({ id: other, type: 'Person', outbox: `${other}/outbox` }) });
  const { session } = await finishSignIn(new URLSearchParams({ code: 'c', state: 'st' }), { pending: pendingFor(), storage, fetch });
  assert.deepEqual([session.actor, session.outbox, session.followers, session.handle], [other, `${other}/outbox`, null, null]);
  const elsewhere = server({ [TOKEN]: tokens({ activitypub_actor_id: 'https://mastodon.example/users/someone' }) });
  await assert.rejects(finishSignIn(new URLSearchParams({ code: 'c', state: 'st' }), { pending: pendingFor(), storage, fetch: elsewhere.fetch }), /signed in an account it does not serve/);
});

const SESSION = {
  actor: ACTOR, handle: '@test@example.org', outbox: `${ACTOR}/outbox`, followers: `${ACTOR}/followers`, token: TOKEN, revoke: REVOKE,
  clientId: CLIENT, access: 'a1', refresh: 'r1', expires: 10 * 60 * 1000, scope: SCOPES.join(' '),
};
const POST_LOCATION = `${ACTOR}/posts/hello/activity`;
const created = () => new Response(null, { status: 201, headers: { location: POST_LOCATION } });
const bearer = r => r.headers?.authorization;

test('a post goes to the outbox with the access token, as an activity', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const { fetch, requests } = server({ [`${ACTOR}/outbox`]: created() });
  const account = c2sAccount({ storage, fetch, locks: null, now: () => 0 });
  assert.equal(await account.create({ text: 'Hello *there*', cw: '', visibility: 'public' }), POST_LOCATION);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(bearer(requests[0]), 'Bearer a1');
  assert.equal(requests[0].headers['content-type'], 'application/activity+json');
  assert.deepEqual(JSON.parse(requests[0].body), createActivity(SESSION, { text: 'Hello *there*', cw: '', visibility: 'public' }));
});

test('posts are public or unlisted, in Markdown with an HTML copy, and may have a content warning', () => {
  const pub = createActivity(SESSION, { text: ' A <b>&</b> B\n\nLine one\nline two ', cw: '' });
  assert.deepEqual([pub.to, pub.cc], [[PUBLIC], [SESSION.followers]]);
  assert.deepEqual(pub.object, {
    type: 'Note', attributedTo: ACTOR, to: [PUBLIC], cc: [SESSION.followers],
    content: '<p>A &lt;b&gt;&amp;&lt;/b&gt; B</p><p>Line one<br>line two</p>',
    source: { content: 'A <b>&</b> B\n\nLine one\nline two', mediaType: 'text/markdown' },
  });
  const unlisted = createActivity({ ...SESSION, followers: null }, { text: 'Hi', cw: ' Spoilers ', visibility: 'unlisted' });
  assert.deepEqual([unlisted.object.to, unlisted.object.cc, unlisted.object.summary], [[], [PUBLIC], 'Spoilers']);
  const post = `${ACTOR}/posts/hello`;
  assert.deepEqual(updateActivity(SESSION, post, { text: 'Changed', cw: '' }), {
    '@context': 'https://www.w3.org/ns/activitystreams', type: 'Update', actor: ACTOR,
    object: { id: post, type: 'Note', content: '<p>Changed</p>', source: { content: 'Changed', mediaType: 'text/markdown' }, summary: null },
  });
  assert.deepEqual(deleteActivity(SESSION, post), { '@context': 'https://www.w3.org/ns/activitystreams', type: 'Delete', actor: ACTOR, object: post });
});

test('a token about to expire is renewed first, and the new refresh token replaces the old', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const { fetch, requests } = server({ [TOKEN]: tokens({ access_token: 'a2', refresh_token: 'r2' }), [`${ACTOR}/outbox`]: created() });
  const held = [];
  const locks = { request: (name, fn) => { held.push(name); return fn(); } };
  const account = c2sAccount({ storage, fetch, locks, now: () => SESSION.expires - 30 * 1000 });
  await account.remove(`${ACTOR}/posts/hello`);
  assert.deepEqual(held, ['traversodon:c2s-refresh']);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].body)), { grant_type: 'refresh_token', refresh_token: 'r1', client_id: CLIENT });
  assert.equal(bearer(requests[1]), 'Bearer a2');
  assert.deepEqual([stored(storage, SESSION_KEY).access, stored(storage, SESSION_KEY).refresh], ['a2', 'r2']);
  assert.equal(stored(storage, SESSION_KEY).expires, SESSION.expires - 30 * 1000 + 3600 * 1000);
});

test('a token that another tab renewed meanwhile is used as it is', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const { fetch, requests } = server({ [`${ACTOR}/outbox`]: created() });
  const locks = { request: (name, fn) => {
    storage.setItem(SESSION_KEY, JSON.stringify({ ...SESSION, access: 'a9', refresh: 'r9', expires: SESSION.expires + 3600 * 1000 }));
    return fn();
  } };
  await c2sAccount({ storage, fetch, locks, now: () => SESSION.expires }).remove(`${ACTOR}/posts/hello`);
  assert.deepEqual(requests.map(r => [r.url, bearer(r)]), [[`${ACTOR}/outbox`, 'Bearer a9']]);
});

test('a refused access token is renewed once and the activity sent again', async () => {
  const storage = memory({ [SESSION_KEY]: { ...SESSION, expires: null } });
  let outboxCalls = 0;
  const { fetch, requests } = server({
    [TOKEN]: tokens({ access_token: 'a2' }),
    [`${ACTOR}/outbox`]: () => (++outboxCalls === 1 ? json({ detail: 'Posting needs a valid access token' }, 401) : created()),
  });
  assert.equal(await c2sAccount({ storage, fetch, locks: null }).create({ text: 'Hi' }), POST_LOCATION);
  assert.deepEqual(requests.map(r => bearer(r) ?? r.url), ['Bearer a1', TOKEN, 'Bearer a2']);
});

test('a refresh token the server no longer takes ends the sign-in', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const changes = [];
  const { fetch } = server({ [TOKEN]: json({ error: 'invalid_grant', error_description: 'The refresh token is not valid' }, 400) });
  const account = c2sAccount({ storage, fetch, locks: null, now: () => SESSION.expires, onChange: s => changes.push(s) });
  await assert.rejects(account.create({ text: 'Hi' }), e => e instanceof SignedOut && /has ended\. Sign in again/.test(e.message));
  assert.equal(account.current(), null);
  assert.deepEqual(changes, [null]);
  await assert.rejects(account.create({ text: 'Hi' }), e => e instanceof SignedOut && /Sign in to post first/.test(e.message));
});

test('a failed renewal that is not a refusal keeps the sign-in', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const { fetch } = server({ [TOKEN]: json({}, 503) });
  await assert.rejects(c2sAccount({ storage, fetch, locks: null, now: () => SESSION.expires }).create({ text: 'Hi' }), /Could not renew the sign-in: HTTP 503/);
  assert.ok(storage.getItem(SESSION_KEY));
});

test('the server says why it refused an activity', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const account = detail => c2sAccount({ storage, fetch: server({ [`${ACTOR}/outbox`]: detail }).fetch, locks: null, now: () => 0 });
  await assert.rejects(account(json({ type: 'about:blank', status: 400, detail: 'Posts may not contain HTML, such as <b>' }, 400)).create({ text: '<b>x</b>' }), /^Error: Posts may not contain HTML, such as <b>$/);
  await assert.rejects(account(new Response('oops', { status: 502 })).create({ text: 'x' }), /^Error: social\.example answered HTTP 502$/);
  await assert.rejects(account(new TypeError('Failed to fetch')).create({ text: 'x' }), /social\.example did not answer/);
});

test('a post to edit comes with its Markdown and content warning, if its server keeps them', async () => {
  const post = `${ACTOR}/posts/hello`;
  const account = doc => c2sAccount({ storage: memory({ [SESSION_KEY]: SESSION }), fetch: server({ [post]: doc }).fetch, locks: null });
  assert.deepEqual(await account(json({ id: post, summary: 'CW', source: { content: '*Hi*', mediaType: 'text/markdown; charset=utf-8' } })).source(post), { text: '*Hi*', cw: 'CW' });
  assert.deepEqual(await account(json({ id: post, source: { content: 'Hi', mediaType: 'text/plain' } })).source(post), { text: 'Hi', cw: '' });
  await assert.rejects(account(json({ id: post, content: '<p>Hi</p>' })).source(post), /has no Markdown source/);
  await assert.rejects(account(json({ type: 'Tombstone' }, 410)).source(post), /answered HTTP 410 for the post/);
});

test('signing out forgets the tokens and ends the grant on the server', async () => {
  const storage = memory({ [SESSION_KEY]: SESSION });
  const { fetch, requests } = server({ [REVOKE]: new Response(null, { status: 200 }) });
  await c2sAccount({ storage, fetch, locks: null }).signOut();
  assert.equal(storage.getItem(SESSION_KEY), null);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].body)), { token: 'r1', token_type_hint: 'refresh_token', client_id: CLIENT });
  const offline = memory({ [SESSION_KEY]: { ...SESSION, revoke: null } });
  await c2sAccount({ storage: offline, fetch: () => assert.fail('no revocation endpoint'), locks: null }).signOut();
  assert.equal(offline.getItem(SESSION_KEY), null);
});

test('the client document that the build writes is the client id, lists where sign-in may return, and asks for no secret', async () => {
  const { clientDocument } = await import('../vite.config.js');
  const { APP_URL, CLIENT_ID, REDIRECT_URIS } = await import('../src/config.js');
  let file = null;
  clientDocument().generateBundle.call({ emitFile: f => { file = f; } });
  assert.equal(file.fileName, 'client.json');
  const doc = JSON.parse(file.source);
  assert.equal(CLIENT_ID, new URL('client.json', APP_URL).href);
  assert.equal(doc.client_id, CLIENT_ID, 'as the client ID metadata document draft requires');
  assert.equal(doc.id, CLIENT_ID, 'as FEP-d8c2 requires');
  assert.equal(doc.type, 'Application');
  assert.deepEqual(doc.redirect_uris, REDIRECT_URIS);
  assert.deepEqual(doc.redirectURI, REDIRECT_URIS);
  assert.equal(REDIRECT_URIS[0], APP_URL);
  for (const uri of REDIRECT_URIS) assert.match(uri, /^(?:https:\/\/|http:\/\/localhost:\d+\/$)/, uri);
  assert.equal(doc.token_endpoint_auth_method, 'none');
  assert.ok(!('client_secret' in doc));
  assert.deepEqual(doc.grant_types, ['authorization_code', 'refresh_token']);
  assert.deepEqual(doc.response_types, ['code']);
  assert.equal(doc.scope, SCOPES.join(' '));
});
