import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountMemory, keptInfo } from '../src/core/account-memory.js';

const fakeStorage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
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
  assert.equal(storage.data.get('traversodon:accounts:2'), '{}', 'and expired entries are dropped from the storage');
});

test('drops what earlier versions kept, which listed accounts named by id as unreadable', () => {
  const storage = fakeStorage();
  storage.setItem('traversodon:accounts', JSON.stringify({ 'https://a.test/ap/users/1': { why: 'only answers signed requests', at: Date.now() } }));
  const m = accountMemory(storage);
  assert.equal(m.get('https://a.test/ap/users/1'), null);
  assert.equal(storage.data.has('traversodon:accounts'), false);
});

test('batches writes, and forgets entries', async () => {
  const storage = fakeStorage();
  const m = accountMemory(storage, { delay: 5 });
  m.set('x', { first: 'p' });
  m.set('y', { first: 'q' });
  assert.equal(storage.data.size, 0, 'nothing is written at once');
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(Object.keys(JSON.parse(storage.data.get('traversodon:accounts:2'))), ['x', 'y']);
  m.forget('x');
  m.flush();
  assert.deepEqual(Object.keys(JSON.parse(storage.data.get('traversodon:accounts:2'))), ['y']);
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
