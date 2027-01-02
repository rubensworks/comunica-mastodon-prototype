import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTransfer, transferLink } from '../src/core/transfer.js';

const BASE = 'https://rubensworks.github.io/comunica-mastodon-prototype/?home=local#app-setting';
const follows = [{ actor: 'https://a.test/users/alice', handle: '@alice@a.test' }, { handle: '@zoë@b.test' }];

test('a link carries the follows, the profile and the thread list setting', () => {
  const link = transferLink(BASE, { follows, me: '@me@a.test', threadList: 'off' });
  assert.match(link, /^https:\/\/rubensworks\.github\.io\/comunica-mastodon-prototype\/#transfer=[A-Za-z0-9_-]+$/, 'on the start page, with no view');
  assert.deepEqual(readTransfer(link), { follows: [{ actor: 'https://a.test/users/alice', handle: '@alice@a.test' }, { actor: undefined, handle: '@zoë@b.test' }], me: '@me@a.test', threadList: 'off' });
  assert.deepEqual(readTransfer(`paste: ${link} `).me, '@me@a.test', 'found in pasted text');
});

test('leaves out what is not set', () => {
  assert.deepEqual(readTransfer(transferLink(BASE, { follows: [], threadList: 'maybe' })), { follows: [], me: '', threadList: null });
});

test('tells links it cannot read from text that holds none', () => {
  assert.equal(readTransfer('https://rubensworks.github.io/comunica-mastodon-prototype/'), null);
  assert.equal(readTransfer(''), null);
  assert.throws(() => readTransfer(transferLink(BASE, { follows }).slice(0, -20)), /damaged/);
  const other = `#transfer=${Buffer.from(JSON.stringify({ v: 2, follows: [] })).toString('base64url')}`;
  assert.throws(() => readTransfer(other), /nothing this version can read/);
});

test('drops entries of the wrong shape', () => {
  const raw = `#transfer=${Buffer.from(JSON.stringify({ v: 1, follows: [5, null, { actor: 7 }, { handle: '@a@b.test' }], me: { x: 1 } })).toString('base64url')}`;
  assert.deepEqual(readTransfer(raw), { follows: [{ actor: undefined, handle: '@a@b.test' }], me: '', threadList: null });
});
