// A home timeline without a server, each post read from its own server: the posts of a profile and the accounts it
// follows, or of the accounts followed in this browser.
import { esc } from '../ui.js';
import { createTimeline } from '../core/timeline.js';
import { serverGate } from '../core/server-gate.js';
import { keptInfo } from '../core/account-memory.js';
import { createPoller } from '../core/refresh.js';
import { exportFollows, parseFollows } from '../core/follow-list.js';
import { handle, navLink } from './cards.js';
import { outboxItem, setBoosted } from './outbox-item.js';
import { postComposer } from './composer.js';

// The input that opens the timeline of the accounts followed in this browser.
export const LOCAL = 'local';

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
const accounts = n => `${n} account${n === 1 ? '' : 's'}`;
const why = status => (status === 401 || status === 403 ? 'only answers signed requests'
  : status === 404 || status === 410 ? 'is gone' : status ? `answered HTTP ${status}` : 'did not answer');
const SIGNED_ONLY = why(401);

const PLACEHOLDER = '<li class="placeholder" aria-hidden="true"><div class="status-row"><span class="avatar skeleton"></span><div class="status-main"><i></i><i></i><i></i></div></div></li>';
const FOLLOWS_PANEL = `<details class="follows pad">
    <summary></summary>
    <form class="follow-add">
      <div class="row">
        <input name="who" required aria-label="Account to add" placeholder="@user@server or a profile link" autocomplete="off" autocapitalize="off" spellcheck="false">
        <button type="submit" class="ghost" value="one">Add</button>
        <button type="submit" class="ghost" value="all">Add with whom they follow</button>
      </div>
    </form>
    <div class="row follow-files">
      <button type="button" class="ghost import">Import a file</button>
      <button type="button" class="ghost export">Export</button>
      <input type="file" class="file" accept=".json,.csv,.txt,application/json,application/activity+json,text/csv,text/plain" hidden>
    </div>
    <p class="follow-note" aria-live="polite"></p>
    <p class="muted follow-about">Kept in this browser only, and the accounts are not told. Export makes an ActivityStreams collection, like a following list. Import takes such a file, or the following_accounts.csv that Mastodon exports.</p>
    <ul class="follow-list"></ul>
  </details>`;

