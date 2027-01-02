import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockFediverse } from './mock-fediverse.mjs';
import { reachability, walkThread } from '../src/core/reach.js';
import { anonymize } from '../src/core/anonymize.js';

test('classifies every post of the mock thread', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const r = await reachability(m.bob, { timeoutMs: 5000 });
  const by = Object.fromEntries(r.posts.map(p => [p.url, p]));

  assert.equal(r.root, m.root, 'walks up from a reply to the root');
  assert.equal(r.strategies.context.count, 2);
  assert.equal(r.strategies.context.requests, 1, 'context collection is one request');
  assert.equal(r.strategies.walk.count, 2);
  assert.equal(r.strategies['origin-api'].count, 2);

  assert.equal(by[m.bob].reason, 'walk');
  assert.equal(by[m.carol].reason, 'signed-fetch');
  assert.equal(by[m.dan].reason, 'walk');
  assert.equal(by[m.dan].inContext, false, 'the home server never received Dan\'s reply');
  assert.equal(by[m.dan].depth, 2);
  assert.deepEqual(r.posts.map(p => p.url), [m.root, m.bob, m.dan, m.carol], 'depth-first thread order');
  assert.deepEqual(r.log.filter(e => e.host === 'www.w3.org'), [], 'the ActivityStreams context is bundled, not fetched');
});

test('reports the root, then each reply while the walk is still running', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const events = [];
  let phase = '';
  await reachability(m.bob, {
    timeoutMs: 5000,
    onPhase: p => { phase = p; },
    onRoot: p => events.push(['root', p.url, phase]),
    onReply: p => events.push(['reply', p.url, phase, p.parent, typeof p.walkMs]),
  });
  assert.deepEqual(events[0], ['root', m.root, 'root']);
  const replies = events.filter(e => e[0] === 'reply');
  assert.deepEqual([...new Set(replies.map(e => e[1]))].sort(), [m.bob, m.dan].sort());
  assert.ok(replies.every(e => e[2] === 'walk' && e[4] === 'number'), 'reported during the walk, with an arrival time');
  assert.equal(replies.find(e => e[1] === m.dan)[3], m.bob, 'parent known when reported');
});

test('reports the post and its ancestors first, and compares only on demand', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const posts = [];
  const phases = [];
  const thread = await walkThread(m.dan, { timeoutMs: 5000, onPhase: p => phases.push(p), onPost: p => posts.push([p.url, p.parent, phases.at(-1)]) });
  assert.equal(thread.root, m.root);
  assert.equal(thread.focus, m.dan);
  assert.deepEqual(posts, [[m.dan, m.bob, 'root'], [m.bob, m.root, 'root']]);
  assert.deepEqual(phases, ['root', 'walk'], 'nothing beyond the walk yet');
  const result = await thread.compare();
  assert.ok(phases.includes('context') && phases.includes('probe'));
  assert.equal(result.posts.find(p => p.url === m.carol).reason, 'signed-fetch');
});

test('stops making requests once cancelled', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const run = new AbortController();
  let after = 0;
  const done = reachability(m.bob, {
    timeoutMs: 5000,
    signal: run.signal,
    onReply: () => run.abort(),
    onRequest: (e, stage) => { if (stage === 'start' && run.signal.aborted) after++; },
  });
  await assert.rejects(done, { name: 'AbortError' });
  assert.equal(after, 0, 'no request starts after cancelling');
});

test('starts from the server\u2019s thread list when asked, and walks only for the reachability check', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const phases = [];
  const replies = [];
  const thread = await walkThread(m.root, { timeoutMs: 5000, useContext: true, onPhase: p => phases.push(p), onReply: p => replies.push(p) });
  assert.deepEqual(phases, ['root', 'list'], 'no link traversal while the list is there');
  assert.equal(thread.strategies.walk.skipped, true);
  assert.equal(thread.strategies.context.count, 2);
  assert.equal(thread.strategies.listed.count, 1, 'Bob is read from his own server');
  assert.equal(thread.strategies.listed.unreadable, 1, 'Carol\u2019s server refuses unsigned requests');
  assert.deepEqual(Object.fromEntries(replies.map(p => [p.url, p.readable])), { [m.bob]: true, [m.carol]: false }, 'each listed post is reported once it was read');
  assert.equal(thread.posts.get(m.bob).content, '<p>Bob replies to Alice</p>');
  assert.equal(thread.posts.has(m.dan), false, 'the list misses Dan, who never reached the root\u2019s server');
  assert.equal(thread.fetcher.log.some(e => e.tag === 'walk'), false);

  const r = await thread.compare();
  assert.equal(r.strategies.walk.count, 2, 'the reachability check runs the walk it skipped');
  assert.equal(r.posts.find(p => p.url === m.dan).reason, 'walk');
  assert.equal(r.strategies.context.requests, 1, 'the list is not read twice');
});

