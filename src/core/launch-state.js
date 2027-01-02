// Where the client was, so that the home screen app opens there again: the views that led to the current one, as
// address queries such as ?home=local, and the post at the top of the screen in it.
export const LAST_VIEW_KEY = 'traversodon:last-view';
const MAX_VIEWS = 20;

export function launchState(storage, { valid = () => true } = {}) {
  let stack = [];
  let spot = null;
  try {
    const saved = JSON.parse(storage?.getItem(LAST_VIEW_KEY) ?? 'null');
    if (Array.isArray(saved?.stack) && saved.stack.every(s => typeof s === 'string' && valid(s))) stack = saved.stack.slice(-MAX_VIEWS);
    if (stack.length && saved.spot?.search === stack.at(-1)) spot = spotOf(saved.spot);
  } catch {}
  const save = () => {
    try {
      storage?.setItem(LAST_VIEW_KEY, JSON.stringify({ stack, spot }));
    } catch {}
  };
  return {
    stack: () => stack.slice(),
    // Where the reader was in the view with this address, if it is the last one.
    spot: search => (spot && spot.search === search ? { ...spot } : null),
    // A view was shown at this depth of the app's history: it replaces the views from there on.
    show(depth, search) {
      const next = [...stack.slice(0, Math.max(0, depth)), search].slice(-MAX_VIEWS);
      if (next.join('\n') === stack.join('\n')) return;
      stack = next;
      spot = null;
      save();
    },
    exit() {
      stack = [];
      spot = null;
      save();
    },
    scrolled(search, where) {
      if (stack.at(-1) !== search) return;
      const next = spotOf({ ...where, search });
      if (JSON.stringify(next) === JSON.stringify(spot)) return;
      spot = next;
      save();
    },
  };
}

// A post's address and how far below the top of the screen it was, else how far the page was scrolled.
function spotOf(raw) {
  const y = Math.max(0, Math.round(Number(raw?.y) || 0));
  if (typeof raw?.url === 'string' && /^https?:\/\//.test(raw.url) && Number.isFinite(raw.top)) return { search: raw.search, url: raw.url, top: Math.round(raw.top), y };
  return y ? { search: raw.search, y } : null;
}

// The history entries that bring the saved views back: the start page, then each view at its depth.
export function launchEntries(stack, pathname) {
  return [
    { state: null, url: pathname },
    ...stack.map((search, depth) => ({ state: { app: true, depth }, url: `${pathname}${search}` })),
  ];
}
