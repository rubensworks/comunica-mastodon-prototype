import { QueryEngine as BaseEngine } from '@comunica/query-sparql';
import { QueryEngine as TraversalEngine } from '@comunica/query-sparql-link-traversal';
import { createFetcher } from './fetcher.js';

const PREFIX = 'PREFIX as: <https://www.w3.org/ns/activitystreams#>\nPREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n';

export const QUERIES = {
  post: url => `${PREFIX}SELECT ?parent ?context ?content ?published WHERE {
  OPTIONAL { <${url}> as:inReplyTo ?parent }
  OPTIONAL { <${url}> as:context ?context }
  OPTIONAL { <${url}> as:content ?content FILTER(lang(?content) = "") }
  OPTIONAL { <${url}> as:published ?published }
}`,
  canonical: url => `${PREFIX}SELECT DISTINCT ?id WHERE {
  ?id as:attributedTo ?author .
  FILTER(isIRI(?id))
  OPTIONAL { ?id as:content ?content }
} ORDER BY DESC(BOUND(?content))`,
  contextOwner: ctx => `${PREFIX}SELECT ?owner WHERE { <${ctx}> as:attributedTo ?owner }`,
  contextItems: doc => `${PREFIX}SELECT DISTINCT ?item WHERE {
  { <${doc}> as:items ?item FILTER(!isBlank(?item)) }
  UNION { <${doc}> as:items/rdf:rest*/rdf:first ?item }
  UNION { <${doc}> as:first/as:items ?item FILTER(!isBlank(?item)) }
  UNION { <${doc}> as:first/as:items/rdf:rest*/rdf:first ?item }
}`,
  contextNext: doc => `${PREFIX}SELECT DISTINCT ?next WHERE {
  { <${doc}> as:next ?next }
  UNION { <${doc}> as:first/as:next ?next }
  UNION { <${doc}> as:first ?next FILTER(isIRI(?next)) }
}`,
  walk: root => `${PREFIX}SELECT ?reply ?parent ?content ?published WHERE {
  <${root}> (as:replies|as:first|as:next|as:items)+ ?reply .
  ?reply as:inReplyTo ?parent .
  OPTIONAL { ?reply as:content ?content FILTER(lang(?content) = "") }
  OPTIONAL { ?reply as:published ?published }
}`,
};

const MASTODON_STATUS = /\/statuses\/(\d+)$/;

export function authorOf(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/users\/([^/]+)\//) ?? u.pathname.match(/\/@([^/]+)\//);
    return m ? `@${decodeURIComponent(m[1])}@${u.host}` : u.host;
  } catch {
    return '';
  }
}

async function select(engine, query, sources, fetch) {
  const stream = await engine.queryBindings(query, { sources, fetch, lenient: true });
  const rows = await stream.toArray();
  return rows.map(b => Object.fromEntries([...b].map(([k, v]) => [k.value, v.value])));
}

