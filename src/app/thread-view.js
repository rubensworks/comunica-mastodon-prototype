// A thread, drawn as Comunica's link traversal finds its replies; the reachability check runs on request.
import { esc, colsFor, strategyCards, summaryText, hiddenReplies, viaHomeNotice, reasonChip, REASON_TEXT } from '../ui.js';
import { resolveViaHome } from '../auth.js';
import { statusCard } from './cards.js';

const sec = ms => `${(ms / 1000).toFixed(1)} s`;
const PHASE_TEXT = { context: 'Reading the home server\u2019s list', 'origin-api': 'Asking the origin server\u2019s Mastodon API', home: 'Asking your server', probe: 'Checking the replies the walk missed' };
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Mastodon-style actor URL for a post URL, for posts whose own document could not be read.
const actorGuess = url => url.match(/^(https?:\/\/[^/]+\/users\/[^/]+)\/statuses\//)?.[1];

// Depth-first thread order; replies whose parent hasn't arrived yet go last.
function threadOrder(entries, root) {
  const kids = new Map();
  for (const e of entries.values()) {
    const parent = e.p.parent;
    if (e.p.url !== root && parent && entries.has(parent)) (kids.get(parent) ?? kids.set(parent, []).get(parent)).push(e);
  }
  const key = e => e.note?.published ?? e.p.published ?? `~${String(e.p.walkMs ?? 0).padStart(9, '0')}`;
  for (const list of kids.values()) list.sort((a, b) => key(a).localeCompare(key(b)));
  const out = [];
  const seen = new Set();
  const visit = (e, depth) => {
    if (seen.has(e.p.url)) return;
    seen.add(e.p.url);
    const mine = kids.get(e.p.url) ?? [];
    out.push([e, depth, mine.length, mine.filter(k => k.p.inWalk).length]);
    for (const k of kids.get(e.p.url) ?? []) visit(k, depth + 1);
  };
  if (entries.has(root)) visit(entries.get(root), 0);
  for (const e of entries.values()) if (!seen.has(e.p.url)) visit(e, 1);
  return out;
}

export function threadView(ctx, input) {
  const el = document.createElement('div');
  el.className = 'view thread-view';
  el.innerHTML = `<section class="walk-panel">
      <p class="walk-stats" aria-live="polite">Looking for the start of the thread\u2026</p>
      <div class="arrivals" aria-hidden="true" hidden><div class="track"></div><div class="axis"><span>0 s</span><span class="axis-end"></span></div></div>
      <div class="reach-box"></div>
    </section>
    <ol class="thread" aria-label="Thread"></ol>`;
  const $q = sel => el.querySelector(sel);
  const list = $q('.thread');
  const ac = new AbortController();
  const entries = new Map();
  const nodes = new Map();
  let root = null;
  let focus = null;
  let rootStatus = null;
  let walkStart = null;
  let walkEnd = null;
  let walked = false;
  let comparing = false;
  let result = null;
  let thread = null;
  let frame = 0;
  let dirty = false;
  let scrolledToFocus = false;
  const counted = new Map();

  function countReplies(url) {
    if (counted.has(url)) return;
    counted.set(url, null);
    ctx.client.replyCount(url, { signal: ac.signal }).then(n => {
      counted.set(url, n);
      schedule(true);
    }, () => {});
  }

  ctx.setTitle('Thread');

  function upsert(p) {
    const e = entries.get(p.url) ?? entries.set(p.url, { p, note: null, info: null, asked: false }).get(p.url);
    e.p = p;
    if (!e.asked) {
      e.asked = true;
      // The walk already fetched this document, so the query is answered from the cache.
      ctx.client.note(p.url, { signal: ac.signal }).then(n => {
        if (n.author) {
          e.note = n;
          ctx.client.author(n.author).then(info => {
            e.info = info;
            schedule(true);
          });
        }
        schedule(true);
      }, () => {});
    }
    schedule(true);
  }

  const arrivals = () => [...entries.values()].filter(e => e.p.inWalk && e.p.walkMs != null).map(e => e.p.walkMs).sort((a, b) => a - b);
  const elapsed = () => walkEnd ?? (walkStart == null ? 0 : performance.now() - walkStart);

  function cardFor(e, depth, replies, found) {
    const { p, note } = e;
    const isRoot = p.url === root;
    const missing = !!result && !isRoot && !p.inWalk;
    const n = {
      url: p.url,
      author: note?.author ?? actorGuess(p.url),
      published: note?.published ?? p.published,
      content: p.viaHome ? p.homeContent : note?.content ?? p.content ?? p.apiContent ?? p.homeContent,
      cw: note?.cw, sensitive: note?.sensitive, media: note?.media, likes: note?.likes, shares: note?.shares, link: note?.link,
    };
    const info = e.info ?? (p.author?.startsWith('@') ? { username: p.author.split('@')[1] } : null);
    const chips = [
      p.inWalk && p.walkMs != null ? `<span class="arrived" title="Comunica reported this reply ${sec(p.walkMs)} after it started following links">after ${sec(p.walkMs)}</span>` : '',
      p.viaHome ? '<span class="via-tag">Fetched by your server</span>' : '',
      result && !isRoot ? `<span title="${esc(REASON_TEXT[p.reason] ?? '')}">${reasonChip(p)}</span>` : '',
      result && !isRoot ? `<span class="known">${colsFor(result).map(c => {
        const yes = p[c.k] || (c.k === 'inHome' && p.viaHome);
        return `<span class="${yes ? 'yes' : 'no'}">${yes ? '\u2713' : '\u2013'} ${c.label}</span>`;
      }).join('')}</span>` : '',
    ].join('');
    return statusCard(n, { info, focus: p.url === focus, missing, replies, found, counted: counted.get(p.url), extra: chips ? `<p class="chips">${chips}</p>` : '' });
  }

  function paintStats() {
    const times = arrivals();
    const n = times.length;
    const stats = $q('.walk-stats');
    if (rootStatus != null && rootStatus !== 200) {
      stats.innerHTML = `The post\u2019s server answered HTTP ${esc(rootStatus)} to an unsigned request, so Comunica can\u2019t read this thread anonymously.${result ? '' : ' The reachability check can still ask the servers\u2019 APIs.'}`;
    } else if (walkStart == null) {
      stats.textContent = root ? 'Found the start of the thread. Following its reply links\u2026' : 'Looking for the start of the thread\u2026';
    } else if (walkEnd == null) {
      stats.innerHTML = `<span class="clock">${sec(elapsed())}</span> Comunica is following reply links across servers: <b>${n}</b> repl${n === 1 ? 'y' : 'ies'} so far${n ? `, the first after <b>${sec(times[0])}</b>` : ''}.`;
    } else {
      const half = n ? times[Math.ceil(n / 2) - 1] : 0;
      stats.innerHTML = n
        ? `Comunica found <b>${n}</b> repl${n === 1 ? 'y' : 'ies'} by following links. The first arrived after <b>${sec(times[0])}</b>${n > 2 ? `, half of them within <b>${sec(half)}</b>` : ''}, and following every link took <b>${sec(walkEnd)}</b>. A client that waits for the whole traversal would have shown nothing for ${sec(walkEnd)}.`
        : `Comunica found no replies by following links (${sec(walkEnd)}).`;
    }
    const track = $q('.arrivals');
    track.hidden = walkStart == null;
    if (!track.hidden) {
      const span = Math.max(elapsed(), 1000);
      $q('.track').innerHTML = `${times.map(t => `<i style="left:${(100 * t) / span}%"></i>`).join('')}${walkEnd == null ? '' : '<b style="left:100%"></b>'}`;
      $q('.axis-end').textContent = walkEnd == null ? sec(span) : `done ${sec(walkEnd)}`;
    }
    el.classList.toggle('live', walkStart != null && walkEnd == null);
  }

  function paintPosts() {
    let i = 0;
    for (const [e, depth, replies, found] of threadOrder(entries, root)) {
      const url = e.p.url;
      let node = nodes.get(url);
      if (!node) {
        node = document.createElement('li');
        node.className = walked || reduceMotion() ? '' : 'enter';
        // On the item, not the card: cards are redrawn while replies stream in, which would restart it.
        node.addEventListener('animationend', e => {
          if (e.target === node && e.animationName === 'status-flash') node.classList.remove('enter');
        });
        nodes.set(url, node);
      }
      node.classList.toggle('root', url === root);
      node.style.setProperty('--d', Math.min(depth, 6));
      const html = cardFor(e, depth, replies, found);
      if (node.drawn !== html) {
        node.innerHTML = html;
        node.drawn = html;
      }
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
      i++;
    }
    if (!scrolledToFocus && focus && focus !== root && nodes.get(focus)?.isConnected && scrollY < 80) {
      scrolledToFocus = true;
      nodes.get(focus).scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
  }

  function paint() {
    frame = 0;
    paintStats();
    if (dirty) {
      dirty = false;
      paintPosts();
    }
    if (walkStart != null && walkEnd == null && !ac.signal.aborted) schedule();
  }
  function schedule(changed = false) {
    dirty ||= changed;
    if (!ac.signal.aborted) frame ||= requestAnimationFrame(paint);
  }

  function reachButton() {
    $q('.reach-box').innerHTML = `<div class="reach-cta">
      <p><b>Reachability.</b> Compare what Comunica reached with the lists the servers keep themselves, and see which replies an anonymous client misses, and why.</p>
      <button type="button" class="reach-run">Check reachability</button>
    </div>`;
    $q('.reach-run').onclick = runReach;
  }

  async function runReach() {
    const btn = $q('.reach-run');
    btn.disabled = true;
    comparing = true;
    try {
      const assembled = await thread.compare({
        home: ctx.session,
        signal: ac.signal,
        onPhase: phase => { btn.textContent = `${PHASE_TEXT[phase] ?? 'Comparing'}\u2026`; },
      });
      result = { ...assembled, homeSession: ctx.session };
      for (const p of result.posts) upsert(p);
      showSummary();
    } catch (err) {
      if (!ac.signal.aborted) $q('.reach-box').innerHTML = `<div class="notice"><p>The reachability check failed: ${esc(err.message)}</p></div>`;
    } finally {
      comparing = false;
    }
  }

  function showSummary() {
    const hidden = hiddenReplies(result);
    $q('.reach-box').innerHTML = `<div class="reach-result"><p>${summaryText(result)}</p>${strategyCards(result)}${viaHomeNotice(result, hidden)}</div>`;
    schedule(true);
    if (!hidden.length) return;
    $q('#via-home').onclick = async () => {
      const btn = $q('#via-home');
      btn.disabled = true;
      let got = 0;
      for (const p of hidden) {
        if (ac.signal.aborted) return;
        btn.textContent = `Fetching ${++got} of ${hidden.length}\u2026`;
        const st = await resolveViaHome(ctx.session, p.url).catch(() => null);
        if (st) {
          p.viaHome = true;
          p.homeContent = st.content;
          upsert(p);
        }
      }
      showSummary();
    };
  }

  ctx.client.thread(input, {
    signal: ac.signal,
    home: ctx.session,
    onRoot: (p, status, focused) => {
      root = p.url;
      focus = focused;
      rootStatus = status;
      if (status === 200 && !p.published && !p.content) {
        // Not a post: probably a profile link.
        ac.abort();
        ctx.replace('profile', input);
        return;
      }
      upsert(p);
      if (status === 200) {
        countReplies(root);
        if (focus !== root) countReplies(focus);
      }
    },
    onPost: upsert,
    onReply: upsert,
    onPhase: phase => {
      if (phase === 'walk' && rootStatus === 200) walkStart = performance.now();
      schedule();
    },
  }).then(t => {
    thread = t;
    if (walkStart != null) walkEnd = t.strategies.walk?.ms ?? performance.now() - walkStart;
    walked = true;
    ctx.setTitle(`Thread on ${new URL(t.root).host}`);
    reachButton();
    schedule(true);
  }, err => {
    if (ac.signal.aborted) return;
    walked = true;
    $q('.walk-stats').innerHTML = `Could not read this thread: ${esc(err.message)}`;
  });

  return {
    el,
    done: () => walked && !comparing,
    dispose: () => {
      ac.abort();
      cancelAnimationFrame(frame);
    },
  };
}
