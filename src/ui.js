// Shared by the X-ray page and the findings page.
export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
export const textOf = html => (html
  ? new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p[^>]*>/gi, '\n\n'), 'text/html').body.textContent.trim()
  : '');

export const CATS = [
  { k: 'walk', label: 'Found by walking reply links', c: 'var(--walk)' },
  { k: 'signed-fetch', label: 'Server requires signed requests', c: 'var(--signed)' },
  { k: 'parent-unreachable', label: 'An ancestor was unreachable', c: 'var(--parent)' },
  { k: 'not-listed', label: 'Not listed by parent\u2019s server', c: 'var(--listed)' },
  { k: 'gone', label: 'Deleted, error or unknown', c: 'var(--gone)', also: ['error', 'unknown', 'unchecked'] },
];
export const SHORT = { walk: 'Walked', 'signed-fetch': 'Signed fetch only', 'parent-unreachable': 'Ancestor unreachable', 'not-listed': 'Not listed', gone: 'Deleted', error: 'Error or timeout', unknown: 'Position unknown', unchecked: 'Not checked' };
export const catOf = reason => CATS.find(c => c.k === reason || c.also?.includes(reason)) ?? CATS.at(-1);
export const COLS = [
  { k: 'inContext', label: 'Home server\u2019s list', strat: 'context' },
  { k: 'inWalk', label: 'Reply walk', strat: 'walk' },
  { k: 'inOriginApi', label: 'Origin API', strat: 'origin-api' },
  { k: 'inHome', label: 'Your server', strat: 'home' },
];

export const REASON_TEXT = {
  'signed-fetch': 'The post\u2019s server returns 401 to unsigned requests (often called authorized fetch or secure mode). Only another server can sign.',
  'parent-unreachable': 'The post may be public, but the walk could not read a post above it, so it never saw the link down to this one.',
  'not-listed': 'Its parent was read, but the parent\u2019s server does not list this reply. Usually that server never received it.',
  gone: 'The post was deleted, the server failed or timed out, or the post\u2019s place in the thread is unknown.',
};

export const colsFor = t => COLS.filter(c => c.strat !== 'home' || t.strategies.home);

export function strategyCards(t, cols = colsFor(t)) {
  const card = c => {
    const s = t.strategies[c.strat];
    if (!s) return '';
    if (!s.available) return `<div class="strat off"><h3>${c.label}</h3><b>${s.skipped ? 'Not run' : 'Not available'}</b><small>${esc(s.reason)}</small></div>`;
    const extra = c.strat === 'walk' ? `, ${s.hosts} servers` : '';
    return `<div class="strat"><h3>${c.label}</h3><b>${s.count}</b><small>replies \u00b7 ${s.requests} request${s.requests === 1 ? '' : 's'}${extra} \u00b7 ${(s.ms / 1000).toFixed(1)} s</small></div>`;
  };
  return `<div class="strats">${cols.map(card).join('')}</div>`;
}

export function summaryText(t) {
  const replies = t.posts.filter(p => p.reason !== 'root');
  const walked = replies.filter(p => p.inWalk).length;
  const signed = replies.filter(p => p.reason === 'signed-fetch').length;
  const main = t.rootStatus === 200
    ? `The reply walk reached <b>${walked} of ${replies.length}</b> known replies.${signed ? ` ${signed} sit on servers that require signed requests.` : ''}`
    : t.activityPub === false ? 'Mastodon API only: these are the replies the root post\u2019s own server lists. Switch to Comunica mode to see which of them each server\u2019s ActivityPub documents reveal.'
    : `The root post answered HTTP ${esc(t.rootStatus)}, so neither the walk nor the home server\u2019s list could start.`;
  return `${main}${t.software ? ` Root server runs ${esc(t.software)}.` : ''}`;
}

// Replies that the signed-in user's server could fetch with its own signed requests.
export const hiddenReplies = t => (!t.recorded && t.homeSession
  ? t.posts.filter(p => ['signed-fetch', 'parent-unreachable', 'error'].includes(p.reason) && !p.inHome && !p.viaHome)
  : []);

export const viaHomeNotice = (t, hidden) => (hidden.length
  ? `<div class="notice via"><p>${hidden.length} replies could not be read anonymously. Your server can fetch them with its own signed requests. This imports them into your server, like opening them there would.</p><button type="button" id="via-home">Fetch ${hidden.length} via ${esc(new URL(t.homeSession.origin).host)}</button></div>`
  : '');

export const reasonChip = p => {
  if (p.reason === 'root') return `<span class="chip" style="--c:var(--ink);--cf:var(--bg)">Root post</span>`;
  const cat = catOf(p.reason);
  return `<span class="chip" style="--c:${cat.c}${cat.k === 'walk' ? ';--cf:var(--bg)' : ''}${cat.k === 'parent-unreachable' ? ';--cf:var(--ink)' : ''}">${esc(SHORT[p.reason] ?? p.reason)}</span>`;
};

export function renderThread(el, t, { onViaHome } = {}) {
  const cols = colsFor(t);
  const row = p => {
    const isRoot = p.reason === 'root';
    const text = t.recorded ? '' : textOf(p.viaHome ? p.homeContent : p.content ?? p.apiContent ?? p.homeContent);
    const who = t.recorded
      ? `${isRoot ? 'Root post' : 'Reply'} on ${esc(p.host)}`
      : `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.author || p.host)}</a>`;
    const cells = cols.map(c => {
      const yes = isRoot ? null : p[c.k] || (c.k === 'inHome' && p.viaHome);
      return `<span class="c ${yes ? 'yes' : 'no'}" aria-label="${c.label}: ${yes ? 'yes' : 'no'}">${isRoot ? '' : yes ? '\u2713' : '\u2013'}</span>`;
    }).join('');
    const via = p.viaHome ? '<span class="t via-tag">Fetched by your server</span>' : '';
    return `<div class="post" style="--d:${Math.min(p.depth ?? 0, 10)};--cols:${cols.length}"><span class="who">${who}${text ? `<span class="t">${esc(text.slice(0, 160))}${text.length > 160 ? '\u2026' : ''}</span>` : ''}${via}</span>${cells}${reasonChip(p)}</div>`;
  };
  const placed = t.posts.filter(p => p.placed !== false);
  const floating = t.posts.filter(p => p.placed === false);
  const hidden = hiddenReplies(t);
  el.innerHTML = `
    <h2>${esc(t.title)}</h2>
    <p>${summaryText(t)}</p>
    ${strategyCards(t, cols)}
    ${viaHomeNotice(t, hidden)}
    <div class="tree">
      <div class="post head" style="--cols:${cols.length}"><span class="who">Post</span>${cols.map(c => `<span class="c">${c.label}</span>`).join('')}<span>Reply walk result</span></div>
      ${placed.map(row).join('')}
      ${floating.length ? `<div class="group">Position in the thread unknown</div>${floating.map(row).join('')}` : ''}
    </div>`;
  if (hidden.length && onViaHome) $('via-home').onclick = () => onViaHome(hidden);
}
