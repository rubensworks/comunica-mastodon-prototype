// A home timeline without a server: the posts of the accounts a profile follows, each read from its own server.
import { esc } from '../ui.js';
import { createTimeline } from '../core/timeline.js';
import { serverGate } from '../core/server-gate.js';
import { accountMemory, keptInfo } from '../core/account-memory.js';
import { createPoller } from '../core/refresh.js';
import { handle, navLink } from './cards.js';
import { outboxItem } from './outbox-item.js';

const PAGE = 10;
// The first paint waits at most this long after the first followed account has posts.
const FIRST_PAINT_WAIT = 3000;
const PLACEHOLDERS = 4;
// How long the first paint waits for the boosted posts it would show.
const BOOST_WAIT = 1500;
const MAX_PAGES = 50;
const MAX_EMPTY_PAGES = 3;
// How many more pages a check reads when every post on an account's first page is new.
const GAP_PAGES = 3;
const REFUSED = new Set([401, 403]);
// Answers that say something lasting about an account, so a later visit need not ask again.
const KEPT = new Set([401, 403, 404, 410]);
// A first page whose link holds a position would go stale, so only its outbox is remembered.
const CURSOR = /[?&](?:max_id|min_id|since_id|until|cursor|before|after)=/;
const hostOf = url => new URL(url).host;
const why = status => (status === 401 || status === 403 ? 'only answers signed requests'
  : status === 404 || status === 410 ? 'is gone' : status ? `answered HTTP ${status}` : 'did not answer');

