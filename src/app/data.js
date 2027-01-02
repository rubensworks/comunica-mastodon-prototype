// Everything the client shows is read here: Comunica queries over ActivityPub documents, through one cached fetcher.
import { QueryEngine } from '@comunica/query-sparql';
import { createFetcher, QUERY_CONTEXT, AP_ACCEPT, oneAtATimePerSource } from '../core/fetcher.js';
import { walkThread } from '../core/reach.js';
import { serverGate } from '../core/server-gate.js';

const PREFIX = `PREFIX as: <https://www.w3.org/ns/activitystreams#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX schema: <http://schema.org#>
PREFIX wf: <https://purl.archive.org/socialweb/webfinger#>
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
  page: doc => `${PREFIX}SELECT ?activity ?type ?object ?published ?next WHERE {
  {
    { <${doc}> as:items/rdf:rest*/rdf:first ?activity } UNION { <${doc}> as:items ?activity FILTER(isIRI(?activity)) }
    ?activity a ?type ; as:object ?object .
    OPTIONAL { ?activity as:published ?published }
  } UNION { <${doc}> as:next ?next }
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
    OPTIONAL { ?note as:likes ?l . ?l as:totalItems ?likes }
    OPTIONAL { ?note as:shares ?s . ?s as:totalItems ?shares }
  } UNION {
    ?note as:attachment ?media . ?media as:url ?src .
    OPTIONAL { ?media as:mediaType ?mediaType }
    OPTIONAL { ?media as:name ?alt }
    OPTIONAL { ?media as:width ?width ; as:height ?height }
  }
}`,
};

const toRow = b => Object.fromEntries([...b].map(([k, v]) => [k.value, v.value]));
const isIri = v => /^https?:\/\//.test(v ?? '');
const num = v => (v == null || v === '' ? null : Number(v));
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

export function createClient({ proxy, onRequest = () => {}, onQuery = () => () => {} }) {
  const fetcher = createFetcher({ proxy, cache: true, onRequest, perHost: 2, maxActive: 8 });
  const engine = new QueryEngine();
  const serial = oneAtATimePerSource();
  const authors = new Map();
  // A server that refuses unsigned requests for one actor refuses them for all.
  const actorGate = serverGate(1);

  const statusOf = url => {
    for (let i = fetcher.log.length - 1; i >= 0; i--) if (fetcher.log[i].url === url) return fetcher.log[i].status;
    return null;
  };
  // Whether a document was read directly from its server or through the proxy.
  const routeOf = url => {
    for (let i = fetcher.log.length - 1; i >= 0; i--) if (fetcher.log[i].url === url && fetcher.log[i].status > 0) return fetcher.log[i].route;
    return null;
  };
  const handles = new Map();

  async function select(label, sparql, source, { tag, signal, priority } = {}) {
    const done = onQuery(label, sparql);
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
      webfinger: pick('webfinger'),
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
    if (!handles.has(key)) {
      const lookup = `${u.protocol}//${domain}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${user}@${domain}`)}`;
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
    return { actor, username: account.username, name: account.display_name, icon: account.avatar, outbox: `${actor}/outbox`, url: account.url, source: 'api' };
  }

  // A profile read with Comunica; when the server refuses unsigned requests, the header comes from its Mastodon API.
  // counts: false leaves out the collection totals, which only the profile header shows.
  async function profile(input, { signal, counts = true } = {}) {
    let url = input;
    const acct = acctOf(input);
    if (!isIri(input)) {
      if (!acct) throw new Error('Not a profile link or @user@server handle');
      const jrd = await api(`https://${acct.host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${acct.user}@${acct.host}`)}`, { tag: 'webfinger', signal, accept: 'application/jrd+json' });
      url = jrd?.links?.find(l => l.rel === 'self' && WEBFINGER_TYPES.includes(l.type))?.href;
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
    }
    for (const [k, n] of notes) if (!n.author) notes.delete(k);
    return notes;
  }

  async function note(url, options = {}) {
    const notes = await notesIn(url, options);
    const n = notes.get(url) ?? [...notes.values()].find(x => x.link === url) ?? (notes.size === 1 ? [...notes.values()][0] : null);
    return n ? { ...n, status: 200 } : { url, status: statusOf(url) };
  }

  // Display name, avatar and outbox of an actor, by default only when nothing more urgent is waiting.
  // When its server refuses the actor document, or the URL holds only an account id, the server's Mastodon API gives them.
  function author(url, { priority = 'low', tag = 'author' } = {}) {
    if (!authors.has(url)) {
      authors.set(url, (async () => {
        const got = await actorGate(new URL(url).host, async () => {
          const rows = await select('Read author', Q.actor, url, { tag, priority }).catch(() => []);
          return { rows, status: rows.length ? 200 : statusOf(url) };
        });
        if (!got.rows?.length) return got.status === 401 || got.status === 403 || accountIdOf(url) ? refusedAuthor(url) : null;
        const info = fromRows(got.rows);
        info.handle = (await claimedHandle(info.actor, info.webfinger)) ?? undefined;
        return info;
      })().catch(() => null));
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
  async function members(url, { signal, tag = 'following', max = 2000, onPage = () => {} } = {}) {
    const found = new Set();
    const visited = new Set();
    let total = null;
    let doc = url;
    while (doc && !visited.has(doc) && found.size < max) {
      visited.add(doc);
      const rows = await select('Read following', Q.members(doc), doc, { tag, signal });
      if (statusOf(doc) !== 200) return { status: statusOf(doc), members: [...found], total };
      let next = null;
      let first = null;
      const fresh = [];
      for (const r of rows) {
        if (isIri(r.member) && !found.has(r.member)) {
          found.add(r.member);
          fresh.push(r.member);
        }
        if (isIri(r.next)) next = r.next;
        if (isIri(r.first)) first = r.first;
        total ??= num(r.total);
      }
      if (fresh.length) onPage(fresh, total);
      doc = next ?? (doc === url ? first : null);
    }
    return { status: 200, members: [...found], total };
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
  const digests = new Map();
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

  const thread = (url, opts) => walkThread(url, { ...opts, fetcher, onQuery });

  return { fetcher, statusOf, routeOf, profile, note, notesIn, author, refusedAuthor, members, outbox, page, reread, thread, api, replyCount };
}
