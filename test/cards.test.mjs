import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boostedLine, handle } from '../src/app/cards.js';
import { authorOf } from '../src/core/reach.js';

test('names no user for a Mastodon actor URL that holds only an account id', () => {
  const actor = 'https://mastodon.example/ap/users/116095357915260004';
  assert.equal(authorOf(`${actor}/statuses/117889823436131552`), 'mastodon.example');
  assert.equal(handle(actor), 'mastodon.example');
  assert.equal(handle(actor, { username: 'ivy' }), '@ivy@mastodon.example', 'until its server tells the username');
  assert.equal(authorOf('https://mastodon.example/users/bob/statuses/1'), '@bob@mastodon.example');
  assert.equal(handle('https://mastodon.example/users/bob'), '@bob@mastodon.example');
});

test('names up to three accounts that boosted a post, and counts the rest behind a button', t => {
  globalThis.location = new URL('https://app.example/');
  t.after(() => delete globalThis.location);
  const by = ['ann', 'bo', 'cy', 'di', 'ed'].map(u => ({ actor: `https://b.example/users/${u}`, name: u.toUpperCase() }));
  const words = html => html.replace(/<svg.*?<\/svg>/, '').replace(/<[^>]+>/g, '');
  assert.equal(boostedLine([]), '');
  assert.equal(words(boostedLine(by[0])), 'ANN boosted');
  assert.equal(words(boostedLine(by.slice(0, 2))), 'ANN and BO boosted');
  assert.equal(words(boostedLine(by.slice(0, 3))), 'ANN, BO and CY boosted');
  assert.equal(words(boostedLine(by)), 'ANN, BO and 3 more boosted');
  assert.match(boostedLine(by), /<button type="button" class="more-boosts" data-who="shares"/);
  assert.equal(words(boostedLine(by, { more: false })), 'ANN, BO, CY, DI and ED boosted');
  assert.match(boostedLine(by), new RegExp(`data-by="${by.map(b => b.actor).join(' ')}"`));
});
