// Merges outboxes that are read page by page, each newest first, into one timeline.
// An item is final once no outbox can still hold a newer unread item; older items wait for more pages.
export function createTimeline() {
  const sources = new Map();
  const items = new Map();
  const time = item => Date.parse(item.published) || 0;

  function horizon() {
    let h = -Infinity;
    for (const s of sources.values()) if (s.more) h = Math.max(h, s.oldest);
    return h;
  }

  return {
    // One page of a source; an object that several sources share, such as a boosted post, is kept at its newest.
    add(source, page, more) {
      const s = sources.get(source) ?? { oldest: Infinity };
      for (const item of page) {
        const t = time(item);
        s.oldest = Math.min(s.oldest, t);
        const had = items.get(item.object);
        if (!had || had.time < t) items.set(item.object, { ...item, source, time: t });
      }
      s.more = more;
      sources.set(source, s);
    },
    // Final items, plus those `keep` holds on to although an unread page could now precede them.
    visible(keep = () => false) {
      const h = horizon();
      return [...items.values()].filter(i => i.time >= h || keep(i))
        .sort((a, b) => b.time - a.time || (a.object < b.object ? -1 : 1));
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
