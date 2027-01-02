import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../src/app/data.js';
import { createTrace } from '../src/core/trace.js';
import { createConsole } from '../src/core/query-console.js';
import { QUERIES } from '../src/core/reach.js';
import { startMockFediverse } from './mock-fediverse.mjs';

const PREFIX = 'PREFIX as: <https://www.w3.org/ns/activitystreams#>\nPREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n';
const rdfDocs = trace => [...trace.docs.values()].filter(d => d.kind === 'rdf').map(d => d.url);
async function rowsOf(console_, sparql, options) {
  const rows = [];
  const out = await console_.run(PREFIX + sparql, { ...options, onRow: r => rows.push(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v?.value]))) });
  return { out, rows };
}

test('a view\u2019s client records its queries and the documents they read, also answers kept from another view', async t => {
  const mock = await startMockFediverse();
  t.after(mock.close);
  const client = createClient({ proxy: null });
  const profile = createTrace();
  const c = client.scoped(profile);
  const p = await c.profile(`${mock.S}/ap/ruben`);
  await c.author(`${mock.S}/ap/eve`, { priority: 'normal' });
  assert.deepEqual([...profile.groups.keys()], ['Read profile', 'Read profile fields', 'Count posts', 'Count followers', 'Count follows', 'Read author']);
  assert.equal(profile.start, p.actor);
  const docs = Object.fromEntries([...profile.docs.values()].map(d => [d.url, d.kind]));
  assert.equal(docs[p.actor], 'rdf');
  assert.equal(docs[p.outbox], 'rdf');
  assert.equal(docs[`${mock.S}/ap/eve`], 'rdf');
  assert.equal(docs[`${mock.A}/.well-known/webfinger?resource=${encodeURIComponent('acct:ruben@' + new URL(mock.A).host)}`], 'json', 'the WebFinger lookup that confirms the handle');
  assert.ok(!Object.keys(docs).some(u => u.includes('www.w3.org')), 'contexts bundled with the client are no documents');

  const home = createTrace();
  const h = client.scoped(home);
  await h.author(`${mock.S}/ap/eve`);
  const g = home.groups.get('Read author');
  assert.deepEqual([g.runs, g.reused], [0, 1], 'the author was read by the other view');
  assert.ok(home.docs.has(`${mock.S}/ap/eve`), 'yet this view shows what that document says');
  assert.equal(profile.groups.get('Read author').runs, 1, 'and the other view is left as it was');

  const thread = createTrace();
  let rootSeen = null;
  await client.scoped(thread).thread(mock.bob, { maxWalkMs: 10000, onRoot: p => { rootSeen = p.url; } });
  assert.equal(rootSeen, mock.root, 'the view still hears of the root');
  assert.equal(thread.start, mock.root, 'a thread opened at a reply is about its root');
  const walk = thread.groups.get('Reply walk (link traversal)');
  assert.equal(walk.traversal, true);
  assert.ok(thread.docs.has(mock.dan), 'a reply the walk reached');
  assert.equal([...thread.docs.get(mock.dan).tags][0], 'walk');
});

