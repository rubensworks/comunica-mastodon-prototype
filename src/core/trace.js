// What one view asked Comunica and which documents it read. Recording keeps a few strings per query and document;
// nothing is drawn until someone opens the view's query panel.

// Comunica asks for RDF types such as N-Quads, its JSON-LD parser asks for contexts with this header, and everything
// else here (Mastodon's API, WebFinger) asks for plain JSON.
const CONTEXT_ACCEPT = /^application\/ld\+json, application\/json(;q=[\d.]+)?$/;
export function kindOf(accept) {
  const a = accept ?? '';
  if (/n-quads|turtle|activity\+json/.test(a)) return 'rdf';
  if (CONTEXT_ACCEPT.test(a)) return 'context';
  return 'json';
}

export function createTrace() {
  const groups = new Map();
  const docs = new Map();
  const subscribers = new Set();
  let version = 0;
  let start = null;
  const changed = () => {
    version++;
    for (const fn of subscribers) fn();
  };
  const groupOf = label => groups.get(label)
    ?? groups.set(label, { label, sparql: '', runs: 0, running: 0, results: 0, reused: 0, traversal: false, sources: new Set() }).get(label);

  // A document once read as RDF stays RDF, whatever else asked for it.
  function doc(url, { tag, kind = 'rdf', answer } = {}) {
    let d = docs.get(url);
    if (!d) docs.set(url, (d = { url, kind, tags: new Set(), answer: null }));
    else if (kind === 'rdf') d.kind = 'rdf';
    if (tag) d.tags.add(tag);
    if (answer) d.answer = answer;
    changed();
    return d;
  }

  // Returns the callback that reports the number of results; the sources are documents the query read.
  function query(label, sparql, sources = [], { traversal = false, tag } = {}) {
    const g = groupOf(label);
    g.runs++;
    g.running++;
    g.sparql = sparql;
    g.traversal ||= traversal;
    start ??= sources[0] ?? null;
    for (const s of sources) {
      g.sources.add(s);
      doc(s, { tag });
    }
    changed();
    let open = true;
    return n => {
      if (!open) return;
      open = false;
      g.running--;
      g.results += n;
      changed();
    };
  }

  // An answer that an earlier query, maybe of another view, already gave.
  function reuse(label, sparql, source, { tag } = {}) {
    const g = groupOf(label);
    g.reused++;
    g.sparql ||= sparql;
    g.sources.add(source);
    const d = doc(source, { tag });
    d.remembered = !d.answer;
  }

  return {
    groups, docs, doc, query, reuse,
    // Where link traversal starts by default: the first document read, or the one the view says it is about.
    get start() { return start; },
    set start(url) {
      start = url;
      changed();
    },
    get version() { return version; },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}

// A fetcher whose requests the trace records, with the answer each one got. Contexts bundled with the client are not requests.
export function tracedFetcher(fetcher, trace, { bundled = () => false } = {}) {
  const forTag = (tag, options) => {
    const fetch = fetcher.forTag(tag, options);
    return (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input.url ?? String(input));
      if (bundled(url)) return fetch(input, init);
      const kind = kindOf(new Headers(init.headers ?? input.headers).get('accept'));
      const d = trace.doc(url, { tag, kind });
      // The first answer from the server itself counts; a later one from the cache adds nothing.
      const answered = () => {
        const e = fetcher.log.findLast(x => x.url === url);
        if (e && (!d.answer || d.answer.cached)) d.answer = { status: e.status, route: e.route, signed: !!e.signed, cached: !!e.cached, refused: !!e.refused };
      };
      const res = fetch(input, init);
      res.then(answered, answered);
      return res;
    };
  };
  return { ...fetcher, forTag };
}
