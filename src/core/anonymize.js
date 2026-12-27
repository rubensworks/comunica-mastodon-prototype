// Recorded threads keep only server names and thread structure: no usernames, URLs or content.
export function anonymize(result, extra = {}) {
  const index = new Map(result.posts.map((p, i) => [p.url, i]));
  return {
    rootHost: result.rootHost,
    rootStatus: result.rootStatus,
    replies: result.replies,
    ...extra,
    strategies: Object.fromEntries(Object.entries(result.strategies).map(([k, s]) => [k, {
      available: s.available, count: s.count ?? null, requests: s.requests, hosts: s.hosts, ms: s.ms, reason: s.available ? undefined : s.reason,
    }])),
    posts: result.posts.map(p => ({
      host: p.host,
      parent: p.parent == null ? (p.parent === null ? -1 : null) : index.get(p.parent),
      depth: p.depth,
      placed: !!p.placed,
      status: p.status,
      reason: p.reason,
      inContext: p.inContext,
      inWalk: p.inWalk,
      inOriginApi: p.inOriginApi,
    })),
  };
}

// Small servers can identify a single person, so only well-known servers keep their name.
export function pseudonymizeHosts(data, keep) {
  const names = new Map();
  const name = host => {
    if (keep.has(host)) return host;
    if (!names.has(host)) names.set(host, `server ${names.size + 1}`);
    return names.get(host);
  };
  for (const t of data.threads) {
    t.rootHost = name(t.rootHost);
    for (const p of t.posts) p.host = name(p.host);
  }
  return data;
}
