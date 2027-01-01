import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockFediverse } from './mock-fediverse.mjs';
import { xray } from '../src/core/xray.js';
import { anonymize } from '../src/core/anonymize.js';

test('classifies every post of the mock thread', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const r = await xray(m.bob, { timeoutMs: 5000 });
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
  await xray(m.bob, {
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

test('stops making requests once cancelled', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const run = new AbortController();
  let after = 0;
  const done = xray(m.bob, {
    timeoutMs: 5000,
    signal: run.signal,
    onReply: () => run.abort(),
    onRequest: (e, stage) => { if (stage === 'start' && run.signal.aborted) after++; },
  });
  await assert.rejects(done, { name: 'AbortError' });
  assert.equal(after, 0, 'no request starts after cancelling');
});

test('finds the root through the Mastodon API when the start post needs signed requests', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const r = await xray(`${m.C}/@carol/3`, { timeoutMs: 5000 });
  assert.equal(r.root, m.root);
  assert.equal(r.strategies.walk.count, 2);
  assert.equal(r.strategies['origin-api'].count, 2);
});

test('adds the signed-in home server view', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  m.state.tokens.add('tok');
  const r = await xray(m.root, { timeoutMs: 5000, home: { origin: m.A, token: 'tok' } });
  assert.equal(r.strategies.home.count, 2);
  assert.equal(r.posts.find(p => p.url === m.dan).inHome, true);
});

test('without ActivityPub access only the APIs are used', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const r = await xray(`${m.A}/@alice/1`, { timeoutMs: 5000, activityPub: false });
  assert.equal(r.root, m.root);
  assert.equal(r.strategies.walk.available, false);
  assert.equal(r.strategies['origin-api'].count, 2);
  assert.ok(r.posts.filter(p => p.url !== m.root).every(p => p.reason === 'unchecked'));
});

test('anonymized output keeps no usernames, links or text', async t => {
  const m = await startMockFediverse();
  t.after(() => m.close());
  const out = JSON.stringify(anonymize(await xray(m.root, { timeoutMs: 5000 })));
  for (const leak of ['alice', 'bob', 'carol', 'dan', 'statuses', 'replies to']) assert.ok(!out.includes(leak), `leaked ${leak}`);
});
