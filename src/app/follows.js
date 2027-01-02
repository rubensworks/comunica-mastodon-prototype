// The accounts a profile follows, read for discovery: each account's outbox page by page, newest first, and the list
// of whom each account follows, page by page. What the home timeline learned about an account, such as its first
// outbox page or why it could not be read, is shared through the account memory, both ways.
import { keptInfo } from '../core/account-memory.js';
import { serverGate } from '../core/server-gate.js';

// Answers that say something lasting about an account, so a later visit need not ask again.
export const KEPT = new Set([401, 403, 404, 410]);
// A first page whose link holds a position would go stale, so only its outbox is remembered.
export const CURSOR = /[?&](?:max_id|min_id|since_id|until|cursor|before|after)=/;
const LIMITED = 'asked for fewer requests (HTTP 429)';
export const why = status => (status === 401 || status === 403 ? 'only answers signed requests'
  : status === 404 || status === 410 ? 'is gone' : status === 429 ? LIMITED
    : status ? `answered HTTP ${status}` : 'did not answer');
const MAX_PAGES = 50;
const MAX_EMPTY_PAGES = 3;
const hostOf = url => new URL(url).host;
const time = iso => Date.parse(iso) || 0;

export function createFollows(client, { signal, memory = client.memory } = {}) {
  // Like the home timeline: after two refusals and no answer from a server, its other accounts are not asked.
  const outboxGate = serverGate(2);
  const listGate = serverGate(2);
  const infos = new Map();
  const outboxes = new Map();
  const lists = new Map();
  let me = null;
  // A server that answered 429 is not asked again by this view: it would only refuse again, and later.
  const limited = new Set();
  const heard = (url, status) => {
    if (status === 429 && url) limited.add(hostOf(url));
    return status;
  };
  const isLimited = url => Boolean(url) && limited.has(hostOf(url));

  const info = actor => {
    if (!infos.has(actor)) infos.set(actor, client.author(actor, { tag: 'followed', priority: 'low' }));
    return infos.get(actor);
  };

  // The profile, and whom it follows: each account is handed to `onAccount`, with the size of the list, as soon as its
  // page of the list arrives. A list that its server stopped in part gives the accounts read, and the status.
  // With `entries` instead, the accounts of a list kept in the browser, [{ actor?, handle? }]: a handle without an
  // actor is looked up with WebFinger, and `resolve` hears what it found. There is no profile then.
  async function start(input, { onAccount = () => {}, entries = null, resolve = () => {} } = {}) {
    if (entries) {
      const followed = [];
      const lost = [];
      await Promise.all(entries.map(async entry => {
        const actor = entry.actor ?? await client.webfinger(entry.handle, { signal }).catch(() => null);
        if (!actor) return lost.push(entry.handle);
        if (!entry.actor) resolve(entry.handle, actor);
        if (followed.includes(actor)) return;
        followed.push(actor);
        onAccount(actor);
      }));
      return { me: null, followed, list: { listed: true, status: 200, total: entries.length, lost } };
    }
    const p = await client.profile(input, { signal, counts: false });
    me = { actor: p.actor, name: p.name, username: p.username, icon: p.icon, handle: p.handle, outbox: p.outbox, following: p.following };
    infos.set(me.actor, Promise.resolve(me));
    const followed = [];
    const seen = new Set();
    const add = (batch, total) => {
      for (const actor of batch) {
        if (actor === me.actor || seen.has(actor)) continue;
        seen.add(actor);
        followed.push(actor);
        onAccount(actor, total);
      }
    };
    const list = p.following ? await client.members(p.following, { signal, onPage: add }) : { status: null, members: [], total: null };
    heard(p.following, list.status);
    return { me, followed, list: { listed: Boolean(p.following), status: list.status, total: list.total } };
  }

  // An account's details and the first page of its outbox, or why it cannot be read.
  async function open(actor) {
    const known = memory?.get(actor);
    if (known?.why) return { info: known.info, why: known.why };
    if (known?.first && actor !== me?.actor) return { info: known.info, first: known.first, remembered: true };
    if (isLimited(actor) && !known?.info) return { why: LIMITED };
    const details = known?.info?.outbox && actor !== me?.actor ? known.info : await info(actor);
    if (!details) return { why: why(heard(actor, client.statusOf(actor))), keep: KEPT.has(client.statusOf(actor)) };
    if (!details.outbox) return { info: details, why: 'lists no posts', keep: true };
    if (isLimited(details.outbox)) return { info: details, why: LIMITED };
    const ob = await outboxGate(hostOf(details.outbox), () => client.outbox(details.outbox, { signal, priority: 'low' }));
    if (heard(details.outbox, ob.status) !== 200) return { info: details, why: why(ob.status), keep: KEPT.has(ob.status) };
    return { info: details, first: ob.first };
  }

  const outboxOf = actor => outboxes.get(actor)
    ?? outboxes.set(actor, { next: undefined, pages: 0, empty: 0, oldest: Infinity, seen: new Set(), info: null, why: null, cut: null }).get(actor);

  function fail(actor, s, { info: details, why: reason, keep }) {
    s.info ??= details ?? null;
    s.why = reason;
    s.next = null;
    if (keep) memory?.set(actor, { why: reason, info: keptInfo(s.info) });
    return null;
  }

  // An account's next outbox page: { items, tags, more }, with the hashtags of each public post; null once there are
  // no more pages, or the account cannot be read.
  async function nextPage(actor, { priority = 'low' } = {}) {
    const s = outboxOf(actor);
    if (s.next === undefined) {
      const opened = await open(actor);
      if (!opened.first) return fail(actor, s, opened);
      Object.assign(s, { info: opened.info, next: opened.first, remembered: opened.remembered });
    }
    if (!s.next) return null;
    const url = s.next;
    if (isLimited(url)) {
      if (!s.pages) return fail(actor, s, { why: LIMITED });
      s.cut = LIMITED;
      return (s.next = null);
    }
    s.seen.add(url);
    const [pg, tags] = await Promise.all([client.page(url, { signal, priority }), client.hashtags(url, { signal, priority }).catch(() => new Map())]);
    if (heard(url, pg.status) !== 200) {
      if (s.pages) {
        s.cut = why(pg.status);
        s.next = null;
        return null;
      }
      // A remembered first page that fails is not a failure of the account yet.
      if (s.remembered && pg.status !== 429) {
        memory?.forget(actor);
        s.next = undefined;
        s.remembered = false;
        return nextPage(actor, { priority });
      }
      return fail(actor, s, { why: why(pg.status), keep: KEPT.has(pg.status) });
    }
    if (!s.pages) memory?.set(actor, { info: keptInfo(s.info), first: CURSOR.test(url) ? null : url });
    s.pages++;
    const items = pg.items.map(i => {
      const note = i.create ? pg.notes.get(i.object) : undefined;
      return { ...i, published: i.published ?? note?.published, note };
    });
    for (const i of items) s.oldest = Math.min(s.oldest, time(i.published));
    s.empty = items.length ? 0 : s.empty + 1;
    s.next = pg.next && !s.seen.has(pg.next) && s.pages < MAX_PAGES && s.empty < MAX_EMPTY_PAGES ? pg.next : null;
    return { items, tags, more: Boolean(s.next) };
  }

  // Reads the outboxes of `actors` back to `since`, all at once; the fetcher spaces the requests to each server.
  function sweep(actors, since, onPage = () => {}) {
    return Promise.all(actors.map(async actor => {
      for (;;) {
        const s = outboxOf(actor);
        if (s.next === null || s.oldest < since) return;
        const pg = await nextPage(actor).catch(() => (signal?.aborted ? null : fail(actor, s, { why: why(client.statusOf(s.next ?? actor)) })));
        if (signal?.aborted) return;
        onPage(actor, pg);
        if (!pg) return;
      }
    }));
  }

  const listOf = actor => lists.get(actor)
    ?? lists.set(actor, { next: undefined, members: [], known: new Set(), total: null, pages: 0, seen: new Set(), why: null, cut: null }).get(actor);

  // The next page of whom an account follows, on Mastodon the 12 it followed most recently: resolves to the accounts
  // new on that page. An account that hides whom it follows publishes only how many. `cut` says why a list that was
  // read in part stopped, such as a server that rate-limits.
  async function nextFollows(actor) {
    const s = listOf(actor);
    if (s.next === undefined) {
      const known = memory?.get(actor)?.info;
      const details = known?.following ? known : isLimited(actor) ? null : await info(actor);
      s.info = details;
      s.next = details?.following ?? null;
      if (!details) s.why = isLimited(actor) ? LIMITED : why(heard(actor, client.statusOf(actor)));
      else if (!details.following) s.why = 'lists no follows';
    }
    if (!s.next || s.seen.has(s.next)) return (s.next = null);
    const url = s.next;
    if (isLimited(url)) {
      s[s.members.length ? 'cut' : 'why'] = LIMITED;
      return (s.next = null);
    }
    s.seen.add(url);
    const r = await listGate(hostOf(url), () => client.members(url, { signal, pages: 1 }));
    if (heard(url, r.status) !== 200) {
      s[s.members.length ? 'cut' : 'why'] = why(r.status);
      return (s.next = null);
    }
    s.total ??= r.total;
    if (r.members.length) s.pages++;
    const fresh = r.members.filter(m => !s.known.has(m));
    for (const m of fresh) s.known.add(m);
    s.members.push(...fresh);
    s.next = r.next;
    return fresh;
  }

  // Reads one more page of the following lists of `actors` that have more.
  const deepen = (actors, onList = () => {}) => Promise.all(actors.map(async actor => {
    const s = listOf(actor);
    if (s.next === null) return;
    await nextFollows(actor).catch(() => {
      if (!signal?.aborted) s[s.members.length ? 'cut' : 'why'] = why(client.statusOf(s.next));
      s.next = null;
    });
    if (!signal?.aborted) onList(actor, s);
  }));

  // What is known about an account's following list: hidden when it states a size but lists nobody. `left` estimates
  // the requests that the rest of the list takes, from the size of the pages read so far.
  function list(actor) {
    const s = listOf(actor);
    const more = s.next !== null;
    const perPage = s.pages ? s.members.length / s.pages : 0;
    return {
      members: s.members, total: s.total, more, why: s.why, cut: s.cut, info: s.info,
      hidden: s.next === null && !s.why && !s.members.length && s.total > 0,
      left: !more ? 0 : perPage && s.total > s.members.length ? Math.ceil((s.total - s.members.length) / perPage) : 1,
    };
  }

  return {
    start,
    info,
    nextPage,
    sweep,
    nextFollows,
    deepen,
    list,
    // What is known about an account's outbox: how far back it has been read, and whether more pages follow.
    outbox: actor => {
      const s = outboxOf(actor);
      return { info: s.info, why: s.why, cut: s.cut, oldest: s.oldest, more: s.next !== null, pages: s.pages };
    },
  };
}
