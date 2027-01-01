// The live thread: post cards appear the moment Comunica's link traversal reports them.
import { esc, textOf, colsFor, strategyCards, summaryText, hiddenReplies, viaHomeNotice, reasonChip, REASON_TEXT } from './ui.js';

const sec = ms => `${(ms / 1000).toFixed(1)} s`;
const hue = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
const userOf = p => p.author?.match(/^@([^@]+)@/)?.[1] ?? p.host;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function ago(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// Depth-first thread order; replies whose parent hasn't arrived yet go last.
function threadOrder(posts, root) {
  const kids = new Map();
  for (const p of posts.values()) {
    if (p.url !== root && p.parent && posts.has(p.parent)) (kids.get(p.parent) ?? kids.set(p.parent, []).get(p.parent)).push(p);
  }
  const key = p => p.published ?? `~${String(p.walkMs ?? 0).padStart(9, '0')}`;
  for (const list of kids.values()) list.sort((a, b) => key(a).localeCompare(key(b)));
  const out = [];
  const seen = new Set();
  const visit = (p, depth) => {
    if (seen.has(p.url)) return;
    seen.add(p.url);
    out.push([p, depth]);
    for (const k of kids.get(p.url) ?? []) visit(k, depth + 1);
  };
  if (posts.has(root)) visit(posts.get(root), 0);
  for (const p of posts.values()) if (!seen.has(p.url)) visit(p, 1);
  return out;
}

export function createFeed(el, { live = true } = {}) {
  const posts = new Map();
  const nodes = new Map();
  const drawn = new WeakMap();
  let dirty = false;
  let root = null;
  let title = 'Live thread';
  let walkStart = null;
  let walkEnd = null;
  let result = null;
  let frame = 0;
  let onViaHome = null;
  let dead = false;

  el.innerHTML = `<section class="feed">
    <div class="feed-head">
      <div class="feed-title"><h2></h2><span class="live-badge" hidden>Live</span></div>
      <p class="feed-stats" aria-live="polite"></p>
      <div class="arrivals" aria-hidden="true" hidden><div class="track"></div><div class="axis"><span>0 s</span><span class="axis-end"></span></div></div>
    </div>
    <div class="feed-summary"></div>
    <ol class="toots" aria-label="Thread"></ol>
  </section>`;
  const section = el.querySelector('.feed');
  const $q = sel => section.querySelector(sel);
  const list = $q('.toots');

  const arrivals = () => [...posts.values()].filter(p => p.inWalk && p.walkMs != null).map(p => p.walkMs).sort((a, b) => a - b);
  const elapsed = () => (walkEnd ?? (walkStart == null ? 0 : performance.now() - walkStart));

  function card(p) {
    const isRoot = p.url === root;
    const text = textOf(p.viaHome ? p.homeContent : p.content ?? p.apiContent ?? p.homeContent);
    const missing = result && !isRoot && !p.inWalk;
    const cols = result ? colsFor(result) : [];
    const known = result && !isRoot
      ? `<span class="known">${cols.map(c => {
        const yes = p[c.k] || (c.k === 'inHome' && p.viaHome);
        return `<span class="${yes ? 'yes' : 'no'}" aria-label="${c.label}: ${yes ? 'yes' : 'no'}">${yes ? '\u2713' : '\u2013'} ${c.label}</span>`;
      }).join('')}</span>`
      : '';
    const footer = [
      p.inWalk && p.walkMs != null ? `<span class="arrived" title="Comunica reported this reply ${sec(p.walkMs)} after it started following links">after ${sec(p.walkMs)}</span>` : '',
      p.viaHome ? '<span class="via-tag">Fetched by your server</span>' : '',
      result ? `<span title="${esc(REASON_TEXT[p.reason] ?? '')}">${reasonChip(p)}</span>` : '',
      known,
    ].join('');
    const user = userOf(p);
    return `<article>
      <span class="avatar" style="--h:${hue(p.author || p.host)}" aria-hidden="true">${esc(user.slice(0, 2).toUpperCase())}</span>
      <div class="toot-body">
        <header><a class="name" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(user)}</a><span class="acct">${esc(p.author || p.host)}</span>${p.published ? `<time datetime="${esc(p.published)}">${ago(p.published)}</time>` : ''}</header>
        ${text ? `<p class="text">${esc(text)}</p>` : `<p class="text muted">${missing ? 'Text not available to anonymous readers.' : '\u2026'}</p>`}
        ${footer ? `<footer>${footer}</footer>` : ''}
      </div>
    </article>`;
  }

  function paintStats() {
    const times = arrivals();
    const n = times.length;
    const stats = $q('.feed-stats');
    if (result && !result.strategies.walk?.available) {
      stats.innerHTML = summaryText(result);
    } else if (!live && !result) {
      stats.textContent = 'Asking the post\u2019s server for the thread\u2026';
    } else if (walkStart == null) {
      stats.textContent = root ? 'Found the root post. Starting the reply walk\u2026' : 'Looking for the root post\u2026';
    } else if (walkEnd == null) {
      stats.innerHTML = `<span class="clock">${sec(elapsed())}</span> Comunica is following reply links: <b>${n}</b> repl${n === 1 ? 'y' : 'ies'} so far${n ? `, the first after <b>${sec(times[0])}</b>` : ''}.`;
    } else {
      const half = n ? times[Math.ceil(n / 2) - 1] : 0;
      stats.innerHTML = n
        ? `The walk found <b>${n}</b> repl${n === 1 ? 'y' : 'ies'}. The first arrived after <b>${sec(times[0])}</b>${n > 2 ? `, half of them within <b>${sec(half)}</b>` : ''}, and following every link took <b>${sec(walkEnd)}</b>. A client that waits for the whole traversal would have shown nothing for ${sec(walkEnd)}.${result ? '' : ' Now comparing with the servers\u2019 own lists\u2026'}`
        : `The walk found no replies in ${sec(walkEnd)}.${result ? '' : ' Now comparing with the servers\u2019 own lists\u2026'}`;
    }
    const track = $q('.arrivals');
    track.hidden = walkStart == null;
    if (!track.hidden) {
      const span = Math.max(elapsed(), 1000);
      $q('.track').innerHTML = `${times.map(t => `<i style="left:${(100 * t) / span}%"></i>`).join('')}${walkEnd == null ? '' : '<b style="left:100%"></b>'}`;
      $q('.axis-end').textContent = walkEnd == null ? sec(span) : `done ${sec(walkEnd)}`;
    }
    $q('.live-badge').hidden = walkStart == null || walkEnd != null;
    section.classList.toggle('live', walkStart != null && walkEnd == null);
    $q('.feed-title h2').textContent = title;
  }

  function paintPosts() {
    const order = threadOrder(posts, root);
    let i = 0;
    for (const [p, depth] of order) {
      let node = nodes.get(p.url);
      const html = card(p);
      if (!node) {
        node = document.createElement('li');
        // Only live arrivals get the entrance; replies added after the walk just appear.
        node.className = result ? 'toot' : 'toot enter';
        node.addEventListener('animationend', () => node.classList.remove('enter'), { once: true });
        nodes.set(p.url, node);
      }
      node.classList.toggle('root', p.url === root);
      node.classList.toggle('missing', !!result && p.url !== root && !p.inWalk);
      node.style.setProperty('--d', Math.min(depth, 6));
      if (drawn.get(node) !== html) {
        node.innerHTML = html;
        drawn.set(node, html);
      }
      // Move a card only when it's out of place, so cards already shown don't replay their entrance.
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
      i++;
    }
  }

  function paint() {
    frame = 0;
    paintStats();
    if (dirty) {
      dirty = false;
      paintPosts();
    }
    if (walkStart != null && walkEnd == null && !reduceMotion()) schedule();
  }
  const schedule = (changed = false) => {
    if (dead) return;
    dirty ||= changed;
    frame ||= requestAnimationFrame(paint);
  };

  return {
    root(p) {
      root = p.url;
      title = `${live ? 'Live thread' : 'Thread'} on ${p.host}`;
      posts.set(p.url, p);
      schedule(true);
    },
    walkStarted() {
      walkStart = performance.now();
      schedule();
    },
    reply(p) {
      posts.set(p.url, p);
      schedule(true);
    },
    walkEnded(ms) {
      if (walkStart != null && walkEnd == null) walkEnd = ms ?? performance.now() - walkStart;
      schedule();
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(frame);
    },
    finish(view, handlers = {}) {
      result = view;
      onViaHome = handlers.onViaHome;
      title = view.title;
      root = view.root;
      if (view.strategies.walk?.available) walkEnd = view.strategies.walk.ms;
      for (const p of view.posts) posts.set(p.url, p);
      const hidden = hiddenReplies(view);
      // Without a walk, the stats line already carries the summary.
      const summary = view.strategies.walk?.available ? `<p>${summaryText(view)}</p>` : '';
      $q('.feed-summary').innerHTML = `${summary}${strategyCards(view)}${viaHomeNotice(view, hidden)}`;
      if (hidden.length && onViaHome) $q('#via-home').onclick = () => onViaHome(hidden);
      cancelAnimationFrame(frame);
      dirty = true;
      paint();
    },
  };
}
