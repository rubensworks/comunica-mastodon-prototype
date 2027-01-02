// Post cards and profile bits, drawn from what Comunica read. All remote HTML goes through clean().
import { esc } from '../ui.js';

const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
export const ICONS = {
  reply: svg('M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z'),
  boost: svg('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z'),
  fav: svg('M12 17.3l6.2 3.7-1.6-7 5.4-4.7-7.2-.6L12 2 9.2 8.7 2 9.3l5.4 4.7-1.6 7z'),
  back: svg('M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20v-2z'),
  exit: svg('M10 17l1.4-1.4L8.8 13H20v-2H8.8l2.6-2.6L10 7l-5 5 5 5zM4 5h6V3H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6v-2H4V5z'),
  external: svg('M14 3v2h3.6l-9.8 9.8 1.4 1.4L19 6.4V10h2V3h-7zM19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7h-2v7z'),
  lock: svg('M12 2a5 5 0 0 0-5 5v3H5v12h14V10h-2V7a5 5 0 0 0-5-5zm-3 8V7a3 3 0 0 1 6 0v3H9z'),
};

// The account signed in to post, whose posts get Edit and Delete.
let owner = null;
export const setOwner = actor => { owner = actor ?? null; };
export const OWN_ACTIONS = '<span class="own"><button type="button" class="own-action" data-own="edit">Edit</button><button type="button" class="own-action" data-own="delete">Delete</button></span>';

// Views take one value, and some take more: a hashtag view names the profile whose follows it searches.
export const EXTRA = { tag: ['in'] };
export const KINDS = ['post', 'profile', 'home', 'discover', 'tag'];
export const route = (kind, url, extra = {}) => `${location.pathname}?${new URLSearchParams({ [kind]: url, ...extra })}`;
export const navLink = (kind, url, inner, cls = '', extra = {}) => `<a href="${esc(route(kind, url, extra))}" data-nav${cls ? ` class="${cls}"` : ''}>${inner}</a>`;
// The view a link or the address bar names, if any.
export function routeOf(params) {
  const kind = KINDS.find(k => params.get(k));
  if (!kind) return null;
  const extra = Object.fromEntries((EXTRA[kind] ?? []).filter(k => params.get(k)).map(k => [k, params.get(k)]));
  return { kind, url: params.get(kind), extra };
}

const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

export function relTime(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(s > 300 * 86400 ? { year: 'numeric' } : {}) });
}
export const fullTime = iso => (Date.parse(iso) ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const count = n => (n == null ? '' : n >= 10000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
export const bigCount = n => (n == null ? '?' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1000)}K` : n.toLocaleString());

// @user@host for an actor: its verified handle, or else from what we know about it and its URL.
export function handle(actor, info) {
  if (info?.handle) return info.handle;
  try {
    const u = new URL(actor);
    // A Mastodon actor URL with only an account id names no user.
    if (!info?.username && /^\/ap\/users\/\d+\/?$/.test(u.pathname)) return u.host;
    const user = info?.username ?? decodeURIComponent(u.pathname.match(/\/(?:users\/|@)([^/]+)\/?$/)?.[1] ?? u.pathname.split('/').filter(Boolean).pop() ?? '');
    return `@${user}@${u.host}`;
  } catch {
    return '';
  }
}

export function avatar(actor, info, cls = 'avatar') {
  const h = handle(actor, info);
  const initials = esc((info?.username ?? h.replace(/^@/, '')).slice(0, 2).toUpperCase());
  const img = info?.icon ? `<img src="${esc(info.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
  return `<span class="${cls}" style="--h:${hue(h)}" aria-hidden="true">${initials}${img}</span>`;
}