test('does not wait for a slow server, whose replies still arrive later', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  m.state.delays.set(m.bob, 1500);
  const replies = [];
  const t0 = Date.now();
  const listed = await walkThread(m.root, { timeoutMs: 5000, useContext: true, slowMs: 300, onReply: p => replies.push(p.url) });
  assert.ok(Date.now() - t0 < 1400, 'the list is done before Bob\u2019s server answers');
  assert.deepEqual([listed.strategies.listed.count, listed.strategies.listed.unreadable, listed.strategies.listed.slow], [0, 1, 1]);
  assert.deepEqual(replies, [m.carol]);
  await new Promise(r => setTimeout(r, 1500));
  assert.deepEqual(replies, [m.carol, m.bob], 'Bob arrives once his server answers');
  assert.equal(listed.posts.get(m.bob).readable, true);

  m.state.delays.delete(m.bob);
  m.state.delays.set(`${m.bob}/replies?page=2`, 1500);
  const walked = [];
  const t1 = Date.now();
  const walk = await walkThread(m.root, { timeoutMs: 5000, slowMs: 300, onReply: p => walked.push(p.url) });
  assert.ok(Date.now() - t1 < 1400, 'the walk is done before the page with Bob\u2019s replies arrives');
  assert.equal(walk.strategies.walk.early, true);
  assert.equal(walked.includes(m.dan), false);
  await new Promise(r => setTimeout(r, 1500));
  assert.ok(walked.includes(m.dan), 'Dan arrives with it');
});

test('counts the opened reply and its ancestors as read when starting from the thread list', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const thread = await walkThread(m.dan, { timeoutMs: 5000, useContext: true });
  assert.equal(thread.root, m.root);
  assert.equal(thread.posts.get(m.dan).readable, true, 'Dan was read on the way up');
  assert.equal(thread.posts.get(m.bob).readable, true);
  assert.equal(thread.posts.get(m.carol).readable, false);
});

test('walks the replies when the root has no thread list, even when asked to use one', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  // The same servers, as software that names no context collection.
  const noContext = async (url, init) => {
    const res = await fetch(url, init);
    if (!(res.headers.get('content-type') ?? '').includes('activity+json')) return res;
    const { context, ...doc } = await res.json();
    return new Response(JSON.stringify(doc), { status: res.status, headers: { 'content-type': 'application/activity+json' } });
  };
  const phases = [];
  const thread = await walkThread(m.root, { timeoutMs: 5000, useContext: true, fetch: noContext, onPhase: p => phases.push(p) });
  assert.deepEqual(phases, ['root', 'walk']);
  assert.equal(thread.rootPost.context, null);
  assert.equal(thread.strategies.walk.count, 2);
});

test('walks replies collections that list their items in order', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  // The same servers with OrderedCollection and orderedItems, which JSON-LD reads as an RDF list, as Hermit Crab publishes them.
  const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k === 'items' ? 'orderedItems' : k,
      k === 'type' && /^Collection(Page)?$/.test(v) ? `Ordered${v}` : ordered(v)]))
    : value;
  const orderedFetch = async (url, init) => {
    const res = await fetch(url, init);
    if (!(res.headers.get('content-type') ?? '').includes('activity+json')) return res;
    return new Response(JSON.stringify(ordered(await res.json())), { status: res.status, headers: { 'content-type': 'application/activity+json' } });
  };
  const thread = await walkThread(m.root, { timeoutMs: 5000, fetch: orderedFetch });
  assert.equal(thread.strategies.walk.count, 2);
  assert.equal(thread.posts.get(m.dan).inWalk, true, 'followed on into the ordered replies of a reply');
});

test('finds the root through the Mastodon API when the start post needs signed requests', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const opened = [];
  const thread = await walkThread(`${m.C}/@carol/3`, { timeoutMs: 5000, onRoot: (p, status, focus) => opened.push(focus), onPost: p => opened.push([p.url, p.parent, p.readable, p.apiContent]) });
  assert.equal(thread.root, m.root);
  assert.equal(thread.focus, m.carol, 'the opened post stays the one in focus, by the URI its API gives');
  assert.deepEqual(opened, [m.carol, [m.carol, m.root, false, '<p>Carol replies to Alice</p>']], 'and it is shown from the API at once');
  const r = await thread.compare();
  assert.equal(r.strategies.walk.count, 2);
  assert.equal(r.strategies['origin-api'].count, 2);
});

test('keeps the opened post in focus when only a post above it needs signed requests', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const erin = `${m.A}/users/erin/statuses/9`;
  m.docs[erin] = { '@context': 'https://www.w3.org/ns/activitystreams', id: erin, type: 'Note', attributedTo: `${m.A}/users/erin`, content: '<p>Erin replies to Carol</p>', inReplyTo: m.carol, published: '2026-12-01T10:05:00Z' };
  const posts = [];
  const thread = await walkThread(erin, { timeoutMs: 5000, onPost: p => posts.push([p.url, p.parent, p.readable]) });
  assert.equal(thread.root, m.root, 'the root comes from the Mastodon API');
  assert.equal(thread.focus, erin);
  assert.deepEqual(posts, [[erin, m.carol, true]], 'the opened post is shown at once, from its own document');
});

test('adds the signed-in home server view', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  m.state.tokens.add('tok');
  const r = await reachability(m.root, { timeoutMs: 5000, home: { origin: m.A, token: 'tok' } });
  assert.equal(r.strategies.home.count, 2);
  assert.equal(r.posts.find(p => p.url === m.dan).inHome, true);
});

test('anonymized output keeps no usernames, links or text', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const out = JSON.stringify(anonymize(await reachability(m.root, { timeoutMs: 5000 })));
  for (const leak of ['alice', 'bob', 'carol', 'dan', 'statuses', 'replies to']) assert.ok(!out.includes(leak), `leaked ${leak}`);
});
