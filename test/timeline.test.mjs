import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTimeline } from '../src/core/timeline.js';

const item = (object, day, extra = {}) => ({ object, published: `2027-01-${String(day).padStart(2, '0')}T00:00:00Z`, ...extra });
const objects = t => t.visible().map(i => i.object);

test('shows everything once no source has more pages', () => {
  const t = createTimeline();
  t.add('a', [item('a3', 3), item('a1', 1)], false);
  t.add('b', [item('b2', 2)], false);
  assert.deepEqual(objects(t), ['a3', 'b2', 'a1']);
  assert.equal(t.limiting(), null);
});

test('holds back items that an unread page could still precede', () => {
  const t = createTimeline();
  t.add('a', [item('a9', 9), item('a8', 8)], true);
  t.add('b', [item('b7', 7), item('b2', 2)], false);
  assert.deepEqual(objects(t), ['a9', 'a8'], 'a may have items between 8 and 7');
  assert.equal(t.limiting(), 'a');
  t.add('a', [item('a5', 5)], true);
  assert.deepEqual(objects(t), ['a9', 'a8', 'b7', 'a5']);
  t.add('a', [item('a1', 1)], false);
  assert.deepEqual(objects(t), ['a9', 'a8', 'b7', 'a5', 'b2', 'a1']);
});

test('keeps items that are already shown when a new source moves the horizon above them', () => {
  const t = createTimeline();
  t.add('a', [item('a3', 3), item('a1', 1)], false);
  t.add('b', [item('b9', 9), item('b8', 8)], true);
  assert.deepEqual(objects(t), ['b9', 'b8']);
  assert.deepEqual(t.visible(i => i.object === 'a3').map(i => i.object), ['b9', 'b8', 'a3']);
});

test('fetches the source with the newest oldest item first', () => {
  const t = createTimeline();
  t.add('a', [item('a4', 4)], true);
  t.add('b', [item('b6', 6)], true);
  t.add('c', [item('c9', 9)], false);
  assert.equal(t.limiting(), 'b');
  assert.deepEqual(objects(t), ['c9', 'b6']);
});

test('asks for the next page of a source whose page was empty', () => {
  const t = createTimeline();
  t.add('a', [item('a4', 4)], false);
  t.add('b', [], true);
  assert.deepEqual(objects(t), []);
  assert.equal(t.limiting(), 'b');
});

test('keeps an object that several sources share at its newest', () => {
  const t = createTimeline();
  t.add('a', [item('post', 1, { create: true })], false);
  t.add('b', [item('post', 5, { boost: true })], false);
  t.add('c', [item('post', 3, { boost: true })], false);
  assert.deepEqual(t.visible().map(i => [i.object, i.source, i.boost]), [['post', 'b', true]]);
  assert.equal(t.size, 1);
});

test('knows which sources boosted an object, newest boost first', () => {
  const t = createTimeline();
  t.add('a', [item('post', 1, { create: true })], false);
  t.add('b', [item('post', 5, { boost: true }), item('post', 2, { boost: true })], false);
  t.add('c', [item('post', 3, { boost: true })], false);
  t.refresh('d', [item('post', 4, { boost: true })]);
  assert.deepEqual(t.boosters('post'), ['b', 'd', 'c'], 'a wrote the post, and b boosted it twice');
  t.remove('d');
  assert.deepEqual(t.boosters('post'), ['b', 'c']);
  assert.deepEqual(t.boosters('unknown'), []);
});

test('treats items without a date as the oldest', () => {
  const t = createTimeline();
  t.add('a', [{ object: 'undated' }, item('a2', 2)], false);
  assert.deepEqual(objects(t), ['a2', 'undated']);
});

test('puts the new items of a first page read again on top, without touching the pages still to read', () => {
  const t = createTimeline();
  t.add('a', [item('a5', 5), item('a4', 4)], true);
  t.add('b', [item('b3', 3)], false);
  assert.equal(t.refresh('b', [item('b9', 9), item('b3', 3)]), 1, 'one item b did not have');
  assert.deepEqual(objects(t), ['b9', 'a5', 'a4'], 'b3 still waits for the next page of a');
  assert.equal(t.limiting(), 'a');
  assert.equal(t.refresh('b', [item('b9', 9), item('b3', 3)]), 0);
  assert.equal(t.refresh('c', [item('c8', 8)]), 1, 'a source read only by refreshing has no more pages');
  assert.deepEqual(objects(t), ['b9', 'c8', 'a5', 'a4']);
});

test('drops a source, and keeps what other sources hold of it at their newest', () => {
  const t = createTimeline();
  t.add('a', [item('a5', 5), item('shared', 4, { id: 'a-boost' }), item('a1', 1)], false);
  t.add('b', [item('shared', 3, { id: 'b-boost' }), item('b2', 2)], true);
  t.add('c', [item('shared', 6, { id: 'c-boost' })], false);
  assert.deepEqual(t.visible().map(i => [i.object, i.source]), [['shared', 'c'], ['a5', 'a'], ['b2', 'b']], 'b may hold posts older than 2');
  t.remove('c');
  assert.deepEqual(t.visible().map(i => [i.object, i.source]), [['a5', 'a'], ['shared', 'a'], ['b2', 'b']], 'the boost by a is newer than the one by b');
  t.remove('b');
  assert.deepEqual(objects(t), ['a5', 'shared', 'a1'], 'b no longer holds anything back');
  t.remove('a');
  t.remove('missing');
  assert.deepEqual([objects(t), t.size, t.limiting()], [[], 0, null]);
});
