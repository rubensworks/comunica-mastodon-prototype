import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/app/cards.js';
import { authorOf } from '../src/core/reach.js';

test('names no user for a Mastodon actor URL that holds only an account id', () => {
  const actor = 'https://mastodon.example/ap/users/116095357915260004';
  assert.equal(authorOf(`${actor}/statuses/117889823436131552`), 'mastodon.example');
  assert.equal(handle(actor), 'mastodon.example');
  assert.equal(handle(actor, { username: 'ivy' }), '@ivy@mastodon.example', 'until its server tells the username');
  assert.equal(authorOf('https://mastodon.example/users/bob/statuses/1'), '@bob@mastodon.example');
  assert.equal(handle('https://mastodon.example/users/bob'), '@bob@mastodon.example');
});
