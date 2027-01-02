// The query console: SPARQL over the documents a view read, each in a named graph of its own,
// or Comunica link traversal that starts from some documents and follows the links that match the query.
import { QueryEngine as TraversalEngine } from '@comunica/query-sparql-link-traversal';
import { RdfStore } from 'rdf-stores';
import { DataFactory } from 'rdf-data-factory';
import { QUERY_CONTEXT, isBundledContext } from './fetcher.js';
import { kindOf } from './trace.js';

const DF = new DataFactory();
export const MAX_ROWS = 1000;
export const TRAVERSAL_DOCS = 200;
export const TRAVERSAL_MS = 60000;
const LOADERS = 6;

const termOf = t => (t.termType === 'Literal'
  ? { type: 'literal', value: t.value, lang: t.language || undefined, datatype: t.language ? undefined : t.datatype?.value }
  : { type: t.termType === 'BlankNode' ? 'blank' : 'iri', value: t.value });

// triples(url) reads one document's triples; engine queries the store; fetcher serves link traversal.
export function createConsole({ triples, engine, fetcher, now = () => performance.now() }) {
  const store = RdfStore.createDefault();
  const loaded = new Map();
  let docIndex = 0;

  // Adds the documents not loaded yet. Blank nodes are renamed per document, so that two documents never share one.
  async function load(urls, { signal, onProgress = () => {} } = {}) {
    const todo = [...new Set(urls)].filter(u => !loaded.has(u));
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < todo.length) {
        const url = todo[next++];
        const id = docIndex++;
        signal?.throwIfAborted();
        try {
          const quads = await triples(url, { signal });
          const graph = DF.namedNode(url);
          const own = t => (t.termType === 'BlankNode' ? DF.blankNode(`d${id}_${t.value}`) : t);
          for (const q of quads) store.addQuad(DF.quad(own(q.subject), q.predicate, own(q.object), graph));
          loaded.set(url, quads.length);
        } catch (error) {
          if (signal?.aborted) throw error;
          loaded.set(url, -1);
        }
        onProgress(++done, todo.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(LOADERS, todo.length) }, worker));
    return todo.length;
  }

  // Link traversal follows at most maxDocs documents; JSON-LD contexts do not count.
  function budgetFetch(signal, followed, maxDocs) {
    const tagged = fetcher.forTag('console', { signal });
    return (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input.url ?? String(input));
      const context = isBundledContext(url) || kindOf(new Headers(init.headers ?? input.headers).get('accept')) === 'context';
      if (!context && !followed.has(url)) {
        if (followed.size >= maxDocs) return Promise.reject(new Error(`Followed ${maxDocs} documents`));
        followed.add(url);
      }
      return tagged(input, init);
    };
  }

  // Runs one query. Rows arrive through onRow as they are found; the promise resolves once the query ends or stops.
  async function run(sparql, { mode = 'documents', docs = [], seeds = [], signal, onRow = () => {}, onProgress, limit = MAX_ROWS, maxMs = TRAVERSAL_MS, maxDocs = TRAVERSAL_DOCS } = {}) {
    const t0 = now();
    const followed = new Set();
    let context;
    let eng = engine;
    if (mode === 'traversal') {
      if (!seeds.length) throw new Error('Link traversal needs at least one document to start from.');
      // A fresh engine per run, so that it reads each document it counts, from the cache when it can.
      eng = new TraversalEngine();
      context = { ...QUERY_CONTEXT, sources: seeds, fetch: budgetFetch(signal, followed, maxDocs), readOnly: true };
    } else {
      await load(docs, { signal, onProgress });
      context = { sources: [store], unionDefaultGraph: true, readOnly: true };
    }
    signal?.throwIfAborted();
    const result = await eng.query(sparql, context).catch(error => {
      if (/read-only mode/.test(error.message)) throw new Error('The console only reads: updates are not allowed.');
      // The link traversal engine lacks the operation that zero-length property paths need.
      if (mode === 'traversal' && /operation type nodes/.test(error.message)) {
        throw new Error('Link traversal cannot evaluate this property path: a * or ? between two variables needs an operation its engine lacks. Use + instead, or query the documents this view read.');
      }
      throw error;
    });
    const out = { type: result.resultType, variables: [], rows: 0, truncated: false, stopped: false };
    if (result.resultType === 'boolean') {
      out.value = await result.execute();
    } else if (result.resultType === 'void') {
      throw new Error('The console only reads: updates are not allowed.');
    } else {
      const stream = await result.execute();
      if (result.resultType === 'bindings') out.variables = (await result.metadata()).variables.map(v => v.value);
      else out.variables = ['subject', 'predicate', 'object', 'graph'];
      await new Promise((resolve, reject) => {
        let timer = null;
        let settled = false;
        const settle = () => {
          if (settled) return false;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          return true;
        };
        const finish = how => {
          if (!settle()) return;
          if (how) out[how] = true;
          stream.destroy();
          resolve();
        };
        const onAbort = () => finish('stopped');
        if (mode === 'traversal') timer = setTimeout(() => finish('timedOut'), maxMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) return finish('stopped');
        stream.on('data', item => {
          if (out.rows >= limit) return finish('truncated');
          out.rows++;
          onRow(result.resultType === 'bindings'
            ? Object.fromEntries(out.variables.map(v => [v, item.get(v) ? termOf(item.get(v)) : null]))
            : { subject: termOf(item.subject), predicate: termOf(item.predicate), object: termOf(item.object), graph: item.graph.termType === 'DefaultGraph' ? null : termOf(item.graph) });
        });
        stream.on('end', () => finish());
        stream.on('error', error => {
          if (!settle()) return;
          if (!signal?.aborted) return reject(error);
          out.stopped = true;
          resolve();
        });
      });
    }
    out.ms = now() - t0;
    out.followed = followed.size;
    out.capped = followed.size >= maxDocs;
    out.documents = mode === 'traversal' ? followed.size : docs.filter(u => loaded.get(u) >= 0).length;
    return out;
  }

  const triplesIn = url => loaded.get(url);
  return { load, run, triplesIn, get size() { return store.size; } };
}