export function homeView(ctx, input) {
  const el = document.createElement('div');
  el.className = 'view home-view';
  el.innerHTML = `<section class="home-head pad">
      <p class="home-status">Reading the profile\u2026</p>
      <details class="home-failed none"><summary></summary><ul></ul></details>
      <p class="home-note muted">Read in your browser from the public outbox of each account, newest first, without a server of your own. Posts for followers only are not included. While this tab is open, each account is checked for new posts every 2 to 60 minutes, more often the more it posts.</p>
    </section>
    <div class="new-posts" hidden><button type="button"></button></div>
    <ol class="timeline" aria-label="Posts">${'<li class="placeholder" aria-hidden="true"><div class="status-row"><span class="avatar skeleton"></span><div class="status-main"><i></i><i></i><i></i></div></div></li>'.repeat(PLACEHOLDERS)}</ol>
    <div class="more-box"><button type="button" class="ghost more" hidden>Show older posts</button></div>`;
  const $q = sel => el.querySelector(sel);
  const ac = new AbortController();
  const { signal } = ac;
  const timeline = createTimeline();
  const next = new Map();
  const pagesRead = new Map();
  const emptyPages = new Map();
  const infos = new Map();
  const cards = new Map();
  const keys = new WeakMap();
  let shownCount = 0;
  const failed = [];
  let me = null;
  const followed = [];
  let expected = 0;
  let read = 0;
  let target = PAGE;
  let filling = null;
  let loading = true;
  let allRead = false;
  let firstFollowed = 0;
  let painted = false;
  let painting = null;
  const loads = new WeakMap();
  const firsts = new Map();
  let storage = null;
  try {
    storage = globalThis.localStorage;
  } catch {}
  const memory = accountMemory(storage);

  ctx.setTitle('Home');

  function status(html) {
    $q('.home-status').innerHTML = html;
  }
  const meLink = () => navLink('profile', me.actor, esc(me.name || handle(me.actor, me)));

  function progress() {
    const servers = new Set([...infos.keys()].map(a => new URL(a).host)).size;
    const ok = followed.length - failed.filter(f => f.actor !== me.actor).length;
    status(read < expected
      ? `Reading the accounts that ${meLink()} follows: ${read} of ${expected}\u2026`
      : `Posts of ${meLink()} and ${ok} of the ${followed.length} accounts they follow, from ${servers} server${servers === 1 ? '' : 's'}.`);
    const box = $q('.home-failed');
    box.classList.toggle('none', !failed.length);
    box.querySelector('summary').textContent = `${failed.length} could not be read`;
    box.querySelector('ul').innerHTML = failed.map(f => `<li>${navLink('profile', f.actor, esc(handle(f.actor, infos.get(f.actor))))} ${esc(f.why)}</li>`).join('');
  }

  function fail(actor, reason, keep = false) {
    failed.push({ actor, why: reason });
    timeline.add(actor, [], false);
    if (keep) memory.set(actor, { why: reason, info: keptInfo(infos.get(actor)) });
  }

  const keyOf = item => `${item.source} ${item.id ?? item.object}`;

  // A card above the screen that changes height, such as a boosted post that loads, would move the screen: scroll by as much.
  const heights = new WeakMap();
  const resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
    let by = 0;
    for (const e of entries) {
      if (!e.target.isConnected) {
        heights.delete(e.target);
        continue;
      }
      const h = e.borderBoxSize[0].blockSize;
      const was = heights.get(e.target);
      heights.set(e.target, h);
      if (was !== undefined && e.target.getBoundingClientRect().top < 0) by += h - was;
    }
    if (by) scrollBy(0, by);
  });
  resizes?.observe($q('.home-head'));

  // Cards keep their element, so moving them does not refetch. The first held cards load at once, so the screen that
  // the new posts button opens is whole; the rest load as they near the viewport, like any card.
  function card(key, item, eager = false) {
    let li = cards.get(key);
    if (!li) {
      li = document.createElement('li');
      cards.set(key, li);
      keys.set(li, key);
      loads.set(li, outboxItem(ctx, li, item, item.note, infos.get(item.source), signal, { eager }));
      resizes?.observe(li);
    }
    return li;
  }

  // The newest final posts in timeline order, without moving anything on or above the screen: a late post that would
  // land there waits behind the new posts button, and a post there stays although a late outbox now precedes it.
  // Below the screen, posts come and go as the timeline fills. The button starts over from the top.
  function render({ release = false } = {}) {
    const list = $q('.timeline');
    if (!painted) {
      if (!painting && paintable()) {
        // Boosted posts on the first screen are read before it is painted, so they do not grow on it.
        const first = timeline.visible().slice(0, PAGE).map(item => loads.get(card(keyOf(item), item, true)));
        painting = Promise.race([Promise.allSettled(first), new Promise(r => setTimeout(r, BOOST_WAIT))]).then(() => {
          painted = true;
          list.replaceChildren();
          if (!signal.aborted) render();
        });
      }
      return;
    }
    const fixed = new Set(release ? [] : [...list.children].filter(li => li.getBoundingClientRect().top < innerHeight));
    const kept = new Set([...fixed].map(li => keys.get(li)));
    const visible = timeline.visible(item => kept.has(keyOf(item)));
    const listed = new Set(visible.map(keyOf));
    let keptLeft = visible.filter(item => kept.has(keyOf(item))).length;
    let held = 0;
    let at = list.firstElementChild;
    // Cards whose post left the timeline, such as one boosted again since, go unless they are on or above the screen.
    const skip = () => {
      while (at && !listed.has(keys.get(at))) {
        const gone = at;
        at = at.nextElementSibling;
        if (!fixed.has(gone)) gone.remove();
      }
    };
    shownCount = 0;
    for (const item of visible) {
      if (shownCount >= target && !keptLeft) break;
      const key = keyOf(item);
      skip();
      const had = cards.get(key);
      if (had?.parentNode === list) {
        if (had === at) at = at.nextElementSibling;
        else list.insertBefore(had, at);
        if (kept.has(key)) keptLeft--;
        shownCount++;
      } else if (fixed.has(at)) {
        card(key, item, held < PAGE);
        held++;
      } else {
        list.insertBefore(card(key, item), at);
        shownCount++;
      }
    }
    while (at) {
      const gone = at;
      at = at.nextElementSibling;
      if (!fixed.has(gone)) gone.remove();
    }
    const pill = $q('.new-posts');
    pill.hidden = !held;
    pill.firstElementChild.textContent = `Show ${held} new post${held === 1 ? '' : 's'}`;
    $q('.more').hidden = held > 0 || (visible.length <= shownCount && timeline.limiting() === null);
    recheckEnd();
  }

  // The profile's own posts are read first and are usually older than those of the accounts it follows, so the first
  // paint waits for half of those accounts, or a few seconds after the first of them has posts, or for all of them.
  const paintable = () => allRead || (firstFollowed > 0 && (read * 2 >= expected || performance.now() - firstFollowed >= FIRST_PAINT_WAIT));

  $q('.new-posts button').onclick = () => {
    render({ release: true });
    scrollTo(0, 0);
  };

  // Whether the page could be read. A remembered first page that fails is not a failure of the account yet.
  async function readPage(actor, url, priority, { remembered = false } = {}) {
    const seen = pagesRead.get(actor) ?? pagesRead.set(actor, new Set()).get(actor);
    seen.add(url);
    const pg = await ctx.client.page(url, { signal, priority });
    if (pg.status !== 200 && seen.size === 1) {
      if (remembered) pagesRead.delete(actor);
      else fail(actor, why(pg.status), KEPT.has(pg.status));
      return false;
    }
    const items = itemsOf(pg);
    if (seen.size === 1) firsts.set(actor, { url, times: items.map(i => i.published) });
    const empty = items.length ? 0 : (emptyPages.get(actor) ?? 0) + 1;
    emptyPages.set(actor, empty);
    const more = pg.next && !seen.has(pg.next) && seen.size < MAX_PAGES && empty < MAX_EMPTY_PAGES ? pg.next : null;
    next.set(actor, more);
    timeline.add(actor, items, !!more);
    if (!firstFollowed && actor !== me.actor && items.length) {
      firstFollowed = performance.now();
      setTimeout(() => signal.aborted || render(), FIRST_PAINT_WAIT);
    }
    return true;
  }

  function itemsOf(pg) {
    return pg.items.map(i => {
      const note = i.create ? pg.notes.get(i.object) : undefined;
      return { ...i, published: i.published ?? note?.published, note };
    });
  }

  // Reads an account's first page again, and puts its new posts behind the new posts button. A first page whose link
  // holds a position is found again from the outbox. Resolves to the dates on that page, which set the next check.
  async function checkAccount(actor) {
    const first = firsts.get(actor);
    const { outbox } = infos.get(actor);
    if (CURSOR.test(first.url) && await ctx.client.reread(outbox, { signal })) {
      first.url = (await ctx.client.outbox(outbox, { signal, priority: 'low' })).first ?? first.url;
    }
    if (!(await ctx.client.reread(first.url, { signal }))) return first.times;
    let pg = await ctx.client.page(first.url, { signal, priority: 'low' });
    let items = itemsOf(pg);
    first.times = items.map(i => i.published);
    let added = timeline.refresh(actor, items);
    const any = added > 0;
    try {
      // More new posts than a page holds: read on to a known one, so that none is skipped.
      for (let more = 0; items.length && added === items.length && pg.next && more < GAP_PAGES; more++) {
        pg = await ctx.client.page(pg.next, { signal, priority: 'low' });
        items = itemsOf(pg);
        added = timeline.refresh(actor, items);
      }
    } finally {
      if (any && !signal.aborted) render();
    }
    return first.times;
  }

  // Checks run only while the tab is visible.
  const poller = createPoller({ check: checkAccount });
  const onVisibility = () => (document.visibilityState === 'hidden' ? poller.pause() : poller.resume());
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();

  // A server that refuses unsigned requests for one actor refuses them for all; for outboxes, only after two refusals,
  // since a server may refuse one account's outbox and serve another's.
  const actorGate = serverGate(1);
  const outboxGate = serverGate(2);

  async function actorInfo(actor) {
    if (actor === me.actor) return { info: me };
    const read = () => ctx.client.author(actor, { tag: 'followed' }).then(info => ({ info, status: info && info.source !== 'api' ? 200 : ctx.client.statusOf(actor) }));
    const got = await actorGate(hostOf(actor), read);
    if (got.info || !REFUSED.has(got.status)) return got;
    // Servers such as mastodon.social refuse unsigned requests for actors, but still serve their outboxes.
    const info = await ctx.client.refusedAuthor(actor, { signal });
    return info || !got.skipped ? { info, status: got.status } : read();
  }

  // Accounts are read at low priority, so that the pages that fill the visible timeline come first.
  // An account remembered from an earlier visit goes straight to its first page, or to its outbox.
  async function readAccount(actor) {
    try {
      const known = memory.get(actor);
      if (known?.why) {
        if (known.info) infos.set(actor, known.info);
        return fail(actor, known.why);
      }
      if (known?.first) {
        infos.set(actor, actor === me.actor ? me : known.info);
        if (await readPage(actor, known.first, 'low', { remembered: true })) return;
        memory.forget(actor);
        infos.delete(actor);
      }
      const { info, status } = known?.info && !known.first && actor !== me.actor ? { info: known.info } : await actorInfo(actor);
      if (!info) return fail(actor, why(status), KEPT.has(status));
      infos.set(actor, info);
      if (!info.outbox) return fail(actor, 'lists no posts', true);
      const ob = await outboxGate(hostOf(info.outbox), () => ctx.client.outbox(info.outbox, { signal, priority: 'low' }));
      if (ob.status !== 200) return fail(actor, why(ob.status), KEPT.has(ob.status));
      if (await readPage(actor, ob.first, 'low')) memory.set(actor, { info: keptInfo(info), first: CURSOR.test(ob.first) ? null : ob.first });
    } catch {
      if (!signal.aborted) fail(actor, why(ctx.client.statusOf(actor)));
    } finally {
      if (actor !== me.actor) read++;
      if (!signal.aborted) {
        progress();
        render();
        fill();
      }
    }
  }

  // Filling asks for final posts, not shown ones: held posts may be newer than months of an outbox still unread.
  const wanting = () => !signal.aborted && timeline.visible().length < target && timeline.limiting() !== null;

  // Reads further pages of the outbox that holds back the timeline, until enough posts show.
  async function fillPages() {
    const more = $q('.more');
    more.disabled = true;
    more.textContent = 'Loading\u2026';
    while (wanting()) {
      const source = timeline.limiting();
      await readPage(source, next.get(source)).catch(() => timeline.add(source, [], false));
      render();
    }
    more.disabled = false;
    more.textContent = 'Show older posts';
  }
  function fill() {
    filling ??= fillPages().finally(() => {
      filling = null;
      if (wanting()) fill();
    });
    return filling;
  }

  $q('.more').onclick = () => {
    target += PAGE;
    render();
    fill();
  };

  // Scrolling near the end of a full list shows more posts. After each render the end is observed afresh, since only
  // a new observation reports where it is once the layout has changed.
  const end = $q('.more-box');
  const endObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([e]) => {
    if (e.isIntersecting) grow();
  }, { rootMargin: '100% 0px' });
  signal.addEventListener('abort', () => {
    endObserver?.disconnect();
    resizes?.disconnect();
    poller.stop();
    document.removeEventListener('visibilitychange', onVisibility);
  }, { once: true });
  function recheckEnd() {
    endObserver?.unobserve(end);
    endObserver?.observe(end);
  }
  function grow() {
    if (signal.aborted || shownCount < target) return;
    if (timeline.visible().length <= target && timeline.limiting() === null) return;
    target += PAGE;
    render();
    fill();
  }

  (async () => {
    const p = await ctx.client.profile(input, { signal, counts: false });
    me = { actor: p.actor, name: p.name, username: p.username, icon: p.icon, handle: p.handle, outbox: p.outbox };
    ctx.setTitle(`Home of ${p.name || handle(p.actor, p)}`);
    infos.set(me.actor, me);
    const reads = [readAccount(me.actor)];
    const list = p.following ? await ctx.client.members(p.following, {
      signal,
      onPage: (batch, total) => {
        for (const actor of batch.filter(a => a !== me.actor)) {
          followed.push(actor);
          reads.push(readAccount(actor));
        }
        expected = Math.max(total ?? 0, followed.length);
        progress();
      },
    }) : { status: null, members: [], total: null };
    expected = followed.length;
    if (!followed.length) {
      await Promise.all(reads);
      status(`${meLink()} ${!p.following ? 'does not list whom they follow'
        : list.status !== 200 ? `has a following list that its server ${why(list.status)} for`
          : list.total ? `hides the ${list.total} accounts they follow` : 'follows nobody yet'}, so only their own posts show.`);
    } else {
      progress();
      await Promise.all(reads);
    }
    allRead = true;
    render();
    memory.flush();
    for (const [actor, first] of firsts) poller.track(actor, first.times);
    await filling;
    loading = false;
  })().catch(err => {
    loading = false;
    if (signal.aborted) return;
    $q('.timeline').replaceChildren();
    status(`Could not read this profile: ${esc(err.message)}`);
  });

  return {
    el,
    done: () => !loading,
    dispose: () => {
      memory.flush();
      ac.abort();
    },
  };
}
