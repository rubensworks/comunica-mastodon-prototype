// Posting through ActivityPub's client-to-server protocol, as the Basic Profile for Social API Servers describes it:
// sign-in with OAuth (authorization code with PKCE, the client document as client id), access tokens that are renewed
// with rotating refresh tokens, and Create, Update and Delete activities sent to the actor's outbox.
const AS = 'https://www.w3.org/ns/activitystreams';
export const PUBLIC = `${AS}#Public`;
export const SCOPES = ['identity', 'createcontent', 'updatecontent', 'deletecontent']
  .map(s => `https://swicg.github.io/activitypub-api/scopes#${s}`);
export const SESSION_KEY = 'traversodon:c2s';
export const PENDING_KEY = 'traversodon:c2s-pending';
const AP_ACCEPT = 'application/activity+json, application/ld+json;q=0.9';
const AP_TYPE = 'application/activity+json';
const FORM = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
// Tabs that share the session renew its token one at a time, as a refresh token works once.
const LOCK = 'traversodon:c2s-refresh';
// An access token is renewed when it has less than this left.
const EARLY_MS = 60 * 1000;
const ENDED = 'Your sign-in to post has ended. Sign in again on the start page.';

export class SignedOut extends Error {}

const isHttp = v => typeof v === 'string' && /^https?:\/\//.test(v);
const hostOf = url => new URL(url).host;
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const load = (s, k) => { try { return JSON.parse(s.getItem(k)); } catch { return null; } };
const save = (s, k, v) => { try { v === null ? s.removeItem(k) : s.setItem(k, JSON.stringify(v)); } catch {} };
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function request(fetch, url, init) {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error(`${hostOf(url)} did not answer, or does not let this page read it`);
  }
}

async function getJson(fetch, url, accept) {
  const res = await request(fetch, url, { headers: { accept } });
  return res.ok ? res.json().catch(() => null) : null;
}

const endpointsOf = actor => (actor.endpoints && typeof actor.endpoints === 'object' ? actor.endpoints : {});

// RFC 8414 puts the metadata of an issuer with a path under the well-known path, followed by that path. The issuer is
// not known yet, so the shortest paths of the endpoint go first; the metadata must name the issuer it was asked for.
async function metadata(fetch, near) {
  const { origin, pathname } = new URL(near);
  const parts = pathname.split('/').filter(Boolean);
  for (let i = 0; i === 0 || i < Math.min(parts.length, 3); i++) {
    const path = parts.slice(0, i).map(p => `/${p}`).join('');
    const doc = await getJson(fetch, `${origin}/.well-known/oauth-authorization-server${path}`, 'application/json').catch(() => null);
    if (doc?.issuer === origin + path) return doc;
  }
  return null;
}

