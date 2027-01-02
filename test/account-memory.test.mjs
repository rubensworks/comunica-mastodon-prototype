import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountMemory, keptInfo } from '../src/core/account-memory.js';

const fakeStorage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
};

test('remembers accounts for a day, across instances that share the storage', () => {
  const storage = fakeStorage();
  let t = 1000;
  const now = () => t;
  const a = accountMemory(storage, { now });
  a.set('https://a.test/users/x', { info: { name: 'X' }, first: 'https://a.test/users/x/outbox?page=true' });
  a.set('https://b.test/users/y', { why: 'is gone' });
  a.flush();
  const b = accountMemory(storage, { now });
  assert.deepEqual(b.get('https://a.test/users/x'), { info: { name: 'X' }, first: 'https://a.test/users/x/outbox?page=true', at: 1000 });
  assert.equal(b.get('https://b.test/users/y').why, 'is gone');
  t += 24 * 60 * 60 * 1000;
  assert.equal(b.get('https://a.test/users/x'), null, 'a day later it is read again');
  b.flush();
  assert.equal(storage.data.get('traversodon:accounts'), '{}', 'and expired entries are dropped from the storage');
});

test('batches writes, and forgets entries', async () => {
  const storage = fakeStorage();
  const m = accountMemory(storage, { delay: 5 });
  m.set('x', { first: 'p' });
  m.set('y', { first: 'q' });
  assert.equal(storage.data.size, 0, 'nothing is written at once');
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(Object.keys(JSON.parse(storage.data.get('traversodon:accounts'))), ['x', 'y']);
  m.forget('x');
  m.flush();
  assert.deepEqual(Object.keys(JSON.parse(storage.data.get('traversodon:accounts'))), ['y']);
});

test('works without storage, and with storage that throws or holds garbage', () => {
  const none = accountMemory(null);
  none.set('x', { first: 'p' });
  none.flush();
  assert.equal(none.get('x').first, 'p', 'kept for this visit');
  const broken = accountMemory({ getItem: () => 'not json', setItem: () => { throw new Error('quota'); } });
  broken.set('x', { first: 'p' });
  broken.flush();
  assert.equal(broken.get('x').first, 'p');
});

test('keeps only the display details of an actor', () => {
  assert.deepEqual(keptInfo({ actor: 'a', name: 'A', icon: 'i', summary: 'long', fields: [], handle: undefined, outbox: 'o' }), { actor: 'a', name: 'A', icon: 'i', outbox: 'o' });
  assert.equal(keptInfo(undefined), undefined);
});
