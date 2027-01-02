// A thread, drawn as its replies arrive: from the root server's thread list when it has one, else by link traversal.
// The reachability check runs on request.
import { esc, colsFor, strategyCards, summaryText, hiddenReplies, viaHomeNotice, reasonChip, REASON_TEXT } from '../ui.js';
import { resolveViaHome } from '../auth.js';
import { statusCard } from './cards.js';
import { whenNear } from './near.js';

const sec = ms => `${(ms / 1000).toFixed(1)} s`;
const PHASE_TEXT = { walk: 'Following reply links', context: 'Reading the home server\u2019s list', 'origin-api': 'Asking the origin server\u2019s Mastodon API', home: 'Asking your server', probe: 'Checking the replies the walk missed' };
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// A post is drawn once its own document is parsed, with its media and content warning, so that it does not grow later.
// A slow parse holds it back this long at most, and the first paint of the replies this long.
const PARSE_WAIT = 2000;
const FIRST_PAINT_PARSE_WAIT = 500;
// Replies are drawn together once the thread has loaded, or this long after the first of them arrived. Until then the
// post, the posts above it and placeholders show.
const FIRST_PAINT_WAIT = 2000;
const PLACEHOLDERS = 3;
export const LIST_KEY = 'xray:thread-list';
const useList = () => localStorage.getItem(LIST_KEY) !== 'off';
const refusal = status => (status === 401 || status === 403 ? `refuses unsigned requests (HTTP ${status})`
  : status === 404 || status === 410 ? `says it is gone (HTTP ${status})` : `could not be read${status ? ` (HTTP ${status})` : ''}`);

// Mastodon-style actor URL for a post URL, for posts whose own document could not be read.
const actorGuess = url => url.match(/^(https?:\/\/[^/]+\/(?:ap\/)?users\/[^/]+)\/statuses\//)?.[1];

// Depth-first thread order; replies whose parent hasn't arrived yet go last.
function threadOrder(entries, root, found) {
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
    out.push([e, depth, mine.length, mine.filter(k => found(k.p)).length]);
    for (const k of kids.get(e.p.url) ?? []) visit(k, depth + 1);
  };
  if (entries.has(root)) visit(entries.get(root), 0);
  for (const e of entries.values()) if (!seen.has(e.p.url)) visit(e, 1);
  return out;
}

// Shown from the start, so that the panel keeps its height when the thread has loaded.
const REACH_CTA = `<div class="reach-cta">
      <p><b>Reachability.</b> Compare what Comunica reached with the lists the servers keep themselves, and see which replies an anonymous client misses, and why.</p>
      <button type="button" class="reach-run" disabled>Check reachability</button>
    </div>`;