// The actor of an @user@server handle or actor link, with the outbox and the OAuth endpoints to post through it.
export async function discover(input, { fetch = globalThis.fetch } = {}) {
  const raw = input.trim();
  const acct = raw.match(/^@?([^@\s/]+)@([^@\s/]+)$/);
  let url = isHttp(raw) ? raw : null;
  const handle = acct ? `@${acct[1]}@${acct[2]}` : null;
  if (acct) {
    const [, user, host] = acct;
    const jrd = await getJson(fetch, `https://${host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${user}@${host}`)}`, 'application/jrd+json');
    url = jrd?.links?.find(l => l.rel === 'self' && isHttp(l.href) && /activity\+json|ld\+json/.test(l.type ?? ''))?.href;
    if (!url) throw new Error(`${host} does not know ${handle}`);
  }
  if (!url) throw new Error('That is not an @user@server handle or a link to an account');
  const actor = await getJson(fetch, url, AP_ACCEPT);
  if (!isHttp(actor?.id) || !isHttp(actor.outbox) || new URL(actor.id).origin !== new URL(url).origin) {
    throw new Error(`${hostOf(url)} did not answer with an account for ${handle ?? url}`);
  }
  const endpoints = endpointsOf(actor);
  const meta = await metadata(fetch, isHttp(endpoints.oauthAuthorizationEndpoint) ? endpoints.oauthAuthorizationEndpoint : actor.id);
  const authorize = endpoints.oauthAuthorizationEndpoint ?? meta?.authorization_endpoint;
  const token = endpoints.oauthTokenEndpoint ?? meta?.token_endpoint;
  if (!isHttp(authorize) || !isHttp(token)) {
    throw new Error(`${hostOf(actor.id)} does not offer ActivityPub\u2019s client-to-server API, so Traversodon can\u2019t post there. Mastodon servers don\u2019t offer it.`);
  }
  return {
    actor: actor.id, handle, outbox: actor.outbox, followers: isHttp(actor.followers) ? actor.followers : null,
    authorize, token, revoke: isHttp(meta?.revocation_endpoint) ? meta.revocation_endpoint : null, issuer: meta?.issuer ?? null,
  };
}

// The address of the server's sign-in page. What the return needs is kept in `pending`, the session storage of the tab.
export async function signInUrl(found, { clientId, redirectUri, back = '', pending, crypto = globalThis.crypto }) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  save(pending, PENDING_KEY, { ...found, clientId, redirectUri, verifier, state, back });
  const url = new URL(found.authorize);
  const params = {
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: SCOPES.join(' '), state,
    code_challenge: challenge, code_challenge_method: 'S256',
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.href;
}

// Whether the parameters of this page are the server's answer to a sign-in that this tab started.
export const isReturn = (params, pending) => params.has('state') && load(pending, PENDING_KEY)?.state === params.get('state');

// Trades the code that the server sent back for tokens, and keeps them in `storage`.
export async function finishSignIn(params, { pending, storage, fetch = globalThis.fetch, now = Date.now }) {
  if (!isReturn(params, pending)) return null;
  const p = load(pending, PENDING_KEY);
  save(pending, PENDING_KEY, null);
  if (params.has('error')) {
    throw new Error(params.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : `Sign-in failed: ${params.get('error_description') ?? params.get('error')}`);
  }
  // RFC 9207: an answer that names another issuer came from another server.
  if (p.issuer && params.has('iss') && params.get('iss') !== p.issuer) throw new Error('Sign-in failed: the answer came from another server than the one asked.');
  const res = await request(fetch, p.token, {
    method: 'POST', headers: FORM,
    body: new URLSearchParams({ grant_type: 'authorization_code', code: params.get('code') ?? '', redirect_uri: p.redirectUri, client_id: p.clientId, code_verifier: p.verifier }),
  });
  const t = await res.json().catch(() => ({}));
  if (!res.ok || typeof t.access_token !== 'string') throw new Error(`Sign-in failed: ${t.error_description ?? t.error ?? `HTTP ${res.status}`}`);
  let { actor, handle, outbox, followers } = p;
  // The server's sign-in page may offer more accounts than the one typed.
  if (isHttp(t.activitypub_actor_id) && t.activitypub_actor_id !== actor) {
    const other = new URL(t.activitypub_actor_id).origin === new URL(actor).origin ? await getJson(fetch, t.activitypub_actor_id, AP_ACCEPT) : null;
    if (other?.id !== t.activitypub_actor_id || !isHttp(other.outbox)) throw new Error(`Sign-in failed: ${hostOf(actor)} signed in an account it does not serve.`);
    ({ id: actor, outbox } = other);
    followers = isHttp(other.followers) ? other.followers : null;
    handle = null;
  }
  const session = {
    actor, handle, outbox, followers, token: p.token, revoke: p.revoke, clientId: p.clientId,
    access: t.access_token, refresh: typeof t.refresh_token === 'string' ? t.refresh_token : null,
    expires: t.expires_in > 0 ? now() + t.expires_in * 1000 : null, scope: typeof t.scope === 'string' ? t.scope : SCOPES.join(' '),
  };
  save(storage, SESSION_KEY, session);
  return { session, back: p.back };
}

const paragraphs = text => text.split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');

// The text of a post as Markdown, which servers that know it render; `content` is for those that only take HTML.
// An empty content warning removes the one the post had.
export const noteFields = ({ text, cw = '' }) => ({
  content: paragraphs(text.trim()),
  source: { content: text.trim(), mediaType: 'text/markdown' },
  summary: cw.trim() || null,
});

// Public posts are to everyone, with a copy to the followers; unlisted ones the other way round.
export function createActivity(session, { text, cw, visibility = 'public' }) {
  const followers = session.followers ? [session.followers] : [];
  const [to, cc] = visibility === 'unlisted' ? [followers, [PUBLIC]] : [[PUBLIC], followers];
  const { summary, ...fields } = noteFields({ text, cw });
  const object = { type: 'Note', attributedTo: session.actor, to, cc, ...fields, ...summary ? { summary } : {} };
  return { '@context': AS, type: 'Create', actor: session.actor, to, cc, object };
}

export const updateActivity = (session, id, fields) => ({ '@context': AS, type: 'Update', actor: session.actor, object: { id, type: 'Note', ...noteFields(fields) } });
export const deleteActivity = (session, id) => ({ '@context': AS, type: 'Delete', actor: session.actor, object: id });

async function problem(res, url) {
  const body = await res.json().catch(() => null);
  return body?.detail ?? body?.error_description ?? body?.error ?? `${hostOf(url)} answered HTTP ${res.status}`;
}

// The signed-in account, kept in `storage`, and what it can do.
export function c2sAccount({ storage, fetch = globalThis.fetch, locks = globalThis.navigator?.locks, now = Date.now, onChange = () => {} }) {
  const current = () => load(storage, SESSION_KEY);
  const end = () => {
    save(storage, SESSION_KEY, null);
    onChange(null);
  };

  // A new access token for `stale`, unless another tab got one since.
  function renew(stale) {
    const run = async () => {
      const s = current();
      if (s?.actor !== stale.actor) throw new SignedOut(ENDED);
      if (s.access !== stale.access) return s;
      if (!s.refresh) {
        end();
        throw new SignedOut(ENDED);
      }
      const res = await request(fetch, s.token, {
        method: 'POST', headers: FORM,
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: s.refresh, client_id: s.clientId }),
      });
      const t = await res.json().catch(() => ({}));
      if (t.error === 'invalid_grant' || res.status === 401) {
        end();
        throw new SignedOut(ENDED);
      }
      if (!res.ok || typeof t.access_token !== 'string') throw new Error(`Could not renew the sign-in: ${t.error_description ?? t.error ?? `HTTP ${res.status}`}`);
      const next = {
        ...s, access: t.access_token, refresh: typeof t.refresh_token === 'string' ? t.refresh_token : s.refresh,
        expires: t.expires_in > 0 ? now() + t.expires_in * 1000 : null,
      };
      save(storage, SESSION_KEY, next);
      return next;
    };
    return locks ? locks.request(LOCK, run) : run();
  }

  async function send(activity) {
    let s = current();
    if (!s) throw new SignedOut('Sign in to post first, on the start page.');
    if (s.expires && s.expires - now() < EARLY_MS) s = await renew(s);
    const post = session => request(fetch, session.outbox, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.access}`, 'content-type': AP_TYPE, accept: AP_ACCEPT },
      body: JSON.stringify(activity),
    });
    let res = await post(s);
    if (res.status === 401) {
      s = await renew(s);
      res = await post(s);
    }
    if (!res.ok) throw new Error(await problem(res, s.outbox));
    return res.headers.get('location');
  }

  return {
    current,
    send,
    // Resolves to the address of the new post's activity, when the server says it.
    create: fields => send(createActivity(current() ?? {}, fields)),
    update: (id, fields) => send(updateActivity(current() ?? {}, id, fields)),
    remove: id => send(deleteActivity(current() ?? {}, id)),
    // The Markdown of a post and its content warning, read afresh from its server.
    async source(id) {
      const res = await request(fetch, id, { headers: { accept: AP_ACCEPT }, cache: 'no-cache' });
      const note = res.ok ? await res.json().catch(() => null) : null;
      if (!note) throw new Error(`${hostOf(id)} answered HTTP ${res.status} for the post`);
      const type = typeof note.source?.mediaType === 'string' ? note.source.mediaType.split(';')[0].trim().toLowerCase() : '';
      if (typeof note.source?.content !== 'string' || !['text/markdown', 'text/plain'].includes(type)) {
        throw new Error('The post has no Markdown source, so it can\u2019t be edited here');
      }
      return { text: note.source.content, cw: typeof note.summary === 'string' ? note.summary : '' };
    },
    async signOut() {
      const s = current();
      end();
      if (!s?.revoke) return;
      const token = s.refresh ?? s.access;
      await request(fetch, s.revoke, {
        method: 'POST', headers: FORM,
        body: new URLSearchParams({ token, token_type_hint: s.refresh ? 'refresh_token' : 'access_token', client_id: s.clientId }),
      }).catch(() => {});
    },
  };
}
