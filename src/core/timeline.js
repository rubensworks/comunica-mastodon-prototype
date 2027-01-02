// Merges outboxes that are read page by page, each newest first, into one timeline.
// An item is final once no outbox can still hold a newer unread item; older items wait for more pages.
export function createTimeline() {
  const sources = new Map();
  const items = new Map();
  // For each boosted object, the sources that boosted it, with the date of their newest boost.
  const boosts = new Map();
  const time = item => Date.parse(item.published) || 0;

  function horizon() {
    let h = -Infinity;
    for (const s of sources.values()) if (s.more) h = Math.max(h, s.oldest);
    return h;
  }

  // Returns how many of the page's items the source did not have yet.
  function put(source, page) {
    const s = sources.get(source) ?? { oldest: Infinity, ids: new Set(), objects: new Map(), more: false };
    let added = 0;
    for (const item of page) {
      const t = time(item);
      s.oldest = Math.min(s.oldest, t);
      const id = item.id ?? item.object;
      if (!s.ids.has(id)) {
        s.ids.add(id);
        added++;
      }
      const entry = { ...item, source, time: t };
      if (!(s.objects.get(item.object)?.time >= t)) s.objects.set(item.object, entry);
      if (!(items.get(item.object)?.time >= t)) items.set(item.object, entry);
      if (item.boost) {
        const by = boosts.get(item.object) ?? boosts.set(item.object, new Map()).get(item.object);
        if (!(by.get(source) >= t)) by.set(source, t);
      }
    }
    sources.set(source, s);
    return { s, added };
  }

  return {
    // One page of a source; an object that several sources share, such as a boosted post, is kept at its newest.
    add(source, page, more) {
      const { s, added } = put(source, page);
      s.more = more;
      return added;
    },
    // The first page of a source read again: new items go on top, and the pages still to read stay as they were.
    refresh(source, page) {
      return put(source, page).added;
    },
    // Drops a source; an object that other sources also hold stays, at the newest of theirs.
    remove(source) {
      const s = sources.get(source);
      if (!s) return;
      sources.delete(source);
      for (const object of s.objects.keys()) {
        boosts.get(object)?.delete(source);
        if (items.get(object)?.source !== source) continue;
        let best = null;
        for (const other of sources.values()) {
          const item = other.objects.get(object);
          if (item && !(best?.time >= item.time)) best = item;
        }
        if (best) items.set(object, best);
        else items.delete(object);
      }
    },
    // Final items, plus those `keep` holds on to although an unread page could now precede them.
    visible(keep = () => false) {
      const h = horizon();
      return [...items.values()].filter(i => i.time >= h || keep(i))
        .sort((a, b) => b.time - a.time || (a.object < b.object ? -1 : 1));
    },
    // The sources that boosted an object, newest boost first.
    boosters(object) {
      return [...boosts.get(object) ?? []].sort((a, b) => b[1] - a[1]).map(([source]) => source);
    },
    // The source whose next page moves the horizon, if any.
    limiting() {
      let best = null;
      for (const [id, s] of sources) if (s.more && (best === null || s.oldest > sources.get(best).oldest)) best = id;
      return best;
    },
    get size() {
      return items.size;
    },
  };
}
