// The signing proxy of the reader's own Hermit Crab site (hermit-crab proxy), which only its owner may use.
// Its setting is the URL with the token that `hermit-crab proxy-token` prints, such as
// https://social.example/actor/proxy?token=…, and `--link` hands it over in the fragment as #signing-proxy=….
const KEY = 'traversodon:signing-proxy';
const HASH = /(?:^#|&)signing-proxy=([^&]*)/;

export function parseSetting(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  const token = url.searchParams.get('token');
  if (!/^https?:$/.test(url.protocol) || !token) return null;
  const base = url.origin + url.pathname.replace(/\/+$/, '');
  return { base, token, prefix: `${base}?token=${encodeURIComponent(token)}&url=`, health: `${base}/health?token=${encodeURIComponent(token)}` };
}

// Takes a setting from the fragment of a link, and keeps the token out of the address bar and the history.
export function takeFromHash(loc = globalThis.location, history = globalThis.history) {
  const match = loc?.hash.match(HASH);
  if (!match) return null;
  let value;
  try {
    value = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  const rest = loc.hash.replace(HASH, '').replace(/^#?&?/, '');
  history?.replaceState(history.state, '', loc.pathname + loc.search + (rest ? `#${rest}` : ''));
  return parseSetting(value) && value;
}

export const loadSetting = (storage = globalThis.localStorage) => {
  try {
    return storage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
};

export const saveSetting = (value, storage = globalThis.localStorage) => {
  try {
    if (value) storage?.setItem(KEY, value);
    else storage?.removeItem(KEY);
  } catch {}
};

// Whether the proxy answers and the token is valid: { ok, expires } or { ok: false, error }.
export async function checkSetting(setting, { fetch = globalThis.fetch, timeoutMs = 5000 } = {}) {
  let res;
  try {
    res = await fetch(setting.health, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { ok: false, error: `Could not reach ${new URL(setting.base).host}` };
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: body.error ?? `HTTP ${res.status}` };
  return { ok: true, expires: body.expires ? new Date(body.expires) : null };
}
