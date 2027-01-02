// Everything the client shows is read here: Comunica queries over ActivityPub documents, through one cached fetcher.
import { QueryEngine } from '@comunica/query-sparql';
import { createFetcher, QUERY_CONTEXT, AP_ACCEPT, oneAtATimePerSource, isBundledContext } from '../core/fetcher.js';
import { walkThread } from '../core/reach.js';
import { serverGate } from '../core/server-gate.js';
import { accountMemory, keptInfo } from '../core/account-memory.js';
import { tracedFetcher } from '../core/trace.js';

const PREFIX = `PREFIX as: <https://www.w3.org/ns/activitystreams#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX schema: <http://schema.org#>
PREFIX wf: <https://purl.archive.org/socialweb/webfinger#>
PREFIX toot: <http://joinmastodon.org/ns#>
`;

export const Q = {
  actor: `${PREFIX}SELECT * WHERE {
  ?actor as:preferredUsername ?username .
  OPTIONAL { ?actor as:name ?name }
  OPTIONAL { ?actor as:summary ?summary FILTER(lang(?summary) = "") }
  OPTIONAL { ?actor as:icon ?i . ?i as:url ?icon }
  OPTIONAL { ?actor as:image ?h . ?h as:url ?header }
  OPTIONAL { ?actor as:outbox ?outbox }
  OPTIONAL { ?actor as:followers ?followers }
  OPTIONAL { ?actor as:following ?following }
  OPTIONAL { ?actor as:url ?url }
  OPTIONAL { ?actor as:published ?published }
  OPTIONAL { ?actor wf:webfinger ?webfinger }
  OPTIONAL { ?actor toot:discoverable ?discoverable }
  OPTIONAL { ?actor as:movedTo ?movedTo }
}`,
  fields: `${PREFIX}SELECT ?name ?value WHERE {
  ?actor as:preferredUsername ?username ; as:attachment ?field .
  ?field a schema:PropertyValue ; as:name ?name ; schema:value ?value .
}`,
  collection: doc => `${PREFIX}SELECT ?first ?total WHERE {
  OPTIONAL { <${doc}> as:first ?first }
  OPTIONAL { <${doc}> as:totalItems ?total }
}`,
  total: doc => `${PREFIX}SELECT ?total WHERE { <${doc}> as:totalItems ?total }`,
  // The members of a collection or page, inline or in an embedded first page, and where the next ones are.
  members: doc => `${PREFIX}SELECT ?member ?first ?next ?total WHERE {
  { <${doc}> as:items/rdf:rest*/rdf:first ?member } UNION { <${doc}> as:items ?member }
  UNION { <${doc}> as:first/as:items/rdf:rest*/rdf:first ?member } UNION { <${doc}> as:first/as:items ?member }
  UNION { <${doc}> as:first ?first FILTER(isIRI(?first)) }
  UNION { <${doc}> as:next ?next } UNION { <${doc}> as:first/as:next ?next }
  UNION { <${doc}> as:totalItems ?total }
}`,
  // The members of a collection or page, inline or in an embedded first page, with the actor, types and date of each,
  // and where the next ones are. An empty orderedItems is rdf:nil, which is no member.
  items: collection => `${PREFIX}SELECT ?member ?actor ?type ?published ?first ?next ?total WHERE {
  {
    { <${collection}> as:items/rdf:rest*/rdf:first ?member } UNION { <${collection}> as:items ?member }
    UNION { <${collection}> as:first/as:items/rdf:rest*/rdf:first ?member } UNION { <${collection}> as:first/as:items ?member }
    FILTER(isIRI(?member) && ?member != rdf:nil)
    OPTIONAL { ?member as:actor ?actor FILTER(isIRI(?actor)) }
    OPTIONAL { ?member a ?type }
    OPTIONAL { ?member as:published ?published }
  }
  UNION { <${collection}> as:first ?first FILTER(isIRI(?first)) }
  UNION { <${collection}> as:next ?next } UNION { <${collection}> as:first/as:next ?next }
  UNION { <${collection}> as:totalItems ?total }
}`,
  // The actor of an activity, or the types of the document if it is an actor itself.
  activityActor: (url, base) => `${PREFIX}SELECT ?actor ?type WHERE { { <${url}> as:actor ?actor FILTER(isIRI(?actor)) } UNION { <${base}> a ?type } }`,
  page: doc => `${PREFIX}SELECT ?activity ?type ?object ?published ?next WHERE {
  {
    { <${doc}> as:items/rdf:rest*/rdf:first ?activity } UNION { <${doc}> as:items ?activity FILTER(isIRI(?activity)) }
    ?activity a ?type ; as:object ?object .
    OPTIONAL { ?activity as:published ?published }
  } UNION { <${doc}> as:next ?next }
}`,
  // The hashtags of the public posts in a document. Unlisted posts and posts for followers are left out, as Mastodon
  // leaves them out of its hashtag timelines; names that start with # are hashtags whatever their type says.
  hashtags: doc => `${PREFIX}SELECT ?note ?name WHERE {
  ?note as:to as:Public ; as:tag ?tag .
  ?tag as:name ?name .
  FILTER(STRSTARTS(STR(?name), "#"))
}`,
  // Every post in a document, with its attachments; the two halves avoid multiplying rows.
  notes: doc => `${PREFIX}SELECT * WHERE {
  {
    ?note as:attributedTo ?author ; as:published ?published .
    FILTER(isIRI(?note) && isIRI(?author))
    OPTIONAL { ?note as:content ?content FILTER(lang(?content) = "") }
    OPTIONAL { ?note as:summary ?cw FILTER(lang(?cw) = "") }
    OPTIONAL { ?note as:sensitive ?sensitive }
    OPTIONAL { ?note as:inReplyTo ?parent }
    OPTIONAL { ?note as:url ?url FILTER(isIRI(?url)) }
    OPTIONAL { ?note as:likes ?likesAt OPTIONAL { ?likesAt as:totalItems ?likes } }
    OPTIONAL { ?note as:shares ?sharesAt OPTIONAL { ?sharesAt as:totalItems ?shares } }
    OPTIONAL { ?note as:replies ?repliesAt OPTIONAL { ?repliesAt as:totalItems ?replies } }
  } UNION {
    ?note as:attachment ?media . ?media as:url ?src .
    OPTIONAL { ?media as:mediaType ?mediaType }
    OPTIONAL { ?media as:name ?alt }
    OPTIONAL { ?media as:width ?width ; as:height ?height }
  }
}`,
};