// Runs every strategy for one thread and classifies each post by who knows about it.
export async function xray(input, opts = {}) {
  const {
    proxy = '', fetch, perHost, maxActive, timeoutMs, userAgent,
    home = null, onRequest = () => {}, onPhase = () => {}, maxWalkMs = 120000, activityPub = true,
  } = opts;
  const fetcher = createFetcher({ fetch, proxy, perHost, maxActive, timeoutMs, userAgent, onRequest });
  const statusOf = url => {
    const hits = fetcher.log.filter(e => e.url === url && e.tag !== 'origin-api' && e.tag !== 'home');
    return hits.length ? hits[hits.length - 1].status : null;
  };
  const posts = new Map();
  const post = url => {
    if (!posts.has(url)) posts.set(url, { url, host: new URL(url).host, author: authorOf(url), parent: undefined, inContext: false, inWalk: false, inOriginApi: false, inHome: false });
    return posts.get(url);
  };
  const strategies = {};
  const timed = async (name, fn) => {
    const t0 = Date.now();
    const before = fetcher.log.length;
    try {
      strategies[name] = { ...(await fn()), ms: Date.now() - t0 };
    } catch (error) {
      strategies[name] = { available: false, reason: error.message, ms: Date.now() - t0 };
    }
    const mine = fetcher.log.slice(before).filter(e => e.tag === name);
    strategies[name].requests = mine.length;
    strategies[name].hosts = new Set(mine.map(e => e.host)).size;
  };

  // 1. Find the thread's root by following inReplyTo upwards.
  const base = new BaseEngine();
  const readPost = async (url, tag) => {
    const [row = {}] = await select(base, QUERIES.post(url), [url], fetcher.forTag(tag));
    return { status: statusOf(url), ...row };
  };
  onPhase('root');
  let root = input;
  let rootInfo = { status: null };
  if (activityPub) {
    const ids = await select(base, QUERIES.canonical(input), [input], fetcher.forTag('root'));
    root = ids.find(r => r.id === input)?.id ?? ids[0]?.id ?? input;
    rootInfo = await readPost(root, 'root');
    if (rootInfo.status === null) rootInfo.status = statusOf(input);
    for (let hops = 0; rootInfo.parent && hops < 25; hops++) {
      const up = await readPost(rootInfo.parent, 'root');
      if (up.status !== 200) break;
      root = rootInfo.parent;
      rootInfo = up;
    }
  } else {
    root = await rootViaOriginApi(input, fetcher.forTag('root', { direct: true }));
  }
  const rootPost = post(root);
  rootPost.parent = null;
  rootPost.content = rootInfo.content;
  rootPost.published = rootInfo.published;

  // 2. The context owner's list (FEP-7888 / FEP-f228), read with Comunica base.
  const noAp = { available: false, reason: 'Needs ActivityPub access: set a proxy' };
  onPhase('context');
  await timed('context', async () => {
    if (!activityPub) return noAp;
    if (!rootInfo.context) return { available: false, reason: rootInfo.status === 200 ? 'Root post has no context collection' : `Root post answered HTTP ${rootInfo.status}` };
    const tag = fetcher.forTag('context');
    const [owner] = await select(base, QUERIES.contextOwner(rootInfo.context), [rootInfo.context], tag);
    const todo = [rootInfo.context];
    const seen = new Set();
    let count = 0;
    while (todo.length && seen.size < 30) {
      const doc = todo.shift();
      if (seen.has(doc)) continue;
      seen.add(doc);
      for (const { item } of await select(base, QUERIES.contextItems(doc), [doc], tag)) {
        if (!/^https?:/.test(item)) continue;
        post(item).inContext = true;
        count++;
      }
      for (const { next } of await select(base, QUERIES.contextNext(doc), [doc], tag)) {
        if (/^https?:/.test(next) && !seen.has(next)) todo.push(next);
      }
    }
    if (statusOf(rootInfo.context) !== 200) return { available: false, reason: `Context collection answered HTTP ${statusOf(rootInfo.context)}` };
    return { available: true, url: rootInfo.context, owner: owner?.owner ?? null, count: count - (posts.get(root)?.inContext ? 1 : 0) };
  });

  // 3. Walk the replies collections from the root, with Comunica link traversal.
  onPhase('walk');
  await timed('walk', async () => {
    if (!activityPub) return noAp;
    if (rootInfo.status !== 200) return { available: false, reason: `Root post answered HTTP ${rootInfo.status}` };
    const traversal = new TraversalEngine();
    const stream = await traversal.queryBindings(QUERIES.walk(root), { sources: [root], fetch: fetcher.forTag('walk'), lenient: true });
    const rows = [];
    await new Promise(resolve => {
      const timer = setTimeout(() => { stream.destroy(); resolve(); }, maxWalkMs);
      stream.on('data', b => rows.push(Object.fromEntries([...b].map(([k, v]) => [k.value, v.value]))));
      stream.on('end', () => { clearTimeout(timer); resolve(); });
      stream.on('error', () => { clearTimeout(timer); resolve(); });
    });
    for (const row of rows) {
      const p = post(row.reply);
      p.inWalk = true;
      p.parent ??= row.parent;
      p.content ??= row.content;
      p.published ??= row.published;
    }
    return { available: true, count: [...posts.values()].filter(p => p.inWalk).length };
  });

  // 4. The origin server's Mastodon API: not ActivityPub, but a useful reference.
  onPhase('origin-api');
  await timed('origin-api', async () => {
    const id = root.match(MASTODON_STATUS)?.[1];
    if (!id) return { available: false, reason: 'Root is not a Mastodon-style status URL' };
    const res = await fetcher.forTag('origin-api', { direct: true })(`${new URL(root).origin}/api/v1/statuses/${id}/context`, { headers: { accept: 'application/json' } });
    if (!res.ok) return { available: false, reason: `Origin API answered HTTP ${res.status}` };
    const { descendants = [] } = await res.json();
    const byId = new Map([[id, root], ...descendants.map(s => [s.id, s.uri])]);
    for (const s of descendants) {
      const p = post(s.uri);
      p.inOriginApi = true;
      if (p.parent === undefined && byId.has(s.in_reply_to_id)) p.parent = byId.get(s.in_reply_to_id);
      p.apiContent ??= s.content;
      p.published ??= s.created_at;
      if (s.account?.acct) p.author = `@${s.account.acct.includes('@') ? s.account.acct : `${s.account.acct}@${new URL(root).host}`}`;
    }
    return { available: true, count: descendants.length };
  });

  // 5. Optional: the signed-in user's home server, which fetches with signed requests.
  if (home) {
    onPhase('home');
    await timed('home', async () => {
      const homeFetch = fetcher.forTag('home', { direct: true });
      const api = (path, init = {}) => homeFetch(`${home.origin}${path}`, { ...init, headers: { authorization: `Bearer ${home.token}`, accept: 'application/json', ...init.headers } });
      const found = await api(`/api/v2/search?type=statuses&resolve=true&limit=1&q=${encodeURIComponent(root)}`);
      if (!found.ok) return { available: false, reason: `Search answered HTTP ${found.status}` };
      const [status] = (await found.json()).statuses ?? [];
      if (!status) return { available: false, reason: 'Your server could not resolve the root post' };
      const ctx = await api(`/api/v1/statuses/${status.id}/context`);
      if (!ctx.ok) return { available: false, reason: `Context answered HTTP ${ctx.status}` };
      const { descendants = [] } = await ctx.json();
      const byId = new Map([[status.id, root], ...descendants.map(s => [s.id, s.uri])]);
      for (const s of descendants) {
        const p = post(s.uri);
        p.inHome = true;
        if (p.parent === undefined && byId.has(s.in_reply_to_id)) p.parent = byId.get(s.in_reply_to_id);
        p.homeContent ??= s.content;
        p.published ??= s.created_at;
      }
      return { available: true, origin: home.origin, count: descendants.length, asyncRefresh: ctx.headers.get('mastodon-async-refresh') };
    });
  }

  // 6. Probe posts that no ActivityPub strategy fetched, so we know why the walk missed them.
  onPhase('probe');
  const unprobed = activityPub ? [...posts.values()].filter(p => p.url !== root && statusOf(p.url) === null) : [];
  await Promise.all(unprobed.map(async p => {
    const info = await readPost(p.url, 'probe').catch(() => ({ status: statusOf(p.url) }));
    if (p.parent === undefined && info.parent) p.parent = info.parent;
    p.content ??= info.content;
  }));

  return assemble({ input, root, rootInfo, posts, strategies, log: fetcher.log, statusOf, activityPub });
}

