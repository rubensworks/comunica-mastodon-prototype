// Mastodon sign-in from a static page: dynamic app registration + OAuth authorization code with PKCE.
const SCOPES = 'read:search read:statuses';
const SESSION_KEY = 'xray:session';
const PENDING_KEY = 'xray:pending';

const redirectUri = () => location.origin + location.pathname;
const appKey = origin => `xray:app:${origin}:${redirectUri()}`;
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const store = (s, k, v) => { try { v === null ? s.removeItem(k) : s.setItem(k, JSON.stringify(v)); } catch {} };
const load = (s, k) => { try { return JSON.parse(s.getItem(k)); } catch { return null; } };

export function instanceOrigin(input) {
  const raw = input.trim().replace(/^@?[^@\s]+@(?=[^@\s]+$)/, '');
  const url = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`);
  return url.origin;
}

export const session = () => load(localStorage, SESSION_KEY);

export async function signIn(instance, pendingUrl = '') {
  const origin = instanceOrigin(instance);
  let app = load(localStorage, appKey(origin));
  if (!app) {
    const res = await fetch(`${origin}/api/v1/apps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Comunica thread X-ray', redirect_uris: redirectUri(), scopes: SCOPES, website: redirectUri() }),
    });
    if (!res.ok) throw new Error(`${origin} refused the app registration (HTTP ${res.status})`);
    const { client_id, client_secret } = await res.json();
    app = { client_id, client_secret };
    store(localStorage, appKey(origin), app);
  }
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  store(sessionStorage, PENDING_KEY, { origin, verifier, state, pendingUrl });
  location.assign(`${origin}/oauth/authorize?${new URLSearchParams({
    response_type: 'code', client_id: app.client_id, redirect_uri: redirectUri(), scope: SCOPES,
    code_challenge: challenge, code_challenge_method: 'S256', state,
  })}`);
}

// Call on page load: finishes a sign-in when the server redirected back with a code.
export async function completeSignIn() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return null;
  const pending = load(sessionStorage, PENDING_KEY);
  store(sessionStorage, PENDING_KEY, null);
  history.replaceState(null, '', redirectUri() + location.hash);
  if (params.has('error')) throw new Error(`Sign-in was cancelled (${params.get('error')})`);
  if (!pending || pending.state !== params.get('state')) throw new Error('Sign-in state did not match. Please try again.');
  const app = load(localStorage, appKey(pending.origin));
  const res = await fetch(`${pending.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: params.get('code'), client_id: app.client_id, client_secret: app.client_secret,
      redirect_uri: redirectUri(), code_verifier: pending.verifier, scope: SCOPES,
    }),
  });
  if (!res.ok) throw new Error(`Token exchange failed (HTTP ${res.status})`);
  const { access_token } = await res.json();
  const s = { origin: pending.origin, token: access_token };
  store(localStorage, SESSION_KEY, s);
  return { session: s, pendingUrl: pending.pendingUrl };
}

export async function signOut() {
  const s = session();
  store(localStorage, SESSION_KEY, null);
  const app = s && load(localStorage, appKey(s.origin));
  if (!app) return;
  await fetch(`${s.origin}/oauth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret, token: s.token }),
  }).catch(() => {});
}

const api = (s, path) => fetch(`${s.origin}${path}`, { headers: { authorization: `Bearer ${s.token}`, accept: 'application/json' } });

// Asks the home server to fetch a post (with its own signed request) and returns Mastodon's copy.
export async function resolveViaHome(s, url) {
  const res = await api(s, `/api/v2/search?type=statuses&resolve=true&limit=1&q=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).statuses?.[0] ?? null;
}
