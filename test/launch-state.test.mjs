import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAST_VIEW_KEY, launchEntries, launchState } from '../src/core/launch-state.js';
import { routeOf } from '../src/app/cards.js';

const fakeStorage = (init = {}) => {
  const data = new Map(Object.entries(init));
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
};
const valid = search => !!routeOf(new URLSearchParams(search));
const HOME = '?home=local';
const POST = '?post=https%3A%2F%2Fa.test%2Fusers%2Falice%2Fstatuses%2F1';
const PROFILE = '?profile=https%3A%2F%2Fa.test%2Fusers%2Falice';

test('keeps the views that lead to the current one, as the app history has them', () => {
  const storage = fakeStorage();
  const launch = launchState(storage, { valid });
  launch.show(0, HOME);
  launch.show(1, POST);
  launch.show(2, PROFILE);
  assert.deepEqual(launch.stack(), [HOME, POST, PROFILE]);
  launch.show(1, POST);
  assert.deepEqual(launch.stack(), [HOME, POST], 'going back drops the views after it');
  launch.show(1, PROFILE);
  assert.deepEqual(launch.stack(), [HOME, PROFILE], 'a view that replaces another takes its place');
  assert.deepEqual(launchState(storage, { valid }).stack(), [HOME, PROFILE], 'a later launch reads them');
  launch.exit();
  assert.deepEqual(launchState(storage, { valid }).stack(), [], 'the start page keeps no views');
});

test('keeps at most 20 views', () => {
  const launch = launchState(fakeStorage(), { valid });
  for (let i = 0; i < 25; i++) launch.show(i, `?post=https%3A%2F%2Fa.test%2F${i}`);
  assert.equal(launch.stack().length, 20);
  assert.equal(launch.stack().at(-1), '?post=https%3A%2F%2Fa.test%2F24');
});

test('remembers where the reader was in the last view only', () => {
  const storage = fakeStorage();
  const launch = launchState(storage, { valid });
  launch.show(0, HOME);
  launch.scrolled(POST, { url: 'https://a.test/1', top: 120, y: 900 });
  assert.equal(launch.spot(POST), null, 'a view that is not the last one keeps no spot');
  launch.scrolled(HOME, { url: 'https://a.test/1', top: 120.4, y: 900.7 });
  assert.deepEqual(launchState(storage, { valid }).spot(HOME), { search: HOME, url: 'https://a.test/1', top: 120, y: 901 });
  assert.equal(launch.spot(POST), null, 'nor for another address');
  launch.scrolled(HOME, { y: 0 });
  assert.equal(launch.spot(HOME), null, 'the top of the page is no spot');
  launch.scrolled(HOME, { y: 400 });
  assert.deepEqual(launch.spot(HOME), { search: HOME, y: 400 }, 'without a post on screen, how far the page was scrolled');
  launch.show(1, POST);
  assert.equal(launch.spot(POST), null, 'a new view starts at the top');
});

test('reads nothing it cannot trust from storage', () => {
  for (const raw of ['{', '[]', 'null', JSON.stringify({ stack: 'x' }), JSON.stringify({ stack: [HOME, '?nothing=1'] }), JSON.stringify({ stack: [HOME, 5] })]) {
    assert.deepEqual(launchState(fakeStorage({ [LAST_VIEW_KEY]: raw }), { valid }).stack(), [], raw);
  }
  const odd = fakeStorage({ [LAST_VIEW_KEY]: JSON.stringify({ stack: [HOME], spot: { search: HOME, url: 'javascript:alert(1)', top: 3, y: 'x' } }) });
  assert.equal(launchState(odd, { valid }).spot(HOME), null);
  const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  const launch = launchState(throwing, { valid });
  launch.show(0, HOME);
  assert.deepEqual(launch.stack(), [HOME], 'works without storage for the session');
});

test('brings the views back as history entries after the start page', () => {
  assert.deepEqual(launchEntries([HOME, POST], '/app/'), [
    { state: null, url: '/app/' },
    { state: { app: true, depth: 0 }, url: `/app/${HOME}` },
    { state: { app: true, depth: 1 }, url: `/app/${POST}` },
  ]);
  assert.deepEqual(launchEntries([], '/app/'), [{ state: null, url: '/app/' }]);
});