test('the console runs one federated query over the documents a view read', async t => {
  const mock = await startMockFediverse();
  t.after(mock.close);
  const client = createClient({ proxy: null });
  const trace = createTrace();
  const c = client.scoped(trace);
  const p = await c.profile(`${mock.A}/users/alice`);
  const pg = await c.page((await c.outbox(p.outbox)).first);
  for (const i of pg.items) if (!pg.notes.get(i.object)) await c.note(i.object, { tag: 'boost' });
  const page = (await c.outbox(p.outbox)).first;
  const console_ = createConsole({ fetcher: client.fetcher });
  const docs = rdfDocs(trace);
  const before = client.fetcher.log.filter(e => !e.cached).length;

  const posts = await rowsOf(console_, 'SELECT ?post ?author WHERE { ?post as:attributedTo ?author ; as:content ?c FILTER(isIRI(?post)) }', { docs });
  assert.deepEqual(posts.rows.sort((a, b) => (a.post === mock.root ? -1 : b.post === mock.root ? 1 : 0)), [
    { post: mock.root, author: `${mock.A}/users/alice` },
    { post: mock.dan, author: `${mock.B}/users/dan` },
  ], 'the boosted post, from its own server, is in the data too');
  assert.equal(posts.out.documents, docs.length);
  assert.equal(client.fetcher.log.filter(e => !e.cached).length, before, 'the documents were already read, so no request went out');

  const joined = await rowsOf(console_, 'SELECT ?post ?name WHERE { ?post as:attributedTo ?author ; as:content ?c . ?author as:name ?name FILTER(isIRI(?post)) }', { docs });
  assert.deepEqual(joined.rows, [{ post: mock.root, name: 'Alice' }], 'a post joins with the name in its author’s document');
  const path = await rowsOf(console_, `SELECT ?page WHERE { <${mock.A}/users/alice> as:outbox/as:first ?page }`, { docs });
  assert.deepEqual(path.rows, [{ page }], 'a property path runs across two documents');
  assert.equal(client.fetcher.log.filter(e => !e.cached).length, before, 'still no request');

  const ask = await console_.run(`${PREFIX}ASK { ?s as:name "Alice" }`, { docs });
  assert.deepEqual([ask.type, ask.value], ['boolean', true]);
  const some = await rowsOf(console_, 'SELECT * WHERE { ?s ?p ?o }', { docs, limit: 3 });
  assert.deepEqual([some.rows.length, some.out.truncated], [3, true]);
  await assert.rejects(console_.run('INSERT DATA { <https://a.example/s> <https://a.example/p> "o" }', { docs }), /updates are not allowed/);
  await assert.rejects(console_.run('SELECT WHERE', { docs }));
  const gone = await rowsOf(console_, 'SELECT ?u WHERE { ?s as:preferredUsername ?u }', { docs: [...docs, `${mock.A}/users/nobody`] });
  assert.deepEqual(gone.rows, [{ u: 'alice' }], 'a document that fails to load is left out');
  await assert.rejects(console_.run('SELECT * WHERE { ?s ?p ?o }', { docs: [] }), /no documents/);
});

test('the console\u2019s link traversal follows the links that match the query, within its budget', async t => {
  const mock = await startMockFediverse();
  t.after(mock.close);
  const client = createClient({ proxy: null });
  const console_ = createConsole({ fetcher: client.fetcher });
  const replies = await rowsOf(console_, `SELECT ?reply ?parent WHERE { <${mock.root}> (as:replies|as:first|as:next|as:items)+ ?reply . ?reply as:inReplyTo ?parent }`, { mode: 'traversal', seeds: [mock.root] });
  assert.deepEqual(replies.rows.sort((a, b) => (a.reply === mock.bob ? -1 : b.reply === mock.bob ? 1 : 0)), [{ reply: mock.bob, parent: mock.root }, { reply: mock.dan, parent: mock.bob }], 'Dan, whom the root\u2019s server never heard of, too');
  assert.ok(replies.out.followed >= 5 && !replies.out.capped);
  assert.ok(client.fetcher.log.some(e => e.tag === 'console' && e.url === mock.dan), 'its requests are tagged for the request log');

  const capped = await console_.run(QUERIES.walk(mock.root), { mode: 'traversal', seeds: [mock.root], maxDocs: 3 });
  assert.deepEqual([capped.followed, capped.capped], [3, true]);

  mock.state.delays.set(mock.dan, 5000);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const other = createClient({ proxy: null });
  const fresh = createConsole({ fetcher: other.fetcher });
  const stopped = await fresh.run(QUERIES.walk(mock.root), { mode: 'traversal', seeds: [mock.root], signal: ac.signal });
  assert.equal(stopped.stopped, true);
  mock.state.delays.delete(mock.dan);

  await assert.rejects(console_.run(`${PREFIX}SELECT * WHERE { ?s as:following/(as:first|as:next)* ?page }`, { mode: 'traversal', seeds: [`${mock.S}/ap/ruben`] }), /Use \+ instead/);
  await assert.rejects(console_.run('SELECT * WHERE { ?s ?p ?o }', { mode: 'traversal', seeds: [] }), /at least one document/);
});
