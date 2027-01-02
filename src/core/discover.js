// Discovery computed in the client from what the accounts someone follows publish: the hashtags in their public posts,
// and the accounts they follow. No server collects or ranks any of it.

// Hashtags match like on Mastodon: without the #, case-insensitively, after Unicode compatibility normalization.
export const tagKey = name => String(name ?? '').trim().replace(/^#/, '').normalize('NFKC').toLowerCase();

// The hashtags of posts, counted per tag by the accounts that used it and the posts it is on.
export function createTagIndex() {
  const tags = new Map();
  const posts = new Map();

  return {
    // post: { url, author, time, tags }, where tags are the names as written.
    add(post) {
      if (posts.has(post.url)) return;
      posts.set(post.url, post);
      for (const name of post.tags) {
        const key = tagKey(name);
        if (!key) continue;
        const t = tags.get(key) ?? tags.set(key, { key, names: new Map(), posts: [] }).get(key);
        if (t.posts.includes(post)) continue;
        t.posts.push(post);
        const written = name.replace(/^#/, '');
        t.names.set(written, (t.names.get(written) ?? 0) + 1);
      }
    },
    has: (url, key) => posts.get(url)?.tags.some(name => tagKey(name) === key) ?? false,
    posts: () => posts.values(),
    // Tags of posts since a time: used by the most accounts first, then on the most posts, then most recently.
    top({ since = -Infinity, limit = Infinity } = {}) {
      const ranked = [];
      for (const t of tags.values()) {
        const recent = t.posts.filter(p => p.time >= since);
        if (!recent.length) continue;
        const name = [...t.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
        ranked.push({ key: t.key, name, accounts: new Set(recent.map(p => p.author)).size, posts: recent.length, latest: Math.max(...recent.map(p => p.time)) });
      }
      return ranked.sort((a, b) => b.accounts - a.accounts || b.posts - a.posts || b.latest - a.latest || (a.key < b.key ? -1 : 1)).slice(0, limit);
    },
    get size() {
      return posts.size;
    },
  };
}

// Accounts followed by the accounts in `lists` (each list most recent first, as Mastodon serves them), by how many of
// them follow it; among equals, the one followed most recently by any of them first. `exclude` holds accounts to leave
// out, such as the person and those they follow already.
export function rankFollows(lists, { exclude = new Set() } = {}) {
  const found = new Map();
  for (const [by, targets] of lists) {
    targets.forEach((target, i) => {
      if (exclude.has(target) || target === by) return;
      const f = found.get(target) ?? found.set(target, { actor: target, via: [], best: i }).get(target);
      if (!f.via.includes(by)) f.via.push(by);
      f.best = Math.min(f.best, i);
    });
  }
  return [...found.values()].sort((a, b) => b.via.length - a.via.length || a.best - b.best || (a.actor < b.actor ? -1 : 1));
}
