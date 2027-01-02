// Discovery through the accounts a profile follows, computed in the browser when asked: the hashtags in their recent
// public posts, the posts with one hashtag, and the accounts they follow. A Mastodon server can only rank the posts
// and follows that reached it; these views read each account's own documents instead, at the cost of more requests.
import { esc } from '../ui.js';
import { createTagIndex, rankFollows, tagKey } from '../core/discover.js';
import { avatar, handle, navLink, relTime } from './cards.js';
import { createFollows, why } from './follows.js';
import { LOCAL } from './home-view.js';
import { outboxItem } from './outbox-item.js';

const DAY = 24 * 60 * 60 * 1000;
const TAG_DAYS = 7;
const TOP_TAGS = 25;
const TOP_ACCOUNTS = 20;
// How often a ranking being read is drawn again.
const PREVIEW_MS = 1000;
const time = iso => Date.parse(iso) || 0;
// `fn`, run at most once per PREVIEW_MS.
const every = fn => {
  let last = 0;
  return () => {
    if (Date.now() - last < PREVIEW_MS) return;
    last = Date.now();
    fn();
  };
};
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const day = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(Date.now() - t > 300 * DAY ? { year: 'numeric' } : {}) });

// What the person needs to know about the accounts that could not be read, or whose lists were read in part.
function problems(entries, infoOf, summary = n => `${plural(n, 'account')} could not be read`) {
  if (!entries.length) return '';
  const items = entries.map(([actor, why]) => `<li>${navLink('profile', actor, esc(handle(actor, infoOf(actor))))} ${esc(why)}</li>`).join('');
  return `<details class="discover-problems"><summary>${summary(entries.length)}</summary><ul>${items}</ul></details>`;
}

// The accounts whose outboxes a server stopped before the date searched back to.
function cutShort(follows, accounts, infoOf) {
  const cut = accounts.filter(a => follows.outbox(a).cut).map(a => [a, `${follows.outbox(a).cut}, after ${plural(follows.outbox(a).pages, 'page')}`]);
  return problems(cut, infoOf, n => `${plural(n, 'account was', 'accounts were')} read only in part`);
}

// Whose follows a view reads: a profile's, or, without one, the accounts followed in this browser.
function circle(me, followed) {
  const name = me && (me.name || handle(me.actor, me));
  const n = plural(followed.length, 'account');
  return {
    accounts: me ? [me.actor, ...followed] : followed,
    name: name ?? 'your follows',
    // The profile and its follows, as HTML or as text.
    html: me ? `${navLink('profile', me.actor, esc(name))} and the ${n} they follow` : `the ${n} you follow in this browser`,
    text: me ? `${name} and the ${n} they follow` : `the ${n} you follow in this browser`,
    follows: me ? `the accounts that ${navLink('profile', me.actor, esc(name))} follows` : 'the accounts you follow',
  };
}

// Mastodon answers 300 paged requests per 15 minutes from one address; a proxy is one address for all who use it.
const PAGED_LIMIT = 300;

// Starts reading whose follows `input` names, saying in `status` how far the following list is.
function startFor(ctx, follows, input, status) {
  if (input === LOCAL) return follows.start(input, { entries: ctx.follows?.entries() ?? [], resolve: (h, actor) => ctx.follows?.resolve(h, actor) });
  let n = 0;
  return follows.start(input, {
    onAccount: (actor, total) => {
      n++;
      status.textContent = `Reading whom they follow: ${total ? `${n.toLocaleString()} of ${plural(total, 'account')}` : plural(n, 'account')}…`;
    },
  });
}

// Why a profile's following list could not be read to its end.
const listProblem = (me, list) => `${new URL(me.following ?? me.actor).host} ${list.status === 429 ? 'asked for fewer requests (HTTP 429). Servers limit the requests from one address, and a shared proxy is one address for everyone using it, so try again in a few minutes' : why(list.status)}`;

