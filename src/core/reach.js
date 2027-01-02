import { QueryEngine as BaseEngine } from '@comunica/query-sparql';
import { QueryEngine as TraversalEngine } from '@comunica/query-sparql-link-traversal';
import { createFetcher, QUERY_CONTEXT, oneAtATimePerSource } from './fetcher.js';
import { reasonFor } from './reasons.js';

export { reasonFor, REASONS } from './reasons.js';

const PREFIX = 'PREFIX as: <https://www.w3.org/ns/activitystreams#>\nPREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n';

export const QUERIES = {
  post: url => `${PREFIX}SELECT ?parent ?context ?replies ?content ?published WHERE {
  OPTIONAL { <${url}> as:inReplyTo ?parent }
  OPTIONAL { <${url}> as:replies ?replies }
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
  // The path steers the traversal; the other patterns return each reply as soon as its document arrives.
  // Joining them instead would hold every result back until the traversal ends.
  walk: root => `${PREFIX}SELECT * WHERE {
  { <${root}> (as:replies|as:first|as:next|as:items|rdf:rest|rdf:first)+ ?node }
  UNION { ?reply as:inReplyTo ?parent }
  UNION { ?reply as:content ?content FILTER(lang(?content) = "") }
  UNION { ?reply as:published ?published }
}`,
};

const MASTODON_STATUS = /\/(?:statuses|@[^/]+)\/(\d+)$/;

export function authorOf(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^\/users\/([^/]+)\//) ?? u.pathname.match(/^\/@([^/]+)\//);
    return m ? `@${decodeURIComponent(m[1])}@${u.host}` : u.host;
  } catch {
    return '';
  }
}

async function select(engine, query, sources, fetch) {
  const stream = await engine.queryBindings(query, { ...QUERY_CONTEXT, sources, fetch });
  const rows = await stream.toArray();
  return rows.map(b => Object.fromEntries([...b].map(([k, v]) => [k.value, v.value])));
}

// Runs every strategy for one thread and classifies each post by who knows about it.
export async function reachability(input, opts = {}) {
  const thread = await walkThread(input, opts);
  return thread.compare();
}

// Finds the thread's root and walks its replies; compare() then runs the other strategies on the result.
export async function walkThread(input, opts = {}) {
  const {
    proxy = '', fetch, perHost, maxActive, timeoutMs, userAgent,
    home = null, onRequest = () => {}, onPhase = () => {}, onRoot = () => {}, onPost = () => {}, onReply = () => {}, maxWalkMs = 120000,
    useContext = false, signal, slowMs = 5000,
  } = opts;
  const fetcher = opts.fetcher ?? createFetcher({ fetch, proxy, perHost, maxActive, timeoutMs, userAgent, onRequest, signal });
  let enter = name => {
    signal?.throwIfAborted();
    onPhase(name);
  };
  let tagged = (tag, options = {}) => fetcher.forTag(tag, { ...options, signal });
  const track = opts.onQuery ?? (() => () => {});
  const ask = async (label, query, sources, fetch) => {
    const done = track(label, query, sources);
    let rows = [];
    try {
      rows = await serial(sources.join(' '), () => select(base, query, sources, fetch));
      return rows;
    } finally {
      done(rows.length);
    }
  };
  // Settles with the work, or once the only requests it still waits for have each been on their way for slowMs. A slow
  // server then does not hold up the thread, and what it sends later still arrives through the callbacks.
  const unlessSlow = (work, tag) => new Promise((resolve, reject) => {
    const check = setInterval(() => {
      const { queued, active } = fetcher.busy(tag);
      if (!queued && active.length && active.every(r => Date.now() - r.since >= slowMs)) done(true);
    }, Math.min(250, slowMs));
    const done = early => {
      clearInterval(check);
      resolve(early);
    };
    work.then(() => done(false), error => {
      clearInterval(check);
      reject(error);
    });
  });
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
    const mine = fetcher.log.slice(before).filter(e => e.tag === name && !e.cached && !e.refused);
    strategies[name].requests = mine.length;
    strategies[name].hosts = new Set(mine.map(e => e.host)).size;
  };

  // 1. Find the thread's root by following inReplyTo upwards.
  const base = new BaseEngine();
  const serial = oneAtATimePerSource();
  const readPost = async (url, tag) => {
    const [row = {}] = await ask('Read post', QUERIES.post(url), [url], tagged(tag));
    return { status: statusOf(url), ...row };
  };
  enter('root');
  const chain = [];
  let rootApi = null;
  const ids = await ask('Find the post', QUERIES.canonical(input), [input], tagged('root'));
  let root = ids.find(r => r.id === input)?.id ?? ids[0]?.id ?? input;
  let focus = root;
  let rootInfo = await readPost(root, 'root');
  if (rootInfo.status === null) rootInfo.status = statusOf(input);
  let blocked = rootInfo.status !== 200;
  const openedInfo = rootInfo;
  for (let hops = 0; rootInfo.parent && hops < 25; hops++) {
    const up = await readPost(rootInfo.parent, 'root');
    if (up.status !== 200) {
      blocked = true;
      break;
    }
    chain.push([root, rootInfo]);
    root = rootInfo.parent;
    rootInfo = up;
  }
  // A server that requires signed requests hides the way up, but its Mastodon API may still name the root.
  let openedApi = null;
  if (blocked) {
    const api = await viaOriginApi(input, tagged('root', { direct: true }), { self: openedInfo.status !== 200 }).catch(() => null);
    rootApi = api?.root ?? null;
    openedApi = api?.self ? api : null;
    if (rootApi && rootApi.uri !== root) {
      root = rootApi.uri;
      rootInfo = await readPost(root, 'root');
    }
  }
  const rootPost = post(root);
  rootPost.parent = null;
  rootPost.content = rootInfo.content;
  rootPost.published = rootInfo.published;
  if (rootApi?.uri === root) {
    rootPost.apiContent = rootApi.content;
    rootPost.author = acctOf(rootApi, root) ?? rootPost.author;
  }
  rootPost.context = rootInfo.context ?? null;
  rootPost.hasReplies = !!rootInfo.replies;
  // The opened post, also when the way up is refused: then its own document, or else its server's Mastodon API, tells it.
  if (!chain.length && openedInfo.status !== 200) focus = openedApi?.self.uri ?? root;
  onRoot(rootPost, rootInfo.status, focus);
  for (const [url, info] of chain) {
    const p = post(url);
    p.parent = info.parent;
    p.content = info.content;
    p.published = info.published;
    p.readable = true;
    onPost(p);
  }
  if (focus !== root && !chain.length) {
    const p = post(focus);
    if (openedInfo.status === 200) {
      Object.assign(p, { parent: openedInfo.parent, content: openedInfo.content, published: openedInfo.published, readable: true });
    } else {
      Object.assign(p, { parent: openedApi.parent ?? undefined, apiContent: openedApi.self.content, published: openedApi.self.created_at, readable: false });
      p.author = acctOf(openedApi.self, root) ?? p.author;
    }
    onPost(p);
  }

  // Comunica link traversal over the replies collections from the root, reporting replies as they arrive.
  const runWalk = async walkSignal => {
    if (rootInfo.status !== 200) return { available: false, reason: `Root post answered HTTP ${rootInfo.status}` };
    const t0 = Date.now();
    const traversal = new TraversalEngine();
    const walkDone = track('Reply walk (link traversal)', QUERIES.walk(root), [root], { traversal: true });
    let rows = 0;
    const stream = await traversal.queryBindings(QUERIES.walk(root), { ...QUERY_CONTEXT, sources: [root], fetch: tagged('walk') });
    // A reply counts once its inReplyTo arrives; content and published may come just before or after it.
    const pending = new Map();
    const onRow = b => {
      rows++;
      const row = Object.fromEntries([...b].map(([k, v]) => [k.value, v.value]));
      if (!row.reply || row.reply === root) return;
      const known = posts.get(row.reply)?.inWalk ? posts.get(row.reply) : (pending.get(row.reply) ?? pending.set(row.reply, {}).get(row.reply));
      if (row.content !== undefined) known.content ??= row.content;
      if (row.published !== undefined) known.published ??= row.published;
      if (row.parent !== undefined && !known.inWalk) {
        const p = Object.assign(post(row.reply), { inWalk: true, walkMs: Date.now() - t0 });
        p.parent ??= row.parent;
        p.content ??= known.content;
        p.published ??= known.published;
        pending.delete(row.reply);
        onReply(p);
      } else if (known.inWalk) {
        onReply(known);
      }
    };
    const early = await unlessSlow(new Promise(resolve => {
      const stop = () => { clearTimeout(timer); stream.destroy(); resolve(); };
      const timer = setTimeout(stop, maxWalkMs);
      walkSignal?.addEventListener('abort', stop, { once: true });
      stream.on('data', onRow);
      stream.on('end', () => { clearTimeout(timer); resolve(); });
      stream.on('error', () => { clearTimeout(timer); resolve(); });
    }), 'walk');
    walkDone(rows);
    return { available: true, count: [...posts.values()].filter(p => p.inWalk).length, early };
  };

  // The root server's own list of the thread (FEP-7888 context collection), read with Comunica base.
  const readList = async label => {
    const tag = tagged('context');
    const [owner] = await ask(`${label}: owner`, QUERIES.contextOwner(rootInfo.context), [rootInfo.context], tag);
    const todo = [rootInfo.context];
    const seen = new Set();
    let count = 0;
    while (todo.length && seen.size < 30) {
      const doc = todo.shift();
      if (seen.has(doc)) continue;
      seen.add(doc);
      for (const { item } of await ask(label, QUERIES.contextItems(doc), [doc], tag)) {
        if (!/^https?:/.test(item)) continue;
        post(item).inContext = true;
        count++;
      }
      for (const { next } of await ask(label, QUERIES.contextNext(doc), [doc], tag)) {
        if (/^https?:/.test(next) && !seen.has(next)) todo.push(next);
      }
    }
    if (statusOf(rootInfo.context) !== 200) return { available: false, reason: `Context collection answered HTTP ${statusOf(rootInfo.context)}` };
    return { available: true, url: rootInfo.context, owner: owner?.owner ?? null, count: count - (posts.get(root)?.inContext ? 1 : 0) };
  };

  // 2. With useContext, start from the root server's list when it has one, and read each listed post from its own server.
  let listed = false;
  if (useContext && rootInfo.status === 200 && rootInfo.context) {
    enter('list');
    const t0 = Date.now();
    await timed('context', () => readList('Server\u2019s thread list'));
    listed = strategies.context.available;
    if (listed) {
      const known = new Set([root, ...chain.map(([url]) => url), ...(posts.get(focus)?.readable ? [focus] : [])]);
      const todo = [...posts.values()].filter(p => p.inContext && !known.has(p.url));
      await timed('listed', async () => {
        await unlessSlow(Promise.all(todo.map(async p => {
          const info = await readPost(p.url, 'listed').catch(() => ({ status: statusOf(p.url) }));
          if (signal?.aborted) return;
          p.listMs = Date.now() - t0;
          p.readable = info.status === 200;
          p.listStatus = info.status;
          if (p.parent === undefined && info.parent) p.parent = info.parent;
          p.content ??= info.content;
          p.published ??= info.published;
          onReply(p);
        })), 'listed');
        return { available: true, count: todo.filter(p => p.readable).length, unreadable: todo.filter(p => p.readable === false).length, slow: todo.filter(p => p.readable === undefined).length };
      });
    }
  }

  // 3. Otherwise walk the replies collections.
  if (listed) {
    strategies.walk = { available: false, skipped: true, reason: 'Started from the server\u2019s thread list' };
  } else {
    enter('walk');
    await timed('walk', () => runWalk(signal));
  }

  // The other strategies, on demand; they can run with their own signal and home server.
  const compare = async (more = {}) => {
    const { home: compareHome = home, signal: compareSignal = signal, onPhase: comparePhase = onPhase } = more;
    enter = name => {
      compareSignal?.throwIfAborted();
      comparePhase(name);
    };
    tagged = (tag, options = {}) => fetcher.forTag(tag, { ...options, signal: compareSignal });
    if (strategies.walk?.skipped) {
      enter('walk');
      await timed('walk', () => runWalk(compareSignal));
    }
    // 4. The context owner's list (FEP-7888 / FEP-f228), unless the thread started from it.
    enter('context');
    if (!strategies.context) await timed('context', async () => {
      if (!rootInfo.context) return { available: false, reason: rootInfo.status === 200 ? 'Root post has no context collection' : `Root post answered HTTP ${rootInfo.status}` };
      return readList('Reachability: server\u2019s list');
    });

    // 5. The origin server's Mastodon API: not ActivityPub, but a useful reference.
    enter('origin-api');
    await timed('origin-api', async () => {
      const id = root.match(MASTODON_STATUS)?.[1];
      if (!id) return { available: false, reason: 'Root is not a Mastodon-style status URL' };
      const res = await tagged('origin-api', { direct: true })(`${new URL(root).origin}/api/v1/statuses/${id}/context`, { headers: { accept: 'application/json' } });
      if (!res.ok) return { available: false, reason: `Origin API answered HTTP ${res.status}` };
      const { descendants = [] } = await res.json();
      const byId = new Map([[id, root], ...descendants.map(s => [s.id, s.uri])]);
      for (const s of descendants) {
        const p = post(s.uri);
        p.inOriginApi = true;
        if (p.parent === undefined && byId.has(s.in_reply_to_id)) p.parent = byId.get(s.in_reply_to_id);
        p.apiContent ??= s.content;
        p.published ??= s.created_at;
        p.author = acctOf(s, root) ?? p.author;
      }
      return { available: true, count: descendants.length };
    });

    // 6. Optional: the signed-in user's home server, which fetches with signed requests.
    if (compareHome) {
      enter('home');
      await timed('home', async () => {
        const homeFetch = tagged('home', { direct: true });
        const api = (path, init = {}) => homeFetch(`${compareHome.origin}${path}`, { ...init, headers: { authorization: `Bearer ${compareHome.token}`, accept: 'application/json', ...init.headers } });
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
        return { available: true, origin: compareHome.origin, count: descendants.length, asyncRefresh: ctx.headers.get('mastodon-async-refresh') };
      });
    }

    // 7. Probe posts that no ActivityPub strategy fetched, so we know why the walk missed them.
    enter('probe');
    const unprobed = [...posts.values()].filter(p => p.url !== root && statusOf(p.url) === null);
    await Promise.all(unprobed.map(async p => {
      const info = await readPost(p.url, 'probe').catch(() => ({ status: statusOf(p.url) }));
      if (p.parent === undefined && info.parent) p.parent = info.parent;
      p.content ??= info.content;
    }));

    compareSignal?.throwIfAborted();
    return assemble({ input, root, rootInfo, posts, strategies, log: fetcher.log, statusOf });
  };

  return { root, focus, rootPost, rootStatus: rootInfo.status, posts, strategies, fetcher, compare };
}

const acctOf = (status, root) => {
  const acct = status.account?.acct;
  return acct ? `@${acct.includes('@') ? acct : `${acct}@${new URL(root).host}`}` : null;
};

// Without ActivityPub access, a Mastodon post's REST API still reveals its thread's root, and with `self` the post itself.
async function viaOriginApi(input, fetch, { self: withSelf = false } = {}) {
  const u = new URL(input);
  const id = u.pathname.match(/\/(\d+)\/?$/)?.[1];
  if (!id) throw new Error('Not a Mastodon post link');
  const res = await fetch(`${u.origin}/api/v1/statuses/${id}/context`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${u.host} answered HTTP ${res.status} for this post`);
  const { ancestors = [] } = await res.json();
  if (ancestors.length && !withSelf) return { root: ancestors[0] };
  const answer = await fetch(`${u.origin}/api/v1/statuses/${id}`, { headers: { accept: 'application/json' } });
  if (!answer.ok) {
    if (ancestors.length) return { root: ancestors[0] };
    throw new Error(`${u.host} answered HTTP ${answer.status} for this post`);
  }
  const self = await answer.json();
  return { root: ancestors[0] ?? self, self, parent: ancestors.at(-1)?.uri };
}

function assemble({ input, root, rootInfo, posts, strategies, log, statusOf }) {
  const list = [...posts.values()];
  for (const p of list) {
    p.status = p.url === root ? rootInfo.status : statusOf(p.url);
    if (p.parent && !posts.has(p.parent)) p.parent = undefined;
  }
  const depthOf = (p, guard = 0) => (p.parent == null || guard > 50 ? 0 : 1 + depthOf(posts.get(p.parent), guard + 1));
  for (const p of list) p.depth = p.parent === undefined ? null : depthOf(p);
  const rootReadable = rootInfo.status === 200;
  for (const p of list) if (p.url === root) p.reason = 'root';
  for (const p of list) if (p.url !== root) p.reason = reasonFor(p, q => posts.get(q.parent), rootReadable);
  const replies = list.filter(p => p.url !== root);
  return {
    input,
    root,
    rootHost: new URL(root).host,
    rootStatus: rootInfo.status,
    strategies,
    replies: replies.length,
    posts: order(list, root),
    log,
  };
}

// Why did (or didn't) the anonymous replies walk find this post? Works on live and recorded posts.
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