// Without ActivityPub access, a Mastodon post's REST API still reveals its thread's root.
async function rootViaOriginApi(input, fetch) {
  const u = new URL(input);
  const id = u.pathname.match(/\/(\d+)\/?$/)?.[1];
  if (!id) throw new Error('Without a proxy, only Mastodon post links are supported');
  const res = await fetch(`${u.origin}/api/v1/statuses/${id}/context`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${u.host} answered HTTP ${res.status} for this post`);
  const { ancestors = [] } = await res.json();
  if (ancestors.length) return ancestors[0].uri;
  const self = await fetch(`${u.origin}/api/v1/statuses/${id}`, { headers: { accept: 'application/json' } });
  if (!self.ok) throw new Error(`${u.host} answered HTTP ${self.status} for this post`);
  return (await self.json()).uri;
}

function assemble({ input, root, rootInfo, posts, strategies, log, statusOf, activityPub }) {
  const list = [...posts.values()];
  for (const p of list) {
    p.status = p.url === root ? rootInfo.status : statusOf(p.url);
    if (p.parent && !posts.has(p.parent)) p.parent = undefined;
  }
  const depthOf = (p, guard = 0) => (p.parent == null || guard > 50 ? 0 : 1 + depthOf(posts.get(p.parent), guard + 1));
  for (const p of list) p.depth = p.parent === undefined ? null : depthOf(p);
  const rootReadable = rootInfo.status === 200;
  for (const p of list) if (p.url === root) p.reason = 'root';
  for (const p of list) if (p.url !== root) p.reason = activityPub ? reasonFor(p, q => posts.get(q.parent), rootReadable) : 'unchecked';
  const replies = list.filter(p => p.url !== root);
  return {
    input,
    root,
    rootHost: new URL(root).host,
    rootStatus: rootInfo.status,
    activityPub,
    strategies,
    replies: replies.length,
    posts: order(list, root),
    log,
  };
}

// Why did (or didn't) the anonymous replies walk find this post? Works on live and recorded posts.
export function reasonFor(p, parentOf, rootReadable) {
  if (p.inWalk) return 'walk';
  if (p.status === 401 || p.status === 403) return 'signed-fetch';
  if (p.status === 404 || p.status === 410) return 'gone';
  if (p.status === -1 || p.status >= 500) return 'error';
  if (!rootReadable) return 'parent-unreachable';
  if (p.parent === undefined || p.parent === null && p.depth !== 0) return 'unknown';
  for (let a = parentOf(p), i = 0; a && a.reason !== 'root' && a.parent !== -1 && i < 50; a = parentOf(a), i++) {
    if (!a.inWalk) return 'parent-unreachable';
  }
  return 'not-listed';
}

// Depth-first order from the root; posts whose parent is unknown go last.
function order(list, root) {
  const kids = new Map();
  for (const p of list) if (p.parent) (kids.get(p.parent) ?? kids.set(p.parent, []).get(p.parent)).push(p);
  for (const arr of kids.values()) arr.sort((a, b) => String(a.published ?? '').localeCompare(String(b.published ?? '')));
  const out = [];
  const seen = new Set();
  const visit = p => {
    if (seen.has(p.url)) return;
    seen.add(p.url);
    out.push(p);
    for (const k of kids.get(p.url) ?? []) visit(k);
  };
  const r = list.find(p => p.url === root);
  if (r) visit(r);
  for (const p of out) p.placed = true;
  for (const p of list) if (!seen.has(p.url) && p.parent === undefined) visit(p);
  for (const p of list) if (!seen.has(p.url)) visit(p);
  return out;
}

export const REASONS = {
  walk: 'Found by the replies walk',
  'signed-fetch': 'Server requires signed requests',
  'parent-unreachable': 'An ancestor was unreachable',
  gone: 'Deleted',
  error: 'Server error or timeout',
  'not-listed': 'Not listed by its parent\u2019s server',
  unknown: 'Position unknown',
  unchecked: 'Not checked without a proxy',
  root: 'Root post',
};