const toRow = b => Object.fromEntries([...b].map(([k, v]) => [k.value, v.value]));
const AS = 'https://www.w3.org/ns/activitystreams#';
const ACTOR_TYPES = new Set(['Person', 'Service', 'Application', 'Group', 'Organization'].map(t => AS + t));
const isIri = v => /^https?:\/\//.test(v ?? '');
// The end of an RDF list, which an empty `orderedItems` is.
const NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil';
const num = v => (v == null || v === '' ? null : Number(v));
const bool = v => (v == null ? undefined : v === 'true' || v === '1');
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
// Only secure contexts can hash; elsewhere every page read again counts as changed.
const digest = body => globalThis.crypto?.subtle?.digest('SHA-256', body).then(hex, () => null) ?? Promise.resolve(null);
const WEBFINGER_TYPES = ['application/activity+json', 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"'];

// user@host from an acct, a profile page link or a Mastodon-style actor URL.
export function acctOf(input) {
  const acct = input.match(/^@?([^@/\s]+)@([^@/\s]+)$/);
  if (acct) return { user: acct[1], host: acct[2] };
  try {
    const u = new URL(input);
    const m = u.pathname.match(/^\/@([^/]+)\/?$/) ?? u.pathname.match(/^\/users\/([^/]+)\/?$/);
    return m ? { user: decodeURIComponent(m[1]), host: u.host } : null;
  } catch {
    return null;
  }
}

// The account id in a Mastodon actor URL that holds no username, such as https://mastodon.social/ap/users/117890741004767524.
export function accountIdOf(input) {
  try {
    return new URL(input).pathname.match(/^\/ap\/users\/(\d+)$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

const browserStorage = () => {
  try {
    return globalThis.document ? globalThis.localStorage : null;
  } catch {
    return null;
  }
};

// memory: what is known about accounts, kept for a day and shared by every view.
// scoped(trace) gives a view the same client, with its queries and documents recorded in its trace.
export function createClient({ proxy, onRequest = () => {}, onQuery = () => () => {}, memory: ownMemory = null, trace = null, shared = null }) {
  const state = shared ?? {
    fetcher: createFetcher({ proxy, cache: true, onRequest, perHost: 2, maxActive: 8 }),
    engine: new QueryEngine(), serial: oneAtATimePerSource(), memory: ownMemory ?? accountMemory(browserStorage()),
    authors: new Map(), handles: new Map(), digests: new Map(), replyCounts: new Map(),
    // A server that refuses unsigned requests for one actor refuses them for all.
    actorGate: serverGate(1), replyGate: serverGate(1),
  };
  const { engine, serial, memory, authors, handles, digests, replyCounts, actorGate, replyGate } = state;
  const fetcher = trace ? tracedFetcher(state.fetcher, trace, { bundled: isBundledContext }) : state.fetcher;
  const track = !trace ? onQuery : (label, sparql, sources, options) => {
    const done = [onQuery(label, sparql), trace.query(label, sparql, sources, options)];
    return n => done.forEach(fn => fn(n));
  };

  const statusOf = url => {
    for (let i = fetcher.log.length - 1; i >= 0; i--) if (fetcher.log[i].url === url) return fetcher.log[i].status;
    return null;
  };
  // Whether a document was read directly from its server or through the proxy.
  const routeOf = url => {
    for (let i = fetcher.log.length - 1; i >= 0; i--) if (fetcher.log[i].url === url && fetcher.log[i].status > 0) return fetcher.log[i].route;
    return null;
  };

  async function select(label, sparql, source, { tag, signal, priority } = {}) {
    const done = track(label, sparql, [source], { tag });
    let rows = [];
    try {
      const tagged = fetcher.forTag(tag, { signal, priority });
      // Comunica keeps documents between queries; one that failed to load must not be kept.
      const fetch = (input, init) => tagged(input, init).catch(error => {
        engine.invalidateHttpCache(typeof input === 'string' ? input : input.url);
        throw error;
      });
      rows = await serial(source, async () => (await (await engine.queryBindings(sparql, { ...QUERY_CONTEXT, sources: [source], fetch })).toArray()).map(toRow));
      return rows;
    } finally {
      done(rows.length);
    }
  }

  async function api(url, { tag = 'api', signal, accept = 'application/json' } = {}) {
    const res = await fetcher.forTag(tag, { direct: true, signal })(url, { headers: { accept } });
    return res.ok ? res.json() : null;
  }

  function fromRows(rows) {
    const pick = k => rows.find(r => r[k] != null)?.[k];
    const name = rows.map(r => r.name).find(Boolean);
    return {
      actor: pick('actor'), username: pick('username'), name, summary: pick('summary'), icon: pick('icon'), header: pick('header'),
      outbox: pick('outbox'), followers: pick('followers'), following: pick('following'), url: pick('url'), published: pick('published'),
      webfinger: pick('webfinger'), discoverable: bool(pick('discoverable')), movedTo: pick('movedTo'),
    };
  }

  // The handle an actor claims (FEP-2c59), once WebFinger on the domain in it points back to the actor.
  function claimedHandle(actor, claim, { signal } = {}) {
    const m = claim?.match(/^(?:acct:)?@?([^@\s/]+)@([^@\s/]+)$/);
    if (!m || !isIri(actor)) return Promise.resolve(null);
    const [, user, domain] = m;
    const found = `@${user}@${domain}`;
    const u = new URL(actor);
    if (domain.toLowerCase() === u.host.toLowerCase()) return Promise.resolve(found);
    const key = `${actor} ${found}`;
    const lookup = `${u.protocol}//${domain}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${user}@${domain}`)}`;
    trace?.doc(lookup, { tag: 'webfinger', kind: 'json' });
    if (!handles.has(key)) {
      handles.set(key, fetcher.forTag('webfinger', { signal })(lookup, { headers: { accept: 'application/jrd+json' } })
        .then(res => (res.ok ? res.json() : null))
        .then(jrd => (jrd?.links?.some(l => l.rel === 'self' && l.href === actor) ? found : null))
        .catch(() => (handles.delete(key), null)));
    }
    return handles.get(key);
  }

  // An account through its server's Mastodon API, for servers that refuse unsigned requests for actor documents.
  // An actor URL with only an account id is looked up by that id, and must be the URI of the account found.
  async function lookupAccount(url, { signal, who = acctOf(url) } = {}) {
    const id = who ? null : accountIdOf(url);
    if (!who && !id) return null;
    const { origin } = new URL(url);
    const account = await api(id ? `${origin}/api/v1/accounts/${id}` : `${origin}/api/v1/accounts/lookup?acct=${encodeURIComponent(who.user)}`, { tag: 'api-fallback', signal }).catch(() => null);
    return id && account?.uri !== url ? null : account;
  }

  // Display details and outbox of an actor whose server refuses unsigned requests for it, but not for its outbox.
  async function refusedAuthor(url, { signal } = {}) {
    const account = await lookupAccount(url, { signal });
    if (!account) return null;
    const actor = account.uri ?? url;
    return {
      actor, username: account.username, name: account.display_name, icon: account.avatar, outbox: `${actor}/outbox`, following: `${actor}/following`,
      url: account.url, discoverable: account.discoverable ?? undefined, movedTo: account.moved?.uri, source: 'api',
    };
  }

  // The actor that WebFinger names for @user@server, or null.
  async function webfinger(input, { signal } = {}) {
    const acct = acctOf(input);
    if (!acct) return null;
    const jrd = await api(`https://${acct.host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${acct.user}@${acct.host}`)}`, { tag: 'webfinger', signal, accept: 'application/jrd+json' });
    const href = jrd?.links?.find(l => l.rel === 'self' && WEBFINGER_TYPES.includes(l.type))?.href;
    return isIri(href) ? href : null;
  }

  // A profile read with Comunica; when the server refuses unsigned requests, the header comes from its Mastodon API.
  // counts: false leaves out the collection totals, which only the profile header shows.
  async function profile(input, { signal, counts = true } = {}) {
    let url = input;
    const acct = acctOf(input);
    if (!isIri(input)) {
      if (!acct) throw new Error('Not a profile link or @user@server handle');
      url = await webfinger(input, { signal });
      if (!url) throw new Error(`${acct.host} does not know @${acct.user}`);
    }
    const rows = await select('Read profile', Q.actor, url, { tag: 'profile', signal });
    if (rows.length) {
      const p = { ...fromRows(rows), source: 'comunica' };
      p.host = new URL(p.actor).host;
      const [fields, posts, followers, following, handle] = await Promise.all([
        select('Read profile fields', Q.fields, url, { tag: 'profile', signal }),
        counts && p.outbox && select('Count posts', Q.total(p.outbox), p.outbox, { tag: 'counts', signal }),
        counts && p.followers && select('Count followers', Q.total(p.followers), p.followers, { tag: 'counts', signal }),
        counts && p.following && select('Count follows', Q.total(p.following), p.following, { tag: 'counts', signal }),
        claimedHandle(p.actor, p.webfinger, { signal }),
      ]);
      p.fields = fields.map(f => ({ name: f.name, value: f.value }));
      p.counts = { posts: num(posts?.[0]?.total), followers: num(followers?.[0]?.total), following: num(following?.[0]?.total) };
      p.handle = handle ?? undefined;
      p.routes = [url, p.outbox, p.followers, p.following].map(routeOf).filter(Boolean);
      return p;
    }
    const status = statusOf(url);
    const account = await lookupAccount(url, { signal, who: acct ?? acctOf(url) });
    if (!account) throw new Error(status && status !== 200 ? `${new URL(url).host} answered HTTP ${status} for this profile` : 'Could not read this profile');
    return {
      actor: account.uri ?? url, username: account.username, name: account.display_name, summary: account.note, icon: account.avatar, header: account.header,
      // Mastodon's addresses; the actor document that names them is the part the server refused.
      outbox: `${account.uri ?? url}/outbox`, following: `${account.uri ?? url}/following`, url: account.url, published: account.created_at, host: new URL(url).host,
      fields: (account.fields ?? []).map(f => ({ name: f.name, value: f.value })),
      counts: { posts: account.statuses_count, followers: account.followers_count, following: account.following_count },
      source: 'api', refused: status,
    };
  }

  // Posts in one document: an outbox page, a single post, or a post with its replies.
  async function notesIn(doc, { tag = 'post', signal, priority, label = 'Read post' } = {}) {
    const rows = await select(label, Q.notes(doc), doc, { tag, signal, priority });
    const notes = new Map();
    for (const r of rows) {
      const n = notes.get(r.note) ?? notes.set(r.note, { url: r.note, media: [] }).get(r.note);
      if (r.src) {
        if (!n.media.some(m => m.src === r.src)) {
          n.media.push({ src: r.src, type: r.mediaType ?? '', alt: r.alt ?? '', width: num(r.width), height: num(r.height) });
        }
        continue;
      }
      n.author ??= r.author;
      n.published ??= r.published;
      n.content ??= r.content;
      n.cw ??= r.cw || undefined;
      n.sensitive ??= r.sensitive === 'true';
      n.parent ??= r.parent;
      n.link ??= r.url;
      n.likes ??= num(r.likes);
      n.shares ??= num(r.shares);
      if (isIri(r.likesAt)) n.likesAt ??= r.likesAt;
      if (isIri(r.sharesAt)) n.sharesAt ??= r.sharesAt;
      if (isIri(r.repliesAt)) n.repliesAt ??= r.repliesAt;
      if (r.replies != null) n.replyCount ??= { count: num(r.replies), more: false };
      n.source = doc;
    }
    for (const [k, n] of notes) if (!n.author) notes.delete(k);
    return notes;
  }

  // Reads a collection page by page from `doc`, which may only embed it, until `stop` says so after a page.
  // Returns the members in the order read, with their actors, types and dates, the stated total, the HTTP status
  // of the last document read, and the page that would come next.
  async function walkCollection(collection, { doc = collection, label, tag, signal, priority, stop = () => false, gate } = {}) {
    const found = new Map();
    const visited = new Set();
    let total = null;
    let at = collection;
    let from = doc;
    while (at) {
      visited.add(at);
      const read = () => select(label, Q.items(at), from, { tag, signal, priority })
        .then(rows => ({ rows, status: statusOf(from) }), error => {
          if (signal?.aborted) throw error;
          return { rows: [], status: statusOf(from) };
        });
      // Only reads from the network go through the gate, not the document that embeds the collection.
      const network = from !== doc || doc === collection;
      const { rows, status, skipped } = gate && network ? await gate(new URL(from).host, read) : await read();
      // A document that only links to the collection: read the collection itself.
      if (!rows?.length && from !== at && status === 200) {
        from = at;
        continue;
      }
      if (skipped || status !== 200) return { status: status ?? null, members: [...found.values()], total, next: null };
      let next = null;
      let first = null;
      for (const r of rows) {
        if (isIri(r.member)) {
          const m = found.get(r.member) ?? found.set(r.member, { id: r.member, types: [] }).get(r.member);
          if (isIri(r.actor)) m.actor ??= r.actor;
          if (r.type && !m.types.includes(r.type)) m.types.push(r.type);
          m.published ??= r.published;
        }
        if (isIri(r.next)) next = r.next;
        if (isIri(r.first)) first = r.first;
        total ??= num(r.total);
      }
      const after = next ?? (at === collection ? first : null);
      const more = after && !visited.has(after) ? after : null;
      if (!more || stop({ members: found.size, total, pages: visited.size })) {
        return { status: 200, members: [...found.values()], total, next: more };
      }
      at = more;
      from = more;
    }
  }

  // Who liked or boosted a post: the activities in its likes or shares collection, each with its actor when the
  // collection says, newest first when their dates are known, and the total the server states.
  async function reactions(url, { signal, max = 200, pages = 10 } = {}) {
    const got = await walkCollection(url, {
      label: 'Read likes or boosts', tag: 'reactions', signal,
      stop: ({ members, pages: read }) => members >= max || read >= pages,
    });
    const items = got.members.map(m => ({
      id: m.id, published: m.published,
      actor: m.actor ?? (m.types.some(t => ACTOR_TYPES.has(t)) ? m.id : undefined),
    }));
    if (items.every(i => i.published)) items.sort((a, b) => String(b.published).localeCompare(String(a.published)));
    return { status: got.status, total: got.total, items, more: !!got.next };
  }

  // The actor of a like or boost that its collection only links to; collections that list actors instead are read as such.
  // A fragment id can name an activity inside its actor's document, as Mastodon's likes do.
  async function activityActor(url, { signal } = {}) {
    const base = url.split('#')[0];
    const rows = await select('Read like or boost', Q.activityActor(url, base), url, { tag: 'reactions', signal, priority: 'low' }).catch(() => []);
    return rows.find(r => isIri(r.actor))?.actor ?? (rows.some(r => ACTOR_TYPES.has(r.type)) ? base : null);
  }

  // How many direct replies the server of a post lists: the total its replies collection states, or else its members
  // as far as `pages` more pages go, starting from the document the post was read from, which often embeds the first.
  // `more` says that the collection goes on. Mastodon embeds a first page with the replies of the author, continues
  // them on a second page, which is often empty, and then links to a page of up to 60 replies of others.
  // A server that refused one such read is not asked again.
  function replyTotal(n, { signal, pages = 2 } = {}) {
    if (n.replyCount) return Promise.resolve(n.replyCount);
    if (!isIri(n.repliesAt)) return Promise.resolve(null);
    if (!replyCounts.has(n.repliesAt)) {
      const counted = walkCollection(n.repliesAt, {
        doc: n.source ?? n.repliesAt, label: 'Count replies', tag: 'replies', signal, priority: 'low', gate: replyGate,
        stop: ({ total, pages: read }) => total != null || read > pages,
      }).then(got => {
        if (got.status !== 200) return null;
        return got.total != null ? { count: got.total, more: false } : { count: got.members.length, more: !!got.next };
      });
      replyCounts.set(n.repliesAt, counted.catch(error => {
        replyCounts.delete(n.repliesAt);
        throw error;
      }));
    }
    return replyCounts.get(n.repliesAt);
  }

  async function note(url, options = {}) {
    const notes = await notesIn(url, options);
    const n = notes.get(url) ?? [...notes.values()].find(x => x.link === url) ?? (notes.size === 1 ? [...notes.values()][0] : null);
    return n ? { ...n, status: 200 } : { url, status: statusOf(url) };
  }

  // Display name, avatar and outbox of an actor, by default only when nothing more urgent is waiting. What an earlier
  // visit learned is kept for a day.
  // When its server refuses the actor document, or the URL holds only an account id, the server's Mastodon API gives them.
  function author(url, { priority = 'low', tag = 'author' } = {}) {
    const kept = memory.get(url)?.info;
    if (kept && !authors.has(url)) authors.set(url, Promise.resolve(kept));
    if (!authors.has(url)) {
      authors.set(url, (async () => {
        const got = await actorGate(new URL(url).host, async () => {
          const rows = await select('Read author', Q.actor, url, { tag, priority }).catch(() => []);
          return { rows, status: rows.length ? 200 : statusOf(url) };
        });
        let info;
        if (got.rows?.length) {
          info = fromRows(got.rows);
          info.handle = (await claimedHandle(info.actor, info.webfinger)) ?? undefined;
        } else {
          info = got.status === 401 || got.status === 403 || accountIdOf(url) ? await refusedAuthor(url) : null;
        }
        // Only what was found: a server that failed may answer on the next visit.
        if (info && !memory.get(url)) memory.set(url, { info: keptInfo(info) });
        return info;
      })().catch(() => null));
    } else {
      trace?.reuse('Read author', Q.actor, url, { tag });
    }
    return authors.get(url);
  }

  async function outbox(url, { signal, priority } = {}) {
    const [c = {}] = await select('Read outbox', Q.collection(url), url, { tag: 'outbox', signal, priority });
    if (statusOf(url) !== 200) return { status: statusOf(url) };
    return { status: 200, first: isIri(c.first) ? c.first : url, total: num(c.total) };
  }

  // One outbox page: its activities, the posts embedded in it, and the link to the next page.
  async function page(url, { signal, priority } = {}) {
    const [rows, notes] = await Promise.all([
      select('Read outbox page', Q.page(url), url, { tag: 'outbox', signal, priority }),
      notesIn(url, { tag: 'outbox', signal, priority, label: 'Read posts in page' }),
    ]);
    const activities = new Map();
    let next = null;
    for (const r of rows) {
      if (r.next) next = r.next;
      if (!r.activity || !isIri(r.object)) continue;
      const a = activities.get(r.activity) ?? activities.set(r.activity, { id: r.activity, object: r.object, published: r.published }).get(r.activity);
      if (r.type?.endsWith('#Announce')) a.boost = true;
      if (r.type?.endsWith('#Create')) a.create = true;
    }
    const items = [...activities.values()].filter(a => a.boost || a.create)
      .sort((a, b) => String(b.published ?? '').localeCompare(String(a.published ?? '')));
    return { status: statusOf(url), items, notes, next: next && next !== url ? next : null };
  }

  // Every member of a collection such as a following list, across its pages, with each new page's members as it arrives.
  // With `pages`, reading stops after that many documents with members; `next` is where it would go on.
  async function members(url, { signal, tag = 'following', max = 2000, pages = Infinity, priority, onPage = () => {} } = {}) {
    const found = new Set();
    const visited = new Set();
    let total = null;
    let doc = url;
    let listed = 0;
    while (doc && !visited.has(doc) && found.size < max && listed < pages) {
      visited.add(doc);
      const rows = await select('Read following', Q.members(doc), doc, { tag, signal, priority });
      if (statusOf(doc) !== 200) return { status: statusOf(doc), members: [...found], total, next: null };
      let next = null;
      let first = null;
      const fresh = [];
      for (const r of rows) {
        if (isIri(r.member) && r.member !== NIL && !found.has(r.member)) {
          found.add(r.member);
          fresh.push(r.member);
        }
        if (isIri(r.next)) next = r.next;
        if (isIri(r.first)) first = r.first;
        total ??= num(r.total);
      }
      if (fresh.length) {
        listed++;
        onPage(fresh, total);
      }
      doc = next ?? (doc === url ? first : null);
    }
    return { status: 200, members: [...found], total, next: doc && !visited.has(doc) ? doc : null };
  }

  // The hashtags of each public post in a document, as written.
  async function hashtags(doc, { tag = 'outbox', signal, priority } = {}) {
    const tags = new Map();
    for (const r of await select('Read hashtags', Q.hashtags(doc), doc, { tag, signal, priority })) {
      if (!isIri(r.note)) continue;
      const names = tags.get(r.note) ?? tags.set(r.note, []).get(r.note);
      if (!names.includes(r.name)) names.push(r.name);
    }
    return tags;
  }

  // A post's direct replies as its Mastodon server counts them; ActivityPub `replies` collections carry no total.
  async function replyCount(url, { signal } = {}) {
    const u = new URL(url);
    const id = u.pathname.match(/\/(\d+)\/?$/)?.[1];
    if (!id) return null;
    const st = await api(`${u.origin}/api/v1/statuses/${id}`, { tag: 'reply-count', signal }).catch(() => null);
    return st && (st.uri === url || st.url === url) && Number.isFinite(st.replies_count) ? st.replies_count : null;
  }

  // Reads a document again from its server, through the browser's cache, so that servers with validators can answer 304.
  // Whether it changed since it was last read; if so, the next query over it reads the new version.
  async function reread(url, { signal, priority = 'low' } = {}) {
    if (!digests.has(url)) {
      const last = await fetcher.stored(url);
      digests.set(url, last?.status === 200 ? await digest(last.body) : null);
    }
    const res = await fetcher.forTag('refresh', { fresh: true, signal, priority })(url, { headers: { accept: AP_ACCEPT } });
    if (res.status !== 200) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
    const now = await digest(await res.arrayBuffer());
    const changed = !now || now !== digests.get(url);
    digests.set(url, now);
    if (changed) await engine.invalidateHttpCache(url);
    return changed;
  }

  // A thread is about its root, which may not be the post it was opened at.
  const thread = (url, opts = {}) => walkThread(url, {
    ...opts, fetcher, onQuery: track,
    onRoot: (...args) => {
      if (trace) trace.start = args[0].url;
      opts.onRoot?.(...args);
    },
  });

  // Every triple in one document, for the query console. Its requests show in the meter, not in any view's trace.
  async function triples(doc, { signal } = {}) {
    const tagged = state.fetcher.forTag('console', { signal, priority: 'low' });
    const fetch = (input, init) => tagged(input, init).catch(error => {
      engine.invalidateHttpCache(typeof input === 'string' ? input : input.url);
      throw error;
    });
    return serial(doc, async () => (await engine.queryQuads('CONSTRUCT WHERE { ?s ?p ?o }', { ...QUERY_CONTEXT, sources: [doc], fetch })).toArray());
  }

  const scoped = t => createClient({ onQuery, trace: t, shared: state });

  return {
    fetcher, engine, memory, statusOf, routeOf, webfinger, profile, note, notesIn, author, refusedAuthor, members, hashtags, outbox, page, reread, thread, api, replyCount,
    reactions, activityActor, replyTotal, triples, scoped,
  };
}