// The server that holds the most of `accounts`, when reading one page of each may run into its rate limit, counting
// the pages of the following list already read from `listHost`.
function crowded(accounts, { listHost = null, listPages = 0 } = {}) {
  const hosts = new Map();
  for (const a of accounts) hosts.set(new URL(a).host, (hosts.get(new URL(a).host) ?? 0) + 1);
  const [host, n] = [...hosts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return n && n + (host === listHost ? listPages : 0) > PAGED_LIMIT / 2
    ? ` ${plural(n, 'of the accounts is', 'of the accounts are')} on ${host}. Mastodon answers ${PAGED_LIMIT} requests for pages per 15 minutes from one address, so some of them may be refused for a while.`
    : '';
}

// The tags of the public posts on a page that its account wrote.
function addPosts(index, actor, pg) {
  for (const i of pg?.items ?? []) {
    if (i.create && i.note && pg.tags.has(i.object)) index.add({ url: i.object, author: actor, time: time(i.published), tags: pg.tags.get(i.object), item: i });
  }
}

export function discoverView(ctx, input) {
  const el = document.createElement('div');
  el.className = 'view discover-view';
  el.innerHTML = `<section class="discover-head pad">
      <p class="discover-status">Reading the profile\u2026</p>
      <p class="discover-note muted">Computed in your browser from the public documents of each account, only when you ask. No server collected or ranked any of it: a Mastodon server can only rank the posts and follows that reached it.</p>
    </section>
    <section class="discover-part pad" data-part="tags">
      <h2>Hashtags they use</h2>
      <p class="part-how muted"></p>
      <div class="part-actions">
        <button type="button" class="run" disabled>Find hashtags</button>
        <form class="tag-search"><label class="sr" for="tag-search-input">Hashtag</label><input id="tag-search-input" name="tag" placeholder="#hashtag" autocomplete="off" autocapitalize="off" spellcheck="false" required><button type="submit" class="ghost">Search posts</button></form>
      </div>
      <p class="part-status" aria-live="polite"></p>
      <ol class="tag-list"></ol>
    </section>
    <section class="discover-part pad" data-part="accounts">
      <h2>Accounts they follow</h2>
      <p class="part-how muted"></p>
      <div class="part-actions"><button type="button" class="run" disabled>Find accounts</button><button type="button" class="ghost deeper" hidden></button><button type="button" class="ghost whole" hidden></button></div>
      <p class="part-status" aria-live="polite"></p>
      <ol class="account-list"></ol>
    </section>`;
  const $q = sel => el.querySelector(sel);
  const part = name => el.querySelector(`[data-part="${name}"]`);
  const ac = new AbortController();
  const { signal } = ac;
  const { memory } = ctx.client;
  const follows = createFollows(ctx.client, { signal });
  let busy = true;
  const view = { el, scope: input, done: () => !busy, dispose: () => ac.abort() };
  let me = null;
  let followed = [];
  let who = null;

  ctx.setTitle('Discover');
  // The requests a part made, unless the other part ran at the same time and some of them were shared.
  const runs = new Set();
  async function measured(work) {
    const run = { from: ctx.client.fetcher.log.length, shared: runs.size > 0 };
    for (const other of runs) other.shared = true;
    runs.add(run);
    busy = true;
    try {
      await work();
    } finally {
      runs.delete(run);
      busy = runs.size > 0;
    }
    return run.shared ? null : ctx.client.fetcher.log.slice(run.from).filter(e => !e.cached).length;
  }
  const inRequests = n => (n == null ? '' : `, in ${plural(n, 'request')}`);
  const infoOf = actor => follows.outbox(actor).info ?? follows.list(actor).info;

  // Accounts read in the last day cost one request, or none when they could not be read.
  function estimates() {
    const known = who.accounts.map(a => memory.get(a));
    const list = me?.following ? { listHost: new URL(me.following).host, listPages: Math.ceil(followed.length / 12) } : {};
    const fresh = who.accounts.filter(a => !memory.get(a)?.first && !memory.get(a)?.why);
    const tags = known.reduce((n, k) => n + (k?.why ? 0 : k?.first ? 1 : 3), 0);
    const lists = followed.reduce((n, a) => n + (memory.get(a)?.info?.following ? 2 : 3), 0);
    part('tags').querySelector('.part-how').textContent = `From the public posts of the last ${TAG_DAYS} days by ${who.text}, each outbox read from its own server: about ${tags.toLocaleString()} requests, plus one for every 20 posts or so. Boosts, unlisted posts and posts for followers are left out, as on Mastodon\u2019s hashtag timelines.${crowded(fresh, list)}`;
    part('accounts').querySelector('.part-how').textContent = `From the most recent follows of each of the ${plural(followed.length, 'account')} (12 on Mastodon), read from their own servers: about ${lists.toLocaleString()} requests. Ranked by how many of them follow an account. Accounts that opted out of discovery are left out, as in Mastodon\u2019s suggestions.${crowded(followed, list)}`;
  }

  // Hashtags.
  const index = createTagIndex();
  let tagsRun = null;
  function findTags() {
    const p = part('tags');
    p.querySelector('.run').disabled = true;
    const since = Date.now() - TAG_DAYS * DAY;
    const { accounts } = who;
    let done = 0;
    const status = p.querySelector('.part-status');
    status.textContent = `Reading the outboxes of ${plural(accounts.length, 'account')}\u2026`;
    const draw = () => {
      p.querySelector('.tag-list').innerHTML = index.top({ since, limit: TOP_TAGS }).map(t => `<li>${navLink('tag', t.name, `#${esc(t.name)}`, 'tag-name', { in: input })}
        <span class="muted">${plural(t.accounts, 'account')} \u00b7 ${plural(t.posts, 'post')} \u00b7 latest ${esc(relTime(new Date(t.latest).toISOString()))}</span></li>`).join('');
    };
    // The ranking so far, while outboxes are still read.
    const preview = every(draw);
    tagsRun ??= measured(() => follows.sweep(accounts, since, (actor, pg) => {
      addPosts(index, actor, pg);
      if (!pg?.more || follows.outbox(actor).oldest < since) done++;
      status.textContent = `Reading the outboxes of ${plural(accounts.length, 'account')}: ${done} read back to ${day(since)}, ${plural(index.size, 'tagged post')} so far\u2026`;
      preview();
    })).then(requests => {
      if (signal.aborted) return;
      p.querySelector('.run').hidden = true;
      const failed = accounts.map(a => [a, follows.outbox(a).why]).filter(([, w]) => w);
      draw();
      status.innerHTML = `${index.top({ since, limit: 1 }).length ? '' : 'No hashtags. '}From the posts of ${plural(accounts.length - failed.length, 'account')} back to ${esc(day(since))}${inRequests(requests)}.${cutShort(follows, accounts, infoOf)}${problems(failed, infoOf)}`;
    });
    return tagsRun;
  }
  part('tags').querySelector('.run').onclick = () => findTags().catch(fail);
  part('tags').querySelector('.tag-search').onsubmit = e => {
    e.preventDefault();
    const tag = e.target.tag.value.trim().replace(/^#/, '');
    if (tag) ctx.navigate('tag', tag, { in: input });
  };

  // Accounts followed by the accounts this profile follows.
  let ranked = [];
  let accountsRun = null;
  const candidates = new Map();
  function candidate(actor) {
    if (!candidates.has(actor)) candidates.set(actor, ctx.client.author(actor, { tag: 'suggested', priority: 'normal' }));
    return candidates.get(actor);
  }
  const listed = info => info && info.discoverable !== false && !info.movedTo;
  const via = r => {
    const names = r.via.slice(0, 2).map(a => navLink('profile', a, esc(infoOf(a)?.name || handle(a, infoOf(a)))));
    const rest = r.via.length - names.length;
    return `Followed by ${names.join(rest ? ', ' : ' and ')}${rest ? ` and ${plural(rest, 'other')}` : ''}`;
  };
  // Without `info`, before the account itself is read, it shows by its handle, or its server when its link has none.
  const nameOf = r => r.info?.name || r.info?.username || (handle(r.actor, r.info).startsWith('@') ? handle(r.actor, r.info) : `An account on ${handle(r.actor, r.info)}`);
  const accountItems = rows => rows.map(r => `<li class="account">
      ${navLink('profile', r.actor, avatar(r.actor, r.info), 'avatar-link')}
      <div><p class="who">${navLink('profile', r.actor, esc(nameOf(r)), 'name')} <span class="acct">${esc(handle(r.actor, r.info))}</span></p>
      <p class="via muted">${via(r)}</p></div></li>`).join('');
  // The ranking so far, while lists are still read; accounts that opted out are only left out at the end.
  const previewAccounts = every(() => {
    const lists = new Map(followed.map(a => [a, follows.list(a).members]));
    part('accounts').querySelector('.account-list').innerHTML = accountItems(rankFollows(lists, { exclude: new Set(who.accounts) }).slice(0, TOP_ACCOUNTS));
  });

  async function showAccounts(requests) {
    const p = part('accounts');
    p.querySelector('.run').hidden = true;
    const exclude = new Set(who.accounts);
    const lists = new Map(followed.map(a => [a, follows.list(a).members]));
    ranked = rankFollows(lists, { exclude });
    // Reads candidates in order until enough may be suggested; the rest of the ranking stays unread.
    const shown = [];
    let optedOut = 0;
    let unread = 0;
    for (let i = 0; i < ranked.length && i < 3 * TOP_ACCOUNTS && shown.length < TOP_ACCOUNTS; i += TOP_ACCOUNTS) {
      const batch = ranked.slice(i, i + TOP_ACCOUNTS);
      const infos = await Promise.all(batch.map(r => candidate(r.actor)));
      batch.forEach((r, j) => {
        if (shown.length >= TOP_ACCOUNTS) return;
        if (!infos[j]) unread++;
        else if (!listed(infos[j])) optedOut++;
        else shown.push({ ...r, info: infos[j] });
      });
    }
    if (signal.aborted) return;
    const states = followed.map(a => [a, follows.list(a)]);
    const read = states.filter(([, s]) => s.members.length);
    const hidden = states.filter(([, s]) => s.hidden);
    const failed = states.filter(([, s]) => s.why);
    const cut = states.filter(([, s]) => s.cut);
    const edges = read.reduce((n, [, s]) => n + s.members.length, 0);
    const total = read.reduce((n, [, s]) => n + (s.total ?? s.members.length), 0);
    p.querySelector('.account-list').innerHTML = accountItems(shown);
    const notes = [
      `From ${plural(edges, 'follow')} in ${plural(read.length, 'list')}${total > edges ? `, of the ${total.toLocaleString()} they hold` : ''}${inRequests(requests)}.`,
      hidden.length ? `${plural(hidden.length, 'account hides', 'accounts hide')} whom they follow.` : '',
      optedOut ? `${plural(optedOut, 'account')} left out for having opted out of discovery or moved.` : '',
      unread ? `${plural(unread, 'suggestion')} left out as ${unread === 1 ? 'its server' : 'their servers'} could not be read.` : '',
      !shown.length ? 'No account to suggest yet.' : '',
    ].filter(Boolean).join(' ');
    const stopped = cut.map(([a, s]) => [a, `${s.cut}, after ${s.members.length.toLocaleString()}${s.total ? ` of ${s.total.toLocaleString()}` : ''}`]);
    p.querySelector('.part-status').innerHTML = `${notes}${problems(stopped, infoOf, n => `${plural(n, 'list')} stopped before the end`)}${problems(failed.map(([a, s]) => [a, s.why]), infoOf)}`;
    const more = states.filter(([, s]) => s.more).length;
    const left = states.reduce((n, [, s]) => n + s.left, 0);
    const deeper = p.querySelector('.deeper');
    deeper.hidden = !more;
    deeper.disabled = false;
    deeper.textContent = `One more page of ${more === 1 ? 'the list' : `each of ${more} lists`} (${plural(more, 'request')})`;
    const whole = p.querySelector('.whole');
    whole.hidden = left <= more;
    whole.disabled = false;
    whole.textContent = `Whole lists (about ${plural(left, 'request')})`;
    p.querySelector('.part-how').textContent = !more
      ? `From the whole lists of the ${plural(read.length, 'account')} that share them${cut.length ? ', as far as their servers answered' : ''}, ranked by how many of them follow an account. Accounts that opted out of discovery are left out.`
      : 'From the most recent follows of each account, which shows whom they followed lately. Whom most of them follow can be quite different: reading their whole lists finds that, at a higher cost. Accounts that opted out of discovery are left out.';
  }

  function findAccounts() {
    const p = part('accounts');
    p.querySelector('.run').disabled = true;
    let done = 0;
    const status = p.querySelector('.part-status');
    status.textContent = `Reading whom the ${plural(followed.length, 'account')} follow\u2026`;
    accountsRun ??= measured(() => follows.deepen(followed, () => {
      done++;
      status.textContent = `Reading whom the ${plural(followed.length, 'account')} follow: ${done} of ${followed.length} read\u2026`;
      previewAccounts();
    })).then(requests => signal.aborted || showAccounts(requests));
    return accountsRun;
  }
  part('accounts').querySelector('.run').onclick = () => findAccounts().catch(fail);
  function deepen(button, whole) {
    const p = part('accounts');
    p.querySelectorAll('.deeper, .whole').forEach(b => { b.disabled = true; });
    button.textContent = 'Reading\u2026';
    const status = p.querySelector('.part-status');
    let pages = 0;
    const planned = followed.reduce((n, a) => n + (whole ? follows.list(a).left : Number(follows.list(a).more)), 0);
    return measured(async () => {
      do {
        await follows.deepen(followed, () => {
          pages++;
          status.textContent = `Reading whom they follow: ${pages.toLocaleString()} of about ${plural(planned, 'page')}\u2026`;
          previewAccounts();
        });
      } while (whole && !signal.aborted && followed.some(a => follows.list(a).more));
    }).then(requests => signal.aborted || showAccounts(requests)).catch(fail);
  }
  part('accounts').querySelector('.deeper').onclick = e => deepen(e.target, false);
  part('accounts').querySelector('.whole').onclick = e => deepen(e.target, true);

  function fail(err) {
    if (signal.aborted) return;
    $q('.discover-status').textContent = `Something went wrong: ${err.message}`;
  }

  (async () => {
    const started = await startFor(ctx, follows, input, $q('.discover-status'));
    ({ me, followed } = started);
    who = circle(me, followed);
    ctx.setTitle(`Discover through ${who.name}`);
    const { list } = started;
    const partial = me && list.listed && list.status !== 200;
    if (!followed.length) {
      $q('.discover-status').innerHTML = !me ? (list.lost.length ? `None of the ${plural(list.lost.length, 'account')} you follow in this browser could be found.` : `You follow nobody in this browser yet. Add accounts on ${navLink('home', LOCAL, 'your timeline')}.`)
        : `${navLink('profile', me.actor, esc(who.name))} ${!list.listed ? 'does not list whom they follow'
          : list.status !== 200 ? `has a following list that could not be read: ${esc(listProblem(me, list))}. So there is nothing to discover through them yet`
            : list.total ? `hides the ${plural(list.total, 'account')} they follow` : 'follows nobody yet'}${partial ? '.' : ', so there is nothing to discover through them.'}`;
      el.querySelectorAll('.discover-part').forEach(s => { s.hidden = true; });
      return;
    }
    $q('.discover-status').innerHTML = `Through ${me ? `the ${plural(followed.length, 'account')} that ${navLink('profile', me.actor, esc(who.name))} follows` : `the ${plural(followed.length, 'account')} you follow in this browser`}.${partial ? ` The list ${list.total ? `holds ${list.total.toLocaleString()}, but ` : ''}stopped there: ${esc(listProblem(me, list))}.` : ''}`;
    estimates();
    el.querySelectorAll('.run').forEach(b => { b.disabled = false; });
  })().catch(fail).finally(() => { busy = runs.size > 0; });

  return view;
}

// The public posts with one hashtag by a profile and the accounts it follows, newest first. Each account's outbox is
// read back to a date; a post shows once no account can still hold a newer unread one, so posts only ever join at the
// end of the list.
export function tagView(ctx, tag, { in: input } = {}) {
  const key = tagKey(tag);
  const el = document.createElement('div');
  el.className = 'view tag-view';
  el.innerHTML = `<section class="tag-head pad">
      <p class="tag-status">Reading the profile\u2026</p>
      <p class="tag-note muted"></p>
      <div class="compare" hidden><button type="button" class="ghost"></button><p class="compare-result" aria-live="polite"></p></div>
    </section>
    <ol class="timeline" aria-label="Posts"></ol>
    <div class="more-box"><button type="button" class="ghost more" hidden>Search a week further back</button></div>`;
  const $q = sel => el.querySelector(sel);
  const ac = new AbortController();
  const { signal } = ac;
  const follows = createFollows(ctx.client, { signal });
  const index = createTagIndex();
  const shown = new Set();
  let busy = true;
  let me = null;
  let who = null;
  let accounts = [];
  let since = Date.now() - TAG_DAYS * DAY;
  const t0 = ctx.client.fetcher.log.length;

  ctx.setTitle(`#${tag}`);
  if (!input) {
    $q('.tag-status').textContent = 'Whose follows to search is missing from the link.';
    return { el, done: () => true, dispose: () => {} };
  }
  // No account can still hold an unread post newer than this.
  function horizon() {
    let h = -Infinity;
    for (const a of accounts) {
      const s = follows.outbox(a);
      if (s.more) h = Math.max(h, s.oldest);
    }
    return h;
  }
  const matches = () => [...index.posts()].filter(p => index.has(p.url, key));

  function render(final) {
    const list = $q('.timeline');
    const h = horizon();
    const ready = matches().filter(p => p.time >= h).sort((a, b) => b.time - a.time || (a.url < b.url ? -1 : 1));
    for (const p of ready) {
      if (shown.has(p.url)) continue;
      shown.add(p.url);
      const li = document.createElement('li');
      li.dataset.time = String(p.time);
      const before = [...list.children].find(c => Number(c.dataset.time) < p.time);
      list.insertBefore(li, before ?? null);
      outboxItem(ctx, li, p.item, p.item.note, follows.outbox(p.author).info ?? { actor: p.author }, signal);
    }
    const failed = accounts.map(a => [a, follows.outbox(a).why]).filter(([, w]) => w);
    const reach = h === -Infinity ? 'from their first posts on' : `back to ${esc(day(h))}`;
    const requests = ctx.client.fetcher.log.slice(t0).filter(e => !e.cached).length;
    const authors = new Set(ready.map(p => p.author)).size;
    $q('.tag-status').innerHTML = final
      ? `${ready.length ? `${plural(ready.length, 'post')} by ${plural(authors, 'account')}` : 'No posts'} with #${esc(tag)} in the public posts of ${who.html}, ${reach} (${requests ? plural(requests, 'request') : 'from documents read earlier'}).${cutShort(follows, accounts, a => follows.outbox(a).info)}${problems(failed, a => follows.outbox(a).info)}`
      : `Searching the posts of ${who.html}, ${h === Infinity ? 'starting with the newest' : reach}: ${plural(ready.length, 'post')} so far\u2026`;
    $q('.more').hidden = !final || h === -Infinity;
  }

  // Whether an account's newest page is read, or it cannot be.
  const opened = actor => {
    const s = follows.outbox(actor);
    return s.pages > 0 || s.why !== null || !s.more;
  };

  async function search() {
    busy = true;
    $q('.more').hidden = true;
    $q('.compare').hidden = true;
    $q('.compare-result').textContent = '';
    compareButton.disabled = false;
    await follows.sweep(accounts, since, (actor, pg) => {
      addPosts(index, actor, pg);
      // Until every account has its newest page, a post could still land above those shown.
      const n = accounts.filter(opened).length;
      if (n === accounts.length) render(false);
      else $q('.tag-status').innerHTML = `Reading ${who.follows}: ${n} of ${accounts.length}\u2026`;
    });
    if (signal.aborted) return;
    render(true);
    $q('.compare').hidden = !me;
    busy = false;
  }

  $q('.more').onclick = () => {
    since -= TAG_DAYS * DAY;
    search().catch(fail);
  };

  // The same hashtag on the profile's own server, where that is Mastodon: which of these posts reached it.
  const compareButton = $q('.compare button');
  compareButton.onclick = async () => {
    compareButton.disabled = true;
    const host = new URL(me.actor).host;
    const out = $q('.compare-result');
    out.textContent = `Asking ${host}\u2026`;
    let from = horizon();
    const statuses = [];
    const base = `${new URL(me.actor).origin}/api/v1/timelines/tag/${encodeURIComponent(key)}?limit=40`;
    let url = base;
    for (let i = 0; url; i++) {
      const batch = await ctx.client.api(url, { tag: 'compare', signal }).catch(() => null);
      if (signal.aborted) return;
      if (!Array.isArray(batch)) {
        if (statuses.length) break;
        out.textContent = `${host} has no public hashtag timeline that this client can read, so this search is all there is.`;
        return;
      }
      statuses.push(...batch);
      const last = batch.length ? time(batch.at(-1).created_at) : -Infinity;
      url = last >= from ? `${base}&max_id=${batch.at(-1).id}` : null;
      // Ten pages at most: then both sides are compared back to the oldest post the server gave.
      if (url && i === 9) {
        from = last;
        url = null;
      }
    }
    const found = matches().filter(p => p.time >= from);
    const span = Number.isFinite(from) ? `since ${esc(day(from))}` : 'in all';
    const within = statuses.filter(s => time(s.created_at) >= from);
    const ours = new Set(accounts);
    const theirs = within.filter(s => ours.has(s.account?.uri));
    const onServer = new Set(theirs.map(s => s.uri));
    const foundUrls = new Set(found.map(p => p.url));
    const both = found.filter(p => onServer.has(p.url)).length;
    const missed = theirs.filter(s => !foundUrls.has(s.uri));
    const unread = missed.filter(s => follows.outbox(s.account.uri).why);
    const unreadable = unread.length;
    const reason = unread.every(s => follows.outbox(s.account.uri).why === why(401))
      ? [`accounts whose servers only answer signed requests`, 'an account whose server only answers signed requests']
      : ['accounts that could not be read', 'an account that could not be read'];
    const signed = !unreadable ? ''
      : unreadable < missed.length ? `, ${unreadable} of them by ${reason[0]}`
        : missed.length === 1 ? `, by ${reason[1]}` : `, all by ${reason[0]}`;
    out.innerHTML = `${esc(host)}\u2019s #${esc(tag)} timeline has ${plural(within.length, 'post')} ${span}, ${theirs.length} of them by these accounts. This search found ${found.length}: ${both} on both, and ${found.length - both} that ${esc(host)} does not list.${missed.length ? ` It missed ${missed.length} that ${esc(host)} lists${signed}.` : ''} The rest of ${esc(host)}\u2019s timeline comes from accounts that ${navLink('profile', me.actor, esc(who.name))} does not follow.`;
  };

  function fail(err) {
    busy = false;
    if (signal.aborted) return;
    $q('.tag-status').textContent = `Could not search: ${err.message}`;
  }

  (async () => {
    const started = await startFor(ctx, follows, input, $q('.tag-status'));
    me = started.me;
    who = circle(me, started.followed);
    const problem = me && started.list.listed && started.list.status !== 200
      ? `Whom they follow was read ${started.followed.length ? 'in part' : 'not at all'}: ${listProblem(me, started.list)}. ` : '';
    ({ accounts } = who);
    ctx.setTitle(`#${tag} \u00b7 ${who.name}`);
    $q('.tag-note').textContent = `${problem}Public posts with #${tag} by ${who.text}, newest first, each read from its own server. Boosts, unlisted posts and posts for followers are left out, as on Mastodon\u2019s hashtag timelines.`;
    if (me) compareButton.textContent = `Compare with ${new URL(me.actor).host}\u2019s #${tag} timeline`;
    if (!accounts.length) {
      $q('.tag-status').innerHTML = `You follow nobody in this browser yet. Add accounts on ${navLink('home', LOCAL, 'your timeline')}.`;
      busy = false;
      return;
    }
    await search();
  })().catch(fail);

  return { el, scope: input, done: () => !busy, dispose: () => ac.abort() };
}