export function threadView(ctx, input) {
  const el = document.createElement('div');
  el.className = 'view thread-view';
  el.innerHTML = `<section class="walk-panel">
      <p class="walk-stats" aria-live="polite">Looking for the start of the thread\u2026</p>
      <div class="arrivals" aria-hidden="true"><div class="track"></div><div class="axis"><span>0 s</span><span class="axis-end"></span></div></div>
    </section>
    <div class="walk-more">
      <label class="list-setting"><input type="checkbox" class="use-list"> Start from the server\u2019s own thread list when it has one <span>Off: Comunica always follows the reply links itself.</span></label>
      <div class="reach-box">${REACH_CTA}</div>
    </div>
    <div class="new-posts" hidden><button type="button"></button></div>
    <ol class="thread" aria-label="Thread"></ol>
    <div class="thread-wait" aria-hidden="true" hidden>${'<div class="placeholder"><div class="status-row"><span class="avatar skeleton"></span><div class="status-main"><i></i><i></i><i></i></div></div></div>'.repeat(PLACEHOLDERS)}</div>`;
  const $q = sel => el.querySelector(sel);
  const list = $q('.thread');
  const toggle = $q('.use-list');
  toggle.checked = useList();
  toggle.onchange = () => {
    localStorage.setItem(LIST_KEY, toggle.checked ? 'on' : 'off');
    ctx.reload();
  };
  const ac = new AbortController();
  const entries = new Map();
  const nodes = new Map();
  let root = null;
  let focus = null;
  let rootStatus = null;
  let walkStart = null;
  // 'list': read from the root server's thread list; 'walk': link traversal.
  let mode = null;
  let hasList = false;
  let hasReplies = true;
  let walkEnd = null;
  let walked = false;
  let comparing = false;
  let result = null;
  let thread = null;
  let frame = 0;
  let dirty = false;
  let firstReply = false;
  let scrolledToFocus = false;
  let ready = false;
  let parsing = 0;
  let painted = false;
  let paintDue = false;
  let dueAt = null;
  let releasing = false;
  // The view keeps the opened post where it is on screen until the reader scrolls.
  let following = true;
  for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown']) addEventListener(type, () => { following = false; }, { passive: true, signal: ac.signal });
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
    let e = entries.get(p.url);
    if (!e) {
      // The post, the posts above it and the root come before the replies, and are drawn without waiting for them.
      e = entries.set(p.url, { p, note: null, info: null, asked: false, parsed: false, early: walkStart == null, born: performance.now() }).get(p.url);
      if (!e.early && !firstReply) {
        firstReply = true;
        setTimeout(() => {
          paintDue = true;
          schedule(true);
        }, FIRST_PAINT_WAIT);
      }
    }
    e.p = p;
    if (!e.asked) {
      e.asked = true;
      const drawn = () => {
        e.parsed = true;
        schedule(true);
      };
      // A post whose server refused it, drawn from what its server's API said, is not read again.
      if (p.readable === false && p.apiContent != null) {
        e.settled = e.parsed = true;
        askAuthor(e);
      } else {
        setTimeout(drawn, PARSE_WAIT);
        // The walk already fetched this document, so the query is answered from the cache.
        ctx.client.note(p.url, { signal: ac.signal }).then(n => {
          if (n.author) e.note = n;
        }, () => {}).then(() => {
          e.settled = true;
          askAuthor(e);
          drawn();
        });
      }
    }
    schedule(true);
  }

  // The author of a card near the screen. A post its server refuses is drawn with the author its URL names.
  function askAuthor(e) {
    if (e.authorAsked || !e.near || !e.settled || ac.signal.aborted) return;
    e.authorAsked = true;
    const who = e.note?.author ?? actorGuess(e.p.url);
    if (!who) return;
    ctx.client.author(who).then(info => {
      e.info = info;
      schedule(true);
    });
  }

  // What the chosen path made readable, and when.
  const found = p => (mode === 'list' ? p.readable === true : p.inWalk);
  const arrivalOf = p => (mode === 'list' ? p.listMs : p.walkMs);
  const arrivals = () => [...entries.values()].filter(e => found(e.p) && arrivalOf(e.p) != null).map(e => arrivalOf(e.p)).sort((a, b) => a - b);
  const rootHost = () => (root ? new URL(root).host : 'the server');
  const elapsed = () => walkEnd ?? (walkStart == null ? 0 : performance.now() - walkStart);

  function cardFor(e, depth, replies, reached) {
    const { p, note } = e;
    const isRoot = p.url === root;
    const missing = !isRoot && (result ? !p.inWalk && !p.readable : mode === 'list' && p.readable === false);
    const n = {
      url: p.url,
      author: note?.author ?? actorGuess(p.url),
      published: note?.published ?? p.published,
      content: p.viaHome ? p.homeContent : note?.content ?? p.content ?? p.apiContent ?? p.homeContent,
      cw: note?.cw, sensitive: note?.sensitive, media: note?.media, likes: note?.likes, shares: note?.shares, link: note?.link,
      likesAt: note?.likesAt, sharesAt: note?.sharesAt,
    };
    const info = e.info ?? (p.author?.startsWith('@') ? { username: p.author.split('@')[1] } : null);
    const at = found(p) ? arrivalOf(p) : null;
    const chips = [
      at != null ? `<span class="arrived" title="${mode === 'list' ? `Comunica read this reply from its own server ${sec(at)} after it started reading the thread list` : `Comunica reported this reply ${sec(at)} after it started following links`}">after ${sec(at)}</span>` : '',
      mode === 'list' && p.readable === false && !p.viaHome ? `<span class="list-note">Listed by ${esc(rootHost())}, but its own server ${refusal(p.listStatus)}</span>` : '',
      p.viaHome ? '<span class="via-tag">Fetched by your server</span>' : '',
      result && !isRoot ? `<span title="${esc(REASON_TEXT[p.reason] ?? '')}">${reasonChip(p)}</span>` : '',
      result && !isRoot ? `<span class="known">${colsFor(result).map(c => {
        const yes = p[c.k] || (c.k === 'inHome' && p.viaHome);
        return `<span class="${yes ? 'yes' : 'no'}">${yes ? '\u2713' : '\u2013'} ${c.label}</span>`;
      }).join('')}</span>` : '',
    ].join('');
    return statusCard(n, { info, focus: p.url === focus, missing, replies, found: reached, counted: counted.get(p.url), extra: chips ? `<p class="chips">${chips}</p>` : '' });
  }

  function paintStats() {
    const times = arrivals();
    const n = times.length;
    const stats = $q('.walk-stats');
    // Requests to slow servers that the thread no longer waited for.
    const open = walkEnd == null ? 0 : ctx.client.fetcher.busy(mode === 'list' ? 'listed' : 'walk').active.length;
    if (open) setTimeout(schedule, 1000);
    if (rootStatus != null && rootStatus !== 200) {
      stats.innerHTML = `The post\u2019s server answered HTTP ${esc(rootStatus)} to an unsigned request, so Comunica can\u2019t read this thread anonymously.${result ? '' : ' The reachability check can still ask the servers\u2019 APIs.'}`;
    } else if (walkStart == null) {
      stats.textContent = root ? 'Found the start of the thread\u2026' : 'Looking for the start of the thread\u2026';
    } else if (mode === 'list') {
      const refused = [...entries.values()].filter(e => e.p.readable === false).length;
      const read = [...entries.values()].filter(e => e.p.url !== root && e.p.inContext && e.p.readable === true).length;
      const unlisted = focus && focus !== root && !entries.get(focus)?.p.inContext;
      const listed = thread?.strategies.context;
      const first = n ? `, the first after <b>${sec(times[0])}</b>` : '';
      stats.innerHTML = walkEnd == null
        ? `<span class="clock">${sec(elapsed())}</span> Comunica read ${esc(rootHost())}\u2019s own thread list and is now reading each reply from its own server: <b>${n}</b> so far${first}.`
        : `${esc(rootHost())}\u2019s thread list named <b>${listed?.count ?? read + refused}</b> repl${listed?.count === 1 ? 'y' : 'ies'} (${listed?.requests ?? '?'} request${listed?.requests === 1 ? '' : 's'}). Comunica read <b>${read}</b> of them from their own servers${first}${n > 1 ? `, all within <b>${sec(times[n - 1])}</b>` : ''}.${refused ? ` ${refused === 1 ? '1 is on a server that refuses unsigned requests or no longer has it' : `${refused} are on servers that refuse unsigned requests or no longer have them`}.` : ''} Replies that never reached ${esc(rootHost())} are not in its list${unlisted ? ', like the post you opened' : ''}; switch the setting off to follow the reply links instead.`;
    } else if (walkEnd == null) {
      stats.innerHTML = `<span class="clock">${sec(elapsed())}</span> ${useList() && !hasList ? `${esc(rootHost())} keeps no thread list, so ` : ''}Comunica is following reply links across servers: <b>${n}</b> repl${n === 1 ? 'y' : 'ies'} so far${n ? `, the first after <b>${sec(times[0])}</b>` : ''}.`;
    } else if (!n && !hasList && !hasReplies) {
      stats.innerHTML = `${esc(rootHost())} publishes neither a thread list nor a replies collection for this post, so there are no links to its replies for a client to follow. Only servers that receive the replies by federation know them.`;
    } else {
      const half = n ? times[Math.ceil(n / 2) - 1] : 0;
      stats.innerHTML = (useList() && !hasList ? `${esc(rootHost())} keeps no thread list, so Comunica followed the reply links. ` : '') + (n
        ? `Comunica found <b>${n}</b> repl${n === 1 ? 'y' : 'ies'} by following links. The first arrived after <b>${sec(times[0])}</b>${n > 2 ? `, half of them within <b>${sec(half)}</b>` : ''}, and ${thread?.strategies.walk?.early ? `after <b>${sec(walkEnd)}</b> only slow servers were left, so the thread stopped waiting for them.` : `following every link took <b>${sec(walkEnd)}</b>. A client that waits for the whole traversal would have shown nothing for ${sec(walkEnd)}.`}`
        : `Comunica found no replies by following links (${sec(walkEnd)}).`);
    }
    const track = $q('.arrivals');
    track.hidden = rootStatus != null && rootStatus !== 200;
    if (walkStart != null) {
      const span = Math.max(elapsed(), times.at(-1) ?? 0, 1000);
      $q('.track').innerHTML = `${times.map(t => `<i style="left:${(100 * t) / span}%"></i>`).join('')}${walkEnd == null ? '' : '<b style="left:100%"></b>'}`;
      // On the axis, which keeps its height, unlike the text above.
      $q('.axis-end').textContent = walkEnd == null ? sec(span) : `done ${sec(walkEnd)}${open ? `, ${open} still on the way from slow servers` : ''}`;
    }
    const live = walkStart != null && walkEnd == null;
    el.classList.toggle('live', live);
    el.style.setProperty('--stuck', live ? `${$q('.walk-panel').offsetHeight}px` : '0px');
  }

  // Once painted, a reply that would land between cards on screen waits behind the new replies button, so that nothing
  // on screen moves. Above the screen, the steady anchor makes room; below it, replies go in place.
  function paintPosts() {
    // The first paint holds nothing back, and draws every reply found until it was due, once parsed.
    const frozen = painted && !releasing;
    if (dueAt == null && (paintDue || walked || (rootStatus != null && rootStatus !== 200))) {
      dueAt = performance.now();
      setTimeout(() => schedule(true), FIRST_PAINT_PARSE_WAIT);
    }
    const parseWaited = performance.now() - dueAt >= FIRST_PAINT_PARSE_WAIT;
    painted ||= dueAt != null && ![...entries.values()].some(x => !x.parsed && x.born <= dueAt && (x.early || !parseWaited));
    // The opened post is drawn once parsed, and the posts above it with it or after it, where the steady anchor makes
    // room for them. The placeholders go below it, so that nothing that shows is pushed down.
    const early = [...entries.values()].filter(x => x.early);
    const earlyReady = painted || entries.get(focus)?.parsed || (walkStart != null && early.every(x => x.parsed));
    const shown = frozen ? [...list.children].filter(li => {
      const r = li.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight;
    }) : [];
    releasing = false;
    let inside = false;
    let i = 0;
    let skip = Infinity;
    let skipWhy = null;
    let held = 0;
    parsing = 0;
    for (const [e, depth, replies, reached] of threadOrder(entries, root, found)) {
      const url = e.p.url;
      if (depth <= skip) skip = Infinity;
      // Replies to a post that waits, wait with it. What is on screen stays.
      if (!nodes.has(url)) {
        const why = depth > skip ? skipWhy : !e.parsed ? 'parsing' : !painted && (!e.early || !earlyReady) ? 'first paint' : inside && !e.checked ? 'held' : null;
        if (why) {
          // The opened post does not wait for the posts above it.
          if (depth <= skip && (painted || !e.early || url === focus)) [skip, skipWhy] = [depth, why];
          if (why === 'parsing') parsing++;
          if (why === 'held') held++;
          continue;
        }
      }
      let node = nodes.get(url);
      // A drawn reply that would move among the cards on screen, because its parent or its date arrived, stays put.
      if (node && inside && !e.checked && list.children[i] !== node) {
        held++;
        continue;
      }
      if (!node) {
        node = document.createElement('li');
        node.className = walked || reduceMotion() ? '' : 'enter';
        // On the item, not the card: cards are redrawn while replies stream in, which would restart it.
        node.addEventListener('animationend', e => {
          if (e.target === node && e.animationName === 'status-flash') node.classList.remove('enter');
        });
        nodes.set(url, node);
        whenNear(node, ac.signal).then(() => {
          e.near = true;
          askAuthor(e);
        }, () => {});
      }
      node.classList.toggle('root', url === root);
      node.style.setProperty('--d', Math.min(depth, 6));
      const html = cardFor(e, depth, replies, reached);
      if (node.drawn !== html) {
        node.innerHTML = html;
        node.drawn = html;
      }
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
      i++;
      if (node === shown[0]) inside = true;
      if (node === shown.at(-1)) inside = false;
    }
    $q('.thread-wait').hidden = painted || !early.some(x => nodes.has(x.p.url));
    const pill = $q('.new-posts');
    pill.hidden = !held;
    pill.firstElementChild.textContent = `Show ${held} new repl${held === 1 ? 'y' : 'ies'}`;
    if (!scrolledToFocus && focus && focus !== root && nodes.get(focus)?.isConnected && scrollY < 80) {
      scrolledToFocus = true;
      nodes.get(focus).scrollIntoView({ block: 'center' });
    }
  }

  // The card the reader looks at: the opened post while the view follows it, else the first card on screen once the
  // page is scrolled. At the top of the page there is none, and the page stays at the top.
  function anchor() {
    if (following && focus && focus !== root) return nodes.get(focus)?.isConnected ? nodes.get(focus) : null;
    if (scrollY <= 0) return null;
    return [...list.children].find(li => li.getBoundingClientRect().bottom > 0) ?? null;
  }
  // Changes above the anchor, such as replies landing there or the status growing, scroll the page by as much. Near
  // the end of the page, where the placeholders just went, too little may be left below to scroll by: a space at the
  // end of the view makes up for it, and shrinks again as far as what is below the screen allows.
  let spacer = 0;
  function steady(change) {
    const a = anchor();
    const before = a?.getBoundingClientRect().top;
    change();
    const by = a?.isConnected ? a.getBoundingClientRect().top - before : 0;
    const room = document.documentElement.scrollHeight - innerHeight - scrollY - by;
    const next = Math.max(0, spacer - room);
    if (next !== spacer) {
      spacer = next;
      el.style.paddingBottom = spacer ? `${spacer}px` : '';
    }
    if (by) scrollBy(0, by);
  }

  function paint() {
    frame = 0;
    steady(() => {
      paintStats();
      if (dirty) {
        dirty = false;
        paintPosts();
      }
    });
    // The thread has loaded once every post in it is drawn.
    if (thread && !parsing && !ready) {
      ready = true;
      const btn = $q('.reach-run');
      btn.disabled = false;
      btn.onclick = runReach;
    }
    if (walkStart != null && walkEnd == null && !ac.signal.aborted) schedule();
  }
  function schedule(changed = false) {
    dirty ||= changed;
    if (!ac.signal.aborted) frame ||= requestAnimationFrame(paint);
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
      // What the check found goes in place once parsed, as the reader asked for it.
      for (const p of result.posts) {
        upsert(p);
        entries.get(p.url).checked = true;
      }
      releasing = true;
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

  $q('.new-posts button').onclick = () => {
    releasing = true;
    schedule(true);
  };

  ctx.client.thread(input, {
    signal: ac.signal,
    home: ctx.session,
    useContext: useList(),
    onRoot: (p, status, focused) => {
      root = p.url;
      focus = focused;
      rootStatus = status;
      hasList = !!p.context;
      hasReplies = p.hasReplies;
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
      if ((phase === 'walk' || phase === 'list') && rootStatus === 200) {
        mode = phase;
        walkStart = performance.now();
      }
      schedule();
    },
  }).then(t => {
    thread = t;
    if (walkStart != null) walkEnd = mode === 'list' ? (t.strategies.context?.ms ?? 0) + (t.strategies.listed?.ms ?? 0) : t.strategies.walk?.ms ?? performance.now() - walkStart;
    walked = true;
    ctx.setTitle(`Thread on ${new URL(t.root).host}`);
    schedule(true);
  }, err => {
    if (ac.signal.aborted) return;
    walked = true;
    steady(() => {
      $q('.walk-stats').innerHTML = `Could not read this thread: ${esc(err.message)}`;
      $q('.reach-box').replaceChildren();
      $q('.arrivals').hidden = true;
    });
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
