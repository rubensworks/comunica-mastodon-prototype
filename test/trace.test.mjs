import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrace, kindOf, tracedFetcher } from '../src/core/trace.js';
import { createFetcher, AP_ACCEPT } from '../src/core/fetcher.js';

test('tells RDF documents from JSON-LD contexts and plain JSON by what the request accepts', () => {
  assert.equal(kindOf('application/n-quads,application/trig;q=0.95,application/ld+json;q=0.9,*/*;q=0.1'), 'rdf', 'Comunica reading a document');
  assert.equal(kindOf(AP_ACCEPT), 'rdf', 'a document read again to see whether it changed');
  assert.equal(kindOf('application/ld+json, application/json;q=0.9'), 'context', 'the JSON-LD parser fetching a context');
  assert.equal(kindOf('application/json'), 'json');
  assert.equal(kindOf('application/jrd+json'), 'json', 'WebFinger');
  assert.equal(kindOf(null), 'json');
});

test('groups queries by label, with their runs, results and documents', () => {
  const trace = createTrace();
  let changes = 0;
  const stop = trace.subscribe(() => changes++);
  const a = trace.query('Read post', 'Q1', ['https://a.example/1'], { tag: 'post' });
  const b = trace.query('Read post', 'Q2', ['https://b.example/2'], { tag: 'post' });
  trace.query('Reply walk', 'W', ['https://a.example/1'], { traversal: true });
  assert.equal(trace.start, 'https://a.example/1', 'the first document read is where link traversal starts by default');
  const g = trace.groups.get('Read post');
  assert.deepEqual([g.runs, g.running, g.sparql], [2, 2, 'Q2']);
  a(3);
  a(3);
  b(1);
  assert.deepEqual([g.running, g.results], [0, 4], 'each run reports its results once');
  assert.equal(trace.groups.get('Reply walk').traversal, true);
  trace.reuse('Read post', 'Q3', 'https://c.example/3', { tag: 'author' });
  assert.deepEqual([g.runs, g.reused, g.sparql], [2, 1, 'Q2'], 'an answer from memory is no run');
  assert.deepEqual([...trace.docs.keys()], ['https://a.example/1', 'https://b.example/2', 'https://c.example/3']);
  assert.deepEqual([...trace.docs.get('https://c.example/3').tags], ['author']);
  assert.ok(changes > 0);
  const seen = changes;
  stop();
  trace.doc('https://d.example/4', { kind: 'json' });
  assert.equal(changes, seen, 'no subscriber, no work');
  trace.doc('https://d.example/4', { kind: 'rdf' });
  assert.equal(trace.docs.get('https://d.example/4').kind, 'rdf', 'a document once read as RDF stays RDF');
  trace.doc('https://d.example/4', { kind: 'json' });
  assert.equal(trace.docs.get('https://d.example/4').kind, 'rdf');
});

test('records what a traced fetcher reads, with the first answer the server gave', async () => {
  const bodies = { 'https://a.example/1': 200, 'https://a.example/api': 200, 'https://a.example/ctx': 200, 'https://a.example/gone': 410 };
  const fetcher = createFetcher({ cache: true, fetch: async url => new Response('{}', { status: bodies[url] ?? 404 }) });
  const trace = createTrace();
  const traced = tracedFetcher(fetcher, trace, { bundled: url => url.endsWith('/bundled') });
  assert.equal(traced.log, fetcher.log, 'the same request log');
  await traced.forTag('post')('https://a.example/1', { headers: { accept: 'application/n-quads' } });
  await traced.forTag('author')('https://a.example/1', { headers: { accept: 'application/n-quads' } });
  await traced.forTag('reply-count', { direct: true })('https://a.example/api', { headers: { accept: 'application/json' } });
  await traced.forTag('post')('https://a.example/ctx', { headers: { accept: 'application/ld+json, application/json;q=0.9' } });
  await traced.forTag('post')('https://a.example/gone', { headers: { accept: 'application/n-quads' } });
  await traced.forTag('post')('https://a.example/bundled', { headers: { accept: 'application/ld+json, application/json;q=0.9' } }).catch(() => {});
  const docs = Object.fromEntries([...trace.docs.values()].map(d => [d.url, [d.kind, [...d.tags], d.answer?.status, d.answer?.cached]]));
  assert.deepEqual(docs, {
    'https://a.example/1': ['rdf', ['post', 'author'], 200, false],
    'https://a.example/api': ['json', ['reply-count'], 200, false],
    'https://a.example/ctx': ['context', ['post'], 200, false],
    'https://a.example/gone': ['rdf', ['post'], 410, false],
  }, 'a later answer from the cache does not hide that the view read the document from its server');
});
