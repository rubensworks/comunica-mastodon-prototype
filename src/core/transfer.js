// What this browser keeps that another can take over by a link, such as Safari and the home screen app, which keep
// separate storage on iOS: the accounts followed here, the profile whose home timeline to read, and the thread list
// setting. Sign-ins and caches stay behind.
export const TRANSFER_PARAM = 'transfer';
const MAX_FOLLOWS = 5000;

const encode = text => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const decode = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));

export function transferLink(base, { follows = [], me = '', threadList = null } = {}) {
  const data = { v: 1, follows: follows.map(e => ({ ...(e.actor && { actor: e.actor }), ...(e.handle && { handle: e.handle }) })) };
  if (me) data.me = me;
  if (threadList === 'on' || threadList === 'off') data.threadList = threadList;
  const url = new URL(base);
  url.search = '';
  url.hash = `${TRANSFER_PARAM}=${encode(JSON.stringify(data))}`;
  return url.href;
}

// What a transfer link holds, or null for text that holds none. Throws on a link that is damaged, such as one cut short.
export function readTransfer(text) {
  const m = String(text ?? '').match(new RegExp(`[#&]${TRANSFER_PARAM}=([A-Za-z0-9_-]+)`));
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(decode(m[1]));
  } catch {
    throw new Error('This link is damaged. Copy it again, whole.');
  }
  if (data?.v !== 1 || !Array.isArray(data.follows)) throw new Error('This link holds nothing this version can read.');
  const str = (v, max = 2000) => (typeof v === 'string' && v.length <= max ? v : undefined);
  return {
    follows: data.follows.slice(0, MAX_FOLLOWS).map(e => ({ actor: str(e?.actor), handle: str(e?.handle, 300) })).filter(e => e.actor || e.handle),
    me: str(data.me, 500) ?? '',
    threadList: data.threadList === 'on' || data.threadList === 'off' ? data.threadList : null,
  };
}