const ALLOWED = new Set(['P', 'BR', 'A', 'SPAN', 'STRONG', 'EM', 'B', 'I', 'U', 'S', 'DEL', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI']);

// Keeps text and a few harmless tags; mentions open the profile in this client, other links open elsewhere.
export function clean(html) {
  if (!html) return '';
  const out = [];
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out.push(esc(child.textContent));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName;
      if (!ALLOWED.has(tag)) {
        walk(child);
      } else if (tag === 'BR') {
        out.push('<br>');
      } else if (tag === 'SPAN') {
        if (child.classList.contains('invisible')) continue;
        walk(child);
        if (child.classList.contains('ellipsis')) out.push('\u2026');
      } else if (tag === 'A') {
        const href = child.getAttribute('href') ?? '';
        const cls = child.classList;
        if (!/^https?:\/\//i.test(href)) walk(child);
        else {
          out.push(cls.contains('mention') && !cls.contains('hashtag')
            ? `<a href="${esc(route('profile', href))}" data-nav class="mention">`
            : `<a href="${esc(href)}" target="_blank" rel="noopener nofollow ugc"${cls.contains('hashtag') ? ` class="hashtag" data-tag="${esc(child.textContent.trim().replace(/^#/, ''))}"` : ''}>`);
          walk(child);
          out.push('</a>');
        }
      } else {
        const t = tag.toLowerCase();
        out.push(`<${t}>`);
        walk(child);
        out.push(`</${t}>`);
      }
    }
  };
  walk(new DOMParser().parseFromString(html, 'text/html').body);
  return out.join('');
}

// A single image or video takes the size its server states, so the card does not grow once it loads.
function media(list, sensitive) {
  if (!list?.length) return '';
  const ratio = m => (list.length === 1 && m.width > 0 && m.height > 0 ? ` style="aspect-ratio: ${m.width} / ${m.height}"` : '');
  const item = m => {
    const src = esc(m.src);
    const alt = esc(m.alt);
    if (m.type.startsWith('video/')) return `<video src="${src}" controls preload="none" playsinline aria-label="${alt}"${ratio(m)}></video>`;
    if (m.type.startsWith('audio/')) return `<audio src="${src}" controls preload="none" aria-label="${alt}"></audio>`;
    return `<a href="${src}" target="_blank" rel="noopener"${ratio(m)}><img src="${src}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer"></a>`;
  };
  const grid = `<div class="media n${Math.min(list.length, 4)}">${list.slice(0, 4).map(item).join('')}</div>`;
  return sensitive ? `<div class="hider"><button type="button" class="reveal">Sensitive media: show</button>${grid}</div>` : grid;
}

// Who boosted a post, one account or a list of them, newest first. Beyond three, a button opens the rest.
export function boostedLine(by, { more = true } = {}) {
  const list = [].concat(by ?? []);
  if (!list.length) return '';
  const name = b => navLink('profile', b.actor, esc(b.name || handle(b.actor, b)));
  const names = list.length <= 3 || !more ? list.map(name)
    : [...list.slice(0, 2).map(name), `<button type="button" class="more-boosts" data-who="shares" aria-expanded="false">${list.length - 2} more</button>`];
  const joined = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `<p class="boosted" data-by="${esc(list.map(b => b.actor).join(' '))}">${ICONS.boost}<span>${joined} boosted</span></p>`;
}

// One post. `n` is what Comunica read about it; `info` is its author's profile, when known.
// `replies` counts what is shown; `found` and `counted` compare what Comunica reached with the server's own count.
// `listed` is what the replies collection of the post counts instead, where `more` says that it goes on.
export function replyStat(replies, found, counted, server, listed) {
  if (counted == null || (!counted && !found)) {
    const title = listed ? `${server} lists ${listed.more ? 'at least ' : ''}${listed.count} direct repl${listed.count === 1 && !listed.more ? 'y' : 'ies'}` : 'Replies';
    return `<span title="${esc(title)}" data-stat="replies">${ICONS.reply}${replies ? `<b>${count(replies)}${listed?.more ? '+' : ''}</b>` : ''}</span>`;
  }
  const title = `Comunica found ${found} direct repl${found === 1 ? 'y' : 'ies'} by following links. ${server}\u2019s Mastodon API counts ${counted}.`;
  const rest = found > counted ? `found, ${esc(server)} counts ${count(counted)}` : `found of ${count(counted)}`;
  return `<span class="found" title="${esc(title)}">${ICONS.reply}<b>${count(found)}</b> ${rest}</span>`;
}

// The text of a post, behind its content warning if it has one, and its media.
export function statusBody(n) {
  const text = clean(n.content);
  return n.cw
    ? `<div class="cw"><p>${esc(n.cw)}</p><button type="button" class="reveal">Show more</button><div class="cw-body">${text}${media(n.media)}</div></div>`
    : `${text ? `<div class="content">${text}</div>` : ''}${media(n.media, n.sensitive)}`;
}

export function statusCard(n, { info, focus = false, boostedBy, missing, extra = '', replies, found = 0, counted, replyTo = false } = {}) {
  const who = handle(n.author ?? n.url, info);
  const name = info?.name || who.split('@')[1] || who;
  const body = statusBody(n);
  const link = n.link ?? n.url;
  const host = (() => { try { return new URL(link).host; } catch { return ''; } })();
  const server = (() => { try { return new URL(n.url).host; } catch { return 'The server'; } })();
  // Each count opens the accounts its collection lists, read only then.
  const whoStat = (kind, icon, title, total, at) => `<button type="button" class="stat" data-who="${kind}"${at ? ` data-at="${esc(at)}"` : ''} title="${title}" aria-expanded="false">${icon}<b>${count(total)}</b></button>`;
  const stats = `<footer class="actions">
    ${replyStat(replies ?? n.replyCount?.count, found, counted, server, replies == null ? n.replyCount : null)}
    ${whoStat('shares', ICONS.boost, 'Boosts: who boosted this', n.shares, n.sharesAt)}
    ${whoStat('likes', ICONS.fav, 'Favourites: who favourited this', n.likes, n.likesAt)}
    ${owner && n.author === owner ? OWN_ACTIONS : ''}
    <a class="origin" href="${esc(link)}" target="_blank" rel="noopener">${ICONS.external}<span>${esc(host)}</span></a>
  </footer>
  <div class="who-list" hidden></div>`;
  const time = focus
    ? `<p class="when"><time datetime="${esc(n.published)}">${esc(fullTime(n.published))}</time></p>`
    : '';
  return `<article class="status${focus ? ' focus' : ''}${missing ? ' missing' : ''}" data-url="${esc(n.url)}">
    ${boostedLine(boostedBy)}
    <div class="status-row">
      ${n.author ? navLink('profile', n.author, avatar(n.author, info), 'avatar-link') : avatar(n.url, info)}
      <div class="status-main">
        <header>
          ${n.author ? navLink('profile', n.author, esc(name), 'name') : `<span class="name">${esc(name)}</span>`}
          ${who === name ? '' : `<span class="acct">${esc(who)}</span>`}
          ${!focus && n.published ? navLink('post', n.url, `<time datetime="${esc(n.published)}" title="${esc(fullTime(n.published))}">${esc(relTime(n.published))}</time>`, 'time') : ''}
        </header>
        ${replyTo && n.parent ? `<p class="replying">${ICONS.reply}${navLink('post', n.parent, 'Replying to a post')}</p>` : ''}
        <div class="status-body">${body || (missing ? '' : '<div class="content muted">\u2026</div>')}</div>
        ${time}
        ${extra}
        ${missing ? '' : stats}
      </div>
    </div>
  </article>`;
}

// A boosted or linked post that could not be read, with the reason.
export function unreadableCard(url, status, boostedBy) {
  const host = (() => { try { return new URL(url).host; } catch { return url; } })();
  const why = status === 401 || status === 403
    ? `${esc(host)} only shows this post to servers that sign their requests.`
    : status === 404 || status === 410 ? 'This post was deleted.' : status ? `${esc(host)} answered HTTP ${esc(status)}.` : `${esc(host)} did not answer.`;
  return `<article class="status unreadable" data-url="${esc(url)}">
    ${boostedLine(boostedBy, { more: false })}
    <div class="status-row"><span class="avatar lock">${ICONS.lock}</span><div class="status-main"><p class="muted">${why}</p><a href="${esc(url)}" target="_blank" rel="noopener">Open on ${esc(host)}</a></div></div>
  </article>`;
}

export const loadingCard = label => `<article class="status loading"><div class="status-row"><span class="avatar skeleton"></span><div class="status-main"><p class="muted">${esc(label)}</p></div></div></article>`;
