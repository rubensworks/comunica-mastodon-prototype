import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOLLOWS_KEY, exportFollows, followList, normalHandle, parseFollows } from '../src/core/follow-list.js';

const fakeStorage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
};
const A = 'https://a.test/users/alice';
const B = 'https://b.test/users/bob';

test('adds accounts once, newest in front, and keeps them in storage', () => {
  const storage = fakeStorage();
  const list = followList(storage, { target: null });
  assert.deepEqual(list.add({ actor: A }), [{ actor: A }]);
  assert.deepEqual(list.add([{ actor: B, handle: '@Bob@B.test' }, { actor: A }, { handle: 'not a handle' }]), [{ actor: B, handle: '@bob@b.test' }], 'known and malformed entries are skipped');
  assert.deepEqual(list.entries(), [{ actor: B, handle: '@bob@b.test' }, { actor: A }]);
  assert.ok(list.has(A) && list.has('@bob@b.test') && list.has({ actor: B }));
  assert.ok(!list.has('https://c.test/users/carol'));
  assert.deepEqual(followList(storage, { target: null }).entries(), list.entries(), 'another instance reads the same list');
  assert.equal(list.remove('bob@b.test'), true);
  assert.equal(list.remove(B), false);
  assert.deepEqual(JSON.parse(storage.data.get(FOLLOWS_KEY)), [{ actor: A }]);
});

test('a handle learns its actor, which is no change of whom the list follows', () => {
  const list = followList(fakeStorage(), { target: null });
  const changes = [];
  list.subscribe(c => changes.push(c));
  list.add([{ handle: '@carol@c.test' }, { handle: '@alice@a.test' }, { actor: A }]);
  assert.equal(changes.length, 1);
  list.resolve('@carol@c.test', 'https://c.test/users/carol');
  list.resolve('@alice@a.test', A);
  assert.equal(changes.length, 1, 'resolving tells nobody');
  assert.deepEqual(list.entries(), [{ actor: 'https://c.test/users/carol', handle: '@carol@c.test' }, { actor: A, handle: '@alice@a.test' }], 'a handle whose actor was listed joins that entry');
  list.add({ actor: 'https://c.test/users/carol' });
  assert.equal(changes.length, 1, 'adding it again adds nothing');
  list.remove({ actor: A });
  assert.deepEqual(changes[1], { added: [], removed: [{ actor: A, handle: '@alice@a.test' }] });
});

test('hears changes made in another tab', () => {
  const storage = fakeStorage();
  const target = new EventTarget();
  const here = followList(storage, { target });
  const there = followList(storage, { target: null });
  const changes = [];
  here.subscribe(c => changes.push(c));
  there.add([{ actor: A }, { handle: '@bob@b.test' }]);
  target.dispatchEvent(Object.assign(new Event('storage'), { key: FOLLOWS_KEY }));
  assert.deepEqual(changes, [{ added: [{ actor: A }, { handle: '@bob@b.test' }], removed: [] }]);
  there.resolve('@bob@b.test', B);
  there.remove(A);
  target.dispatchEvent(Object.assign(new Event('storage'), { key: FOLLOWS_KEY }));
  assert.deepEqual(changes[1], { added: [], removed: [{ actor: A }] }, 'the resolved handle is the same account');
  target.dispatchEvent(Object.assign(new Event('storage'), { key: 'something else' }));
  assert.equal(changes.length, 2);
  here.dispose();
});

test('works without storage, and with storage that throws or holds garbage', () => {
  const none = followList(null, { target: null });
  none.add({ actor: A });
  assert.equal(none.size, 1);
  const broken = followList({ getItem: () => '{"not":"a list"}', setItem: () => { throw new Error('quota'); } }, { target: null });
  assert.equal(broken.size, 0);
  broken.add({ actor: A });
  assert.ok(broken.has(A));
});

test('reads handles in their usual forms', () => {
  assert.equal(normalHandle('Alice@A.test'), '@alice@a.test');
  assert.equal(normalHandle('acct:alice@a.test'), '@alice@a.test');
  assert.equal(normalHandle('@alice@127.0.0.1:8080'), '@alice@127.0.0.1:8080');
  assert.equal(normalHandle('@alice'), null);
  assert.equal(normalHandle('https://a.test/@alice'), null);
});

test('exports an ActivityStreams collection, and imports it again', () => {
  const text = exportFollows([{ actor: A, handle: '@alice@a.test' }, { handle: '@bob@b.test' }]);
  assert.deepEqual(JSON.parse(text), {
    '@context': 'https://www.w3.org/ns/activitystreams', type: 'OrderedCollection', name: 'Followed in Traversodon', totalItems: 2,
    orderedItems: [A, 'acct:bob@b.test'],
  });
  assert.deepEqual(parseFollows(text), { entries: [{ actor: A }, { handle: '@bob@b.test' }], skipped: 0 });
});

test('imports following collections, JSON lists and Mastodon\u2019s CSV export', () => {
  const page = { type: 'OrderedCollection', first: { type: 'OrderedCollectionPage', orderedItems: [{ id: A, type: 'Person' }, B, 42] } };
  assert.deepEqual(parseFollows(JSON.stringify(page)), { entries: [{ actor: A }, { actor: B }], skipped: 1 });
  assert.deepEqual(parseFollows(JSON.stringify(['@alice@a.test', 'https://b.test/@bob'])).entries, [{ handle: '@alice@a.test' }, { handle: '@bob@b.test' }], 'a profile page link counts as its handle');
  assert.throws(() => parseFollows('{"type":"Note"}'), /no list of accounts/);
  const csv = 'Account address,Show boosts,Notify on new posts,Languages\r\nalice@a.test,true,false,\r\nbob@b.test,false,false,en\r\n\r\n';
  assert.deepEqual(parseFollows(csv), { entries: [{ handle: '@alice@a.test' }, { handle: '@bob@b.test' }], skipped: 0 });
  assert.deepEqual(parseFollows(`@alice@a.test\n${B}\nnonsense\n`), { entries: [{ handle: '@alice@a.test' }, { actor: B }], skipped: 1 }, 'one account per line');
});