export function homeView(ctx, input) {
  const local = input === LOCAL;
  const el = document.createElement('div');
  el.className = `view home-view${local ? ' local' : ''}`;
  el.innerHTML = `<section class="home-head pad">
      <p class="home-status">${local ? 'Reading the accounts you follow here\u2026' : 'Reading the profile\u2026'}</p>
      <details class="home-failed none"><summary></summary><ul></ul></details>
      ${local ? '' : '<p class="home-copy"><button type="button" class="ghost copy" disabled></button> <span class="copy-note" aria-live="polite"></span></p>'}
      <p class="home-note muted">Read in your browser from the public outbox of each account, newest first, without a server of your own. Posts for followers only are not included. While this tab is open, each account is checked for new posts every 2 to 60 minutes, more often the more it posts. ${navLink('discover', input, 'Discover hashtags and accounts through them')}.</p>
    </section>
    ${local ? FOLLOWS_PANEL : ''}
    <div class="new-posts" hidden><button type="button"></button></div>
    <ol class="timeline" aria-label="Posts">${PLACEHOLDER.repeat(PLACEHOLDERS)}</ol>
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
  const isMe = actor => actor === me?.actor;
  const followed = [];
  let expected = 0;
  // Accounts read to the end of their first page, or that failed; removed accounts leave.
  const finished = new Set();
  // On the local list: handles whose actor is being looked up, and those WebFinger did not find.
  let resolving = 0;
  const lost = new Map();
  const gone = new Set();
  const total = () => (local ? followed.length + lost.size + resolving : expected);
  // Whether the profile's following list has been read to its end.
  let listed = false;
  const readCount = () => finished.size + lost.size;
  let target = PAGE;
  let filling = null;
  let loading = true;
  let allRead = false;
  let firstFollowed = 0;
  let painted = false;
  let painting = null;
  // Whether accounts that are read from now on join the checks for new posts at once.
  let tracking = false;
  const loads = new WeakMap();
  const firsts = new Map();
  const memory = ctx.client.memory;
  // Caches may still hold the posts of the signed-in account from before a change made here.
  const freshen = async (actor, url) => {
    if (isMe(actor) && ctx.poster?.current()?.actor === actor) await ctx.client.reread(url, { signal, priority: 'high' }).catch(() => {});
  };

  ctx.setTitle(local ? 'Your timeline' : 'Home');

  function status(html) {
    $q('.home-status').innerHTML = html;
  }
  const meLink = () => navLink('profile', me.actor, esc(me.name || handle(me.actor, me)));

  function progress() {
    const servers = new Set(followed.concat(me ? [me.actor] : []).filter(a => infos.has(a)).map(hostOf)).size;
    const bad = new Set(failed.map(f => f.actor));
    const ok = followed.filter(a => !bad.has(a)).length;
    const from = `from ${servers} server${servers === 1 ? '' : 's'}`;
    const read = readCount();
    const all = total();
    if (local) {
      status(!all ? EMPTY : read < all
        ? `Reading the accounts you follow here: ${read} of ${all}\u2026`
        : `Posts of ${ok} of the ${all} account${all === 1 ? '' : 's'} you follow in this browser, ${from}.`);
    } else {
      status(!listed && !all ? `Reading whom ${meLink()} follows\u2026` : !listed || read < all
        ? `Reading the accounts that ${meLink()} follows: ${read} of ${all}\u2026`
        : `Posts of ${meLink()} and ${ok} of the ${followed.length} accounts they follow, ${from}.`);
    }
    listSoon();
    const shown = failed.concat([...lost.values()]);
    const box = $q('.home-failed');
    box.classList.toggle('none', !shown.length);
    box.querySelector('summary').textContent = `${shown.length} could not be read`;
    box.querySelector('ul').innerHTML = shown.map(f => `<li>${navLink('profile', f.actor, esc(f.label ?? handle(f.actor, infos.get(f.actor))))} ${esc(f.why)}</li>`).join('');
  }
  const EMPTY = 'You follow nobody in this browser yet. Use <b>Add to your timeline</b> on a profile, or add accounts below.';

  function fail(actor, reason, keep = false) {
    if (gone.has(actor)) return;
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
      loads.set(li, outboxItem(ctx, li, item, item.note, infos.get(item.source), signal, { eager, boosters: () => boostersOf(item) }));
      resizes?.observe(li);
    }
    return li;
  }

  // A post that several followed accounts boosted shows once, with all of them.
  const boostersOf = item => timeline.boosters(item.object).map(source => infos.get(source)).filter(Boolean);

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
    const listed = new Map(visible.map(item => [keyOf(item), item]));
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
    for (const li of list.children) {
      const item = listed.get(keys.get(li));
      if (item) setBoosted(li, boostersOf(item));
    }
    const pill = $q('.new-posts');
    pill.hidden = !held;
    pill.firstElementChild.textContent = `Show ${held} new post${held === 1 ? '' : 's'}`;
    $q('.more').hidden = held > 0 || (visible.length <= shownCount && timeline.limiting() === null);
    recheckEnd();
  }

  // The profile's own posts are read first and are usually older than those of the accounts it follows, so the first
  // paint waits for half of those accounts, or a few seconds after the first of them has posts, or for all of them.
  const paintable = () => allRead || (firstFollowed > 0 && (readCount() * 2 >= total() || performance.now() - firstFollowed >= FIRST_PAINT_WAIT));

  $q('.new-posts button').onclick = () => {
    render({ release: true });
    scrollTo(0, 0);
  };

  // Whether the page could be read. A remembered first page that fails is not a failure of the account yet.
  async function readPage(actor, url, priority, { remembered = false } = {}) {
    const seen = pagesRead.get(actor) ?? pagesRead.set(actor, new Set()).get(actor);
    seen.add(url);
    const pg = await ctx.client.page(url, { signal, priority });
    if (gone.has(actor)) return false;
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
    if (!firstFollowed && !isMe(actor) && items.length) {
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
    if (gone.has(actor)) return first.times;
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
    if (isMe(actor)) return { info: me };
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
      // A refusal of unsigned requests, remembered from a visit without a signing proxy, does not hold with one.
      if (known?.why && !(ctx.client.signs && known.why === SIGNED_ONLY)) {
        if (known.info) infos.set(actor, known.info);
        return fail(actor, known.why);
      }
      if (known?.first) {
        infos.set(actor, isMe(actor) ? me : known.info);
        await freshen(actor, known.first);
        if (await readPage(actor, known.first, 'low', { remembered: true })) return;
        memory.forget(actor);
        infos.delete(actor);
      }
      const { info, status } = known?.info && !known.first && !isMe(actor) ? { info: known.info } : await actorInfo(actor);
      if (!info) return fail(actor, why(status), KEPT.has(status));
      infos.set(actor, info);
      if (!info.outbox) return fail(actor, 'lists no posts', true);
      const ob = await outboxGate(hostOf(info.outbox), () => ctx.client.outbox(info.outbox, { signal, priority: 'low' }));
      if (ob.status !== 200) return fail(actor, why(ob.status), KEPT.has(ob.status));
      await freshen(actor, ob.first);
      if (await readPage(actor, ob.first, 'low')) memory.set(actor, { info: keptInfo(info), first: CURSOR.test(ob.first) ? null : ob.first });
    } catch {
      if (!signal.aborted) fail(actor, why(ctx.client.statusOf(actor)));
    } finally {
      if (!isMe(actor) && !gone.has(actor)) finished.add(actor);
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

  // A followed account is final once its first page is read; later ones start at once and join the checks for new posts.
  async function follow(actor) {
    gone.delete(actor);
    followed.push(actor);
    await readAccount(actor);
    if (tracking && firsts.has(actor) && !gone.has(actor)) poller.track(actor, firsts.get(actor).times);
  }

  function unfollow(actor) {
    const at = followed.indexOf(actor);
    if (at < 0) return;
    followed.splice(at, 1);
    gone.add(actor);
    finished.delete(actor);
    timeline.remove(actor);
    poller.untrack(actor);
    for (const m of [next, pagesRead, emptyPages, firsts]) m.delete(actor);
    const f = failed.findIndex(x => x.actor === actor);
    if (f >= 0) failed.splice(f, 1);
  }

  async function readProfile() {
    const p = await ctx.client.profile(input, { signal, counts: false });
    me = { actor: p.actor, name: p.name, username: p.username, icon: p.icon, handle: p.handle, outbox: p.outbox };
    ctx.setTitle(`Home of ${p.name || handle(p.actor, p)}`);
    infos.set(me.actor, me);
    // The signed-in account's own posts show at the top at once, before a check for new posts would find them.
    if (ctx.poster?.current()?.actor === me.actor) {
      $q('.home-head').after(postComposer(ctx, item => {
        timeline.refresh(me.actor, [item]);
        render({ release: true });
      }));
    }
    const reads = [readAccount(me.actor)];
    const list = p.following ? await ctx.client.members(p.following, {
      signal,
      onPage: (batch, count) => {
        for (const actor of batch.filter(a => a !== me.actor)) {
          followed.push(actor);
          reads.push(readAccount(actor));
        }
        expected = Math.max(count ?? 0, followed.length);
        progress();
      },
    }) : { status: null, members: [], total: null };
    listed = true;
    expected = followed.length;
    offerCopy();
    if (!followed.length) {
      await Promise.all(reads);
      status(`${meLink()} ${!p.following ? 'does not list whom they follow'
        : list.status !== 200 ? `has a following list that its server ${why(list.status)} for`
          : list.total ? `hides the ${list.total} accounts they follow` : 'follows nobody yet'}, so only their own posts show.`);
    } else {
      progress();
      await Promise.all(reads);
    }
  }

  // The profile and the accounts it follows can join the accounts followed in this browser.
  function offerCopy() {
    const button = $q('.copy');
    const n = followed.length;
    button.textContent = n ? `Add these ${n + 1} accounts to your timeline` : `Add ${me.name || handle(me.actor, me)} to your timeline`;
    button.title = n ? `${me.name || handle(me.actor, me)} and the ${accounts(n)} they follow` : '';
    button.disabled = false;
    button.closest('.home-copy').classList.add('ready');
    button.onclick = () => {
      const all = [{ actor: me.actor, handle: me.handle }, ...followed.map(actor => ({ actor, handle: infos.get(actor)?.handle }))];
      const had = all.length - ctx.follows.add(all).length;
      const was = !had ? '' : had === all.length ? 'They were on it already.' : `${had} ${had === 1 ? 'was' : 'were'} on it already.`;
      $q('.copy-note').innerHTML = [had < all.length && `Added ${accounts(all.length - had)}.`, was, navLink('home', LOCAL, 'Open your timeline')].filter(Boolean).join(' ');
    };
  }

  // The accounts followed in this browser. A handle gets its actor from WebFinger first, which the list then keeps.
  async function readEntry(entry) {
    let actor = entry.actor;
    if (!actor) {
      resolving++;
      progress();
      actor = await ctx.client.webfinger(entry.handle, { signal }).catch(() => null);
      resolving--;
      if (signal.aborted || !ctx.follows.has(entry)) return;
      if (actor) ctx.follows.resolve(entry.handle, actor);
      else lost.set(entry.handle, { actor: entry.handle, label: entry.handle, why: 'was not found' });
    }
    if (actor && !followed.includes(actor)) {
      if (entry.handle && !infos.has(actor)) infos.set(actor, { actor, handle: entry.handle });
      await follow(actor);
    } else {
      progress();
      render();
    }
  }

  async function readLocal() {
    const entries = ctx.follows.entries();
    if (!entries.length) {
      painted = true;
      $q('.timeline').replaceChildren();
      $q('.follows').open = true;
    }
    progress();
    await Promise.all(entries.map(readEntry));
  }

  // Changes to the list, here or in another tab, show at once. A removed account's posts go, also from the screen.
  // Accounts added to a timeline that shows nothing yet get a first paint of their own.
  function onFollows({ added, removed }) {
    for (const entry of removed) {
      lost.delete(entry.handle);
      const actor = entry.actor ?? followed.find(a => infos.get(a)?.handle === entry.handle);
      if (actor && !ctx.follows.has({ actor })) unfollow(actor);
    }
    if (removed.length) render({ release: true });
    if (added.length) {
      const restart = painted && !$q('.timeline').children.length;
      if (restart) {
        painted = false;
        painting = null;
        allRead = false;
        firstFollowed = 0;
        $q('.timeline').innerHTML = PLACEHOLDER.repeat(PLACEHOLDERS);
      }
      Promise.all(added.map(readEntry)).then(() => {
        if (!restart || signal.aborted) return;
        allRead = true;
        render();
        memory.flush();
      });
    }
    progress();
    listFollows();
  }

  // Names and handles in the open list follow the accounts as they are read, a few times a second at most.
  let listTimer = 0;
  function listSoon() {
    if (!local || listTimer || !$q('.follows').open) return;
    listTimer = setTimeout(() => {
      listTimer = 0;
      listFollows();
    }, 500);
  }

  function listFollows() {
    const panel = $q('.follows');
    if (!panel) return;
    const entries = ctx.follows.entries();
    panel.querySelector('summary').textContent = entries.length ? `Manage the ${entries.length} account${entries.length === 1 ? '' : 's'} you follow here` : 'Add accounts to follow here';
    $q('.export').disabled = !entries.length;
    if (!panel.open) return;
    panel.querySelector('.follow-list').innerHTML = entries.map(e => {
      const info = e.actor ? infos.get(e.actor) : null;
      const who = e.handle ?? handle(e.actor, info);
      const name = info?.name || who;
      return `<li>${navLink('profile', e.actor ?? e.handle, `<b>${esc(name)}</b>${name === who ? '' : ` <span class="muted">${esc(who)}</span>`}`)}<button type="button" class="ghost remove" data-key="${esc(e.actor ?? e.handle)}">Remove</button></li>`;
    }).join('');
  }

  function note(html) {
    $q('.follow-note').innerHTML = html;
  }
  function report(fresh, of, what) {
    const had = of - fresh.length;
    note(`${fresh.length ? `Added ${accounts(fresh.length)}` : 'Added nobody new'} from ${what}${had ? `; ${had} ${had === 1 ? 'was' : 'were'} on your list already` : ''}.`);
  }

  if (local) {
    const panel = $q('.follows');
    panel.addEventListener('toggle', listFollows);
    panel.querySelector('.follow-list').onclick = e => {
      const b = e.target.closest('button.remove');
      if (b) ctx.follows.remove(b.dataset.key);
    };
    const form = panel.querySelector('.follow-add');
    form.onsubmit = async e => {
      e.preventDefault();
      const withFollows = e.submitter?.value === 'all';
      const who = form.who.value.trim();
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach(b => { b.disabled = true; });
      note(`Reading ${esc(who)}\u2026`);
      try {
        const p = await ctx.client.profile(who, { signal, counts: false });
        const name = p.name || handle(p.actor, p);
        const found = [{ actor: p.actor, handle: p.handle ?? who }];
        if (withFollows) {
          if (!p.following) throw new Error(`${name} does not list whom they follow`);
          note(`Reading whom ${esc(name)} follows\u2026`);
          const list = await ctx.client.members(p.following, { signal });
          if (list.status !== 200) throw new Error(`the server of ${name} ${why(list.status)} for their following list`);
          if (!list.members.length && list.total) throw new Error(`${name} hides the ${list.total} accounts they follow`);
          found.push(...list.members.map(actor => ({ actor })));
        }
        report(ctx.follows.add(found), found.length, esc(withFollows ? `${name} and whom they follow` : name));
        form.reset();
      } catch (err) {
        if (!signal.aborted) note(`Could not add ${esc(who)}: ${esc(err.message)}.`);
      } finally {
        buttons.forEach(b => { b.disabled = false; });
      }
    };
    const file = panel.querySelector('.file');
    panel.querySelector('.import').onclick = () => file.click();
    file.onchange = async () => {
      const [picked] = file.files;
      file.value = '';
      if (!picked) return;
      try {
        const { entries, skipped } = parseFollows(await picked.text());
        report(ctx.follows.add(entries), entries.length, esc(picked.name));
        if (skipped) $q('.follow-note').append(` ${skipped} line${skipped === 1 ? ' was' : 's were'} not an account.`);
      } catch (err) {
        note(`Could not read ${esc(picked.name)}: ${esc(err.message)}`);
      }
    };
    panel.querySelector('.export').onclick = () => {
      const url = URL.createObjectURL(new Blob([exportFollows(ctx.follows.entries())], { type: 'application/activity+json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `traversodon-following-${new Date().toISOString().slice(0, 10)}.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const unsubscribe = ctx.follows.subscribe(onFollows);
    signal.addEventListener('abort', unsubscribe, { once: true });
    listFollows();
  }

  (async () => {
    await (local ? readLocal() : readProfile());
    allRead = true;
    render();
    memory.flush();
    for (const [actor, first] of firsts) poller.track(actor, first.times);
    tracking = true;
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
    // Hashtags in its posts open among the same accounts.
    scope: input,
    done: () => !loading,
    dispose: () => {
      memory.flush();
      ac.abort();
    },
  };
}
