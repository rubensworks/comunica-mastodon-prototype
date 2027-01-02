const KEY = 'traversodon:accounts:2';
// Written by earlier versions, which kept accounts whose actor URL holds only an id as unreadable.
const STALE_KEY = 'traversodon:accounts';
const DAY = 24 * 60 * 60 * 1000;

// What the home timeline learned about each followed account, kept for a day so that a later visit goes straight to
// its first outbox page: { info, first } for a readable account, { why, info } for one that could not be read.
// Writes are batched, since a large following list changes many entries in a burst.
export function accountMemory(storage, { now = Date.now, ttl = DAY, delay = 1000 } = {}) {
  let entries = {};
  try {
    storage?.removeItem?.(STALE_KEY);
    entries = JSON.parse(storage?.getItem(KEY) ?? '{}') ?? {};
  } catch {}
  const fresh = entry => entry && now() - entry.at < ttl;
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = null;
    entries = Object.fromEntries(Object.entries(entries).filter(([, entry]) => fresh(entry)));
    try {
      storage?.setItem(KEY, JSON.stringify(entries));
    } catch {}
  };
  const later = () => { timer ??= setTimeout(save, delay); };
  return {
    get: actor => (fresh(entries[actor]) ? entries[actor] : null),
    set(actor, entry) {
      entries[actor] = { ...entry, at: now() };
      later();
    },
    forget(actor) {
      delete entries[actor];
      later();
    },
    flush: save,
  };
}

// The display details of an actor worth keeping.
export const keptInfo = info => info && Object.fromEntries(
  ['actor', 'username', 'name', 'icon', 'handle', 'url', 'outbox', 'following', 'discoverable', 'movedTo'].filter(k => info[k] != null).map(k => [k, info[k]]),
);
