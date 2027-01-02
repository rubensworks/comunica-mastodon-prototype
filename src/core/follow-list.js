// The accounts followed in this browser, for a home timeline that needs no account on any server. An entry names an
// actor, a handle such as @user@server, or both: a handle gets its actor once WebFinger names it. Kept in storage and
// shared by the tabs of this browser; listeners hear which entries came and went, here or in another tab.
export const FOLLOWS_KEY = 'traversodon:follows';

const HANDLE = /^(?:acct:)?@?([^@\s/]+)@([^@\s/]+\.[^@\s/]+|[^@\s/]+:\d+)$/;
const isActor = v => /^https?:\/\/[^/\s]+/i.test(v ?? '');

export function normalHandle(value) {
  const m = String(value ?? '').trim().match(HANDLE);
  return m ? `@${m[1].toLowerCase()}@${m[2].toLowerCase()}` : null;
}

// A well-formed entry, or null.
function entryOf(raw) {
  const actor = isActor(raw?.actor) ? raw.actor.trim() : null;
  const handle = normalHandle(raw?.handle);
  if (!actor && !handle) return null;
  return { ...(actor && { actor }), ...(handle && { handle }) };
}

const sameAccount = (a, b) => (!!a.actor && a.actor === b.actor) || (!!a.handle && a.handle === b.handle && !(a.actor && b.actor));

function diff(before, after) {
  return {
    added: after.filter(e => !before.some(b => sameAccount(b, e))),
    removed: before.filter(b => !after.some(e => sameAccount(b, e))),
  };
}

export function followList(storage, { target = globalThis } = {}) {
  const read = () => {
    try {
      const list = JSON.parse(storage?.getItem(FOLLOWS_KEY) ?? '[]');
      return Array.isArray(list) ? list.map(entryOf).filter(Boolean) : [];
    } catch {
      return [];
    }
  };
  let entries = read();
  const listeners = new Set();
  const save = () => {
    try {
      storage?.setItem(FOLLOWS_KEY, JSON.stringify(entries));
    } catch {}
  };
  const emit = before => {
    const change = diff(before, entries);
    if (change.added.length || change.removed.length) for (const fn of listeners) fn(change);
  };
  function commit(next) {
    const before = entries;
    entries = next;
    save();
    emit(before);
  }

  const onStorage = e => {
    if (e.key !== FOLLOWS_KEY && e.key !== null) return;
    const before = entries;
    entries = read();
    emit(before);
  };
  target?.addEventListener?.('storage', onStorage);

  const find = query => {
    const q = typeof query === 'string' ? (isActor(query) ? { actor: query } : { handle: normalHandle(query) }) : entryOf(query);
    return q ? entries.find(e => sameAccount(e, q) || (q.actor && q.handle && e.handle === q.handle)) : undefined;
  };

  return {
    entries: () => entries.slice(),
    get size() {
      return entries.length;
    },
    has: query => !!find(query),
    // Puts the entries not on the list yet in front; a handle already listed learns its actor. Returns the entries added.
    add(list) {
      const next = entries.slice();
      const fresh = [];
      for (const raw of Array.isArray(list) ? list : [list]) {
        const e = entryOf(raw);
        if (!e) continue;
        const at = next.findIndex(x => sameAccount(x, e) || (e.handle && x.handle === e.handle));
        if (at < 0) fresh.push(e);
        else next[at] = { ...e, ...next[at] };
      }
      commit([...fresh, ...next]);
      return fresh;
    },
    remove(query) {
      const e = find(query);
      if (e) commit(entries.filter(x => x !== e));
      return !!e;
    },
    // Records the actor that WebFinger named for a handle, which is no change of whom the list follows. A handle whose
    // actor is listed already joins that entry.
    resolve(handle, actor) {
      const h = normalHandle(handle);
      if (!h || !isActor(actor)) return;
      const waiting = e => e.handle === h && !e.actor;
      const holder = entries.find(e => e.actor === actor);
      entries = holder
        ? entries.filter(e => !waiting(e)).map(e => (e === holder ? { actor, handle: e.handle ?? h } : e))
        : entries.map(e => (waiting(e) ? { actor, handle: h } : e));
      save();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose: () => target?.removeEventListener?.('storage', onStorage),
  };
}

// The list as an ActivityStreams collection, like a following collection: actor IRIs, or acct: IRIs for handles whose
// actor is not known yet.
export function exportFollows(entries, { name = 'Followed in Traversodon' } = {}) {
  const items = entries.map(e => e.actor ?? `acct:${e.handle.slice(1)}`);
  return `${JSON.stringify({ '@context': 'https://www.w3.org/ns/activitystreams', type: 'OrderedCollection', name, totalItems: items.length, orderedItems: items }, null, 2)}\n`;
}

// Entries from a file: an ActivityStreams collection such as an export of this list or a saved following collection,
// a JSON list, or lines that start with a handle or actor, such as Mastodon's following_accounts.csv. A profile page
// link such as https://server/@user counts as the handle @user@server.
export function parseFollows(text) {
  const entries = [];
  let skipped = 0;
  const take = value => {
    const v = typeof value === 'string' ? value.trim() : value?.id ?? value?.['@id'] ?? value?.href;
    const e = typeof v === 'string' ? fromString(v) : null;
    if (e) entries.push(e);
    else skipped++;
  };
  let json;
  try {
    json = JSON.parse(text);
  } catch {}
  if (json !== undefined) {
    const list = Array.isArray(json) ? json : json?.orderedItems ?? json?.items ?? json?.first?.orderedItems ?? json?.first?.items;
    if (!Array.isArray(list)) throw new Error('This JSON file holds no list of accounts.');
    list.forEach(take);
    return { entries, skipped };
  }
  for (const line of String(text).split(/\r?\n/)) {
    const cell = line.split(',')[0].trim().replace(/^"(.*)"$/, '$1');
    if (!cell || /^account address$/i.test(cell)) continue;
    take(cell);
  }
  return { entries, skipped };
}

function fromString(v) {
  const handle = normalHandle(v);
  if (handle) return { handle };
  if (!isActor(v)) return null;
  try {
    const u = new URL(v);
    const page = u.pathname.match(/^\/@([^/@]+)\/?$/);
    return page ? { handle: normalHandle(`${decodeURIComponent(page[1])}@${u.host}`) } : { actor: u.href };
  } catch {
    return null;
  }
}
