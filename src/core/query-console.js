// The query console: one federated Comunica query over the documents a view read, or link traversal that starts
// from some documents and follows the links that match the query.
import { QueryEngine } from '@comunica/query-sparql';
import { QueryEngine as TraversalEngine } from '@comunica/query-sparql-link-traversal';
import { QUERY_CONTEXT, isBundledContext } from './fetcher.js';
import { kindOf } from './trace.js';

export const MAX_ROWS = 1000;
export const TRAVERSAL_DOCS = 200;
export const TRAVERSAL_MS = 60000;

const termOf = t => (t.termType === 'Literal'
  ? { type: 'literal', value: t.value, lang: t.language || undefined, datatype: t.language ? undefined : t.datatype?.value }
  : { type: t.termType === 'BlankNode' ? 'blank' : 'iri', value: t.value });

// Reads go through the fetcher, so the documents a view read come from its cache.
export function createConsole({ fetcher, now = () => performance.now() }) {
  // Link traversal follows at most maxDocs documents; JSON-LD contexts do not count.
  function consoleFetch(signal, followed, maxDocs) {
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
  async function run(sparql, { mode = 'documents', docs = [], seeds = [], signal, onRow = () => {}, limit = MAX_ROWS, maxMs = TRAVERSAL_MS, maxDocs = TRAVERSAL_DOCS } = {}) {
    const t0 = now();
    const followed = new Set();
    const traversing = mode === 'traversal';
    const sources = traversing ? seeds : docs;
    if (!sources.length) throw new Error(traversing ? 'Link traversal needs at least one document to start from.' : 'This view has read no documents yet.');
    signal?.throwIfAborted();
    // A fresh engine per run: it keeps no document a view has since read again, and overlaps no view's query.
    const engine = traversing ? new TraversalEngine() : new QueryEngine();
    const fetch = consoleFetch(signal, followed, traversing ? maxDocs : Infinity);
    const result = await engine.query(sparql, { ...QUERY_CONTEXT, sources, fetch, readOnly: true }).catch(error => {
      if (/read-only mode/.test(error.message)) throw new Error('The console only reads: updates are not allowed.');
      // The link traversal engine lacks the operation that zero-length property paths need.
      if (traversing && /operation type nodes/.test(error.message)) {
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
        if (traversing) timer = setTimeout(() => finish('timedOut'), maxMs);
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
    out.capped = traversing && followed.size >= maxDocs;
    out.documents = traversing ? followed.size : docs.length;
    return out;
  }

  return { run };
}
