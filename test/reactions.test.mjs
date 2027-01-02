import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createClient } from '../src/app/data.js';

const AS = 'https://www.w3.org/ns/activitystreams';

// Documents keyed by URL, made once the server knows its origin. A number answers with that status.
async function serve(docsOf) {
  let docs = {};
  const server = createServer((req, res) => {
    const doc = docs[`${B}${req.url}`];
    const status = typeof doc === 'number' ? doc : doc ? 200 : 404;
    res.writeHead(status, { 'content-type': 'application/activity+json' });
    res.end(JSON.stringify(status === 200 ? { '@context': AS, ...doc } : {}));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const B = `http://127.0.0.1:${server.address().port}`;
  docs = docsOf(B);
  return { B, close: () => server.close() };
}

// Requests that reached a server, as the cache also logs what it answers.
const requests = c => c.fetcher.log.filter(e => !e.cached).length;

test('reads who liked and boosted a post from collections that list the activities, as Hermit Crab publishes them', async t => {
  const post = B => `${B}/ap/ann/posts/hello`;
  const { B, close } = await serve(B => ({
    [post(B)]: {
      id: post(B), type: 'Note', attributedTo: `${B}/ap/ann`, published: '2027-01-01T12:00:00Z', content: '<p>Hello</p>',
      replies: { id: `${post(B)}/replies`, type: 'OrderedCollection', totalItems: 3 },
      likes: { id: `${post(B)}/likes`, type: 'OrderedCollection', totalItems: 2 },
      shares: { id: `${post(B)}/shares`, type: 'OrderedCollection', totalItems: 1 },
    },
    [`${post(B)}/likes`]: {
      id: `${post(B)}/likes`, type: 'OrderedCollection', totalItems: 2,
      orderedItems: [
        { id: `${B}/users/cat#likes/2`, type: 'Like', actor: `${B}/users/cat`, object: post(B), published: '2027-01-01T12:10:00Z' },
        { id: `${B}/users/bob#likes/1`, type: 'Like', actor: `${B}/users/bob`, object: post(B), published: '2027-01-01T12:20:00Z' },
      ],
    },
    [`${post(B)}/shares`]: { id: `${post(B)}/shares`, type: 'OrderedCollection', totalItems: 1, first: `${post(B)}/shares/page/1` },
    [`${post(B)}/shares/page/1`]: {
      id: `${post(B)}/shares/page/1`, type: 'OrderedCollectionPage', partOf: `${post(B)}/shares`,
      orderedItems: [{ id: `${B}/users/dan/statuses/9/activity`, type: 'Announce', actor: `${B}/users/dan`, object: post(B) }],
    },
  }));
  t.after(close);
  const c = createClient({ proxy: null });
  const n = await c.note(post(B));
  assert.deepEqual([n.likes, n.shares, n.likesAt, n.sharesAt], [2, 1, `${post(B)}/likes`, `${post(B)}/shares`]);
  assert.deepEqual(n.replyCount, { count: 3, more: false }, 'the total the post embeds');
  const before = requests(c);
  assert.deepEqual(await c.replyTotal(n), { count: 3, more: false });
  assert.equal(requests(c), before, 'which needs no request');

  const likes = await c.reactions(n.likesAt);
  assert.deepEqual(likes.items.map(i => i.actor), [`${B}/users/bob`, `${B}/users/cat`], 'newest first');
  assert.deepEqual([likes.status, likes.total, likes.more], [200, 2, false]);
  const shares = await c.reactions(n.sharesAt);
  assert.deepEqual(shares.items.map(i => i.actor), [`${B}/users/dan`], 'from the first page');
});

test('says when a server publishes only the number of likes, and counts replies from the pages of Mastodon collections', async t => {
  const status = (B, id) => `${B}/users/ann/statuses/${id}`;
  // Mastodon embeds the first page of replies, which holds the replies of the author, and links to the others.
  const note = (B, id) => ({
    id: status(B, id), type: 'Note', attributedTo: `${B}/users/ann`, published: '2027-01-01T12:00:00Z', content: `<p>Post ${id}</p>`,
    likes: { id: `${status(B, id)}/likes`, type: 'Collection', totalItems: 485 },
    shares: { id: `${status(B, id)}/shares`, type: 'Collection', totalItems: 0 },
    replies: {
      id: `${status(B, id)}/replies`, type: 'Collection',
      first: { type: 'CollectionPage', partOf: `${status(B, id)}/replies`, next: `${status(B, id)}/replies?only_other_accounts=true&page=true`, items: [`${status(B, 10)}`] },
    },
  });
  const others = (B, id, items, next) => ({
    id: `${status(B, id)}/replies?only_other_accounts=true&page=true`, type: 'CollectionPage', partOf: `${status(B, id)}/replies`, items, ...next ? { next } : {},
  });
  const { B, close } = await serve(B => ({
    [`${B}/users/ann/outbox?page=true`]: {
      id: `${B}/users/ann/outbox?page=true`, type: 'OrderedCollectionPage',
      orderedItems: [1, 2].map(id => ({ id: `${status(B, id)}/activity`, type: 'Create', actor: `${B}/users/ann`, object: note(B, id) })),
    },
    [`${status(B, 1)}/likes`]: { id: `${status(B, 1)}/likes`, type: 'Collection', totalItems: 485 },
    [`${status(B, 1)}/shares`]: { id: `${status(B, 1)}/shares`, type: 'Collection', totalItems: 0 },
    [`${status(B, 1)}/replies?only_other_accounts=true&page=true`]: others(B, 1, [`${B}/users/bob/statuses/11`, `${B}/users/cat/statuses/12`]),
    [`${status(B, 2)}/replies?only_other_accounts=true&page=true`]: others(B, 2, [`${B}/users/bob/statuses/13`], `${status(B, 2)}/replies?page=2`),
    [`${status(B, 2)}/replies?page=2`]: { id: `${status(B, 2)}/replies?page=2`, type: 'CollectionPage', items: [`${B}/users/cat/statuses/14`], next: `${status(B, 2)}/replies?page=3` },
  }));
  t.after(close);
  const c = createClient({ proxy: null });
  const notes = await c.notesIn(`${B}/users/ann/outbox?page=true`);
  const [first, second] = [notes.get(status(B, 1)), notes.get(status(B, 2))];
  assert.deepEqual([first.likes, first.likesAt, first.replyCount], [485, `${status(B, 1)}/likes`, undefined]);

  const before = requests(c);
  assert.deepEqual(await c.replyTotal(first), { count: 3, more: false }, 'the reply of the author and the two of others');
  assert.equal(requests(c), before + 1, 'only the page of others is fetched, as the outbox page embeds the first');
  assert.deepEqual(await c.replyTotal(second), { count: 3, more: true }, 'a lower bound where more pages follow than the two it reads');
  assert.equal(requests(c), before + 3);

  assert.deepEqual(await c.reactions(first.likesAt), { status: 200, total: 485, items: [], more: false }, 'Mastodon lists no accounts');
  assert.deepEqual(await c.reactions(first.sharesAt), { status: 200, total: 0, items: [], more: false });
});

test('reads the actors of likes that a collection only links to, or lists as actors', async t => {
  const { B, close } = await serve(B => ({
    [`${B}/notes/1/likes`]: { id: `${B}/notes/1/likes`, type: 'Collection', totalItems: 2, items: [`${B}/likes/9`, `${B}/users/eve`] },
    [`${B}/likes/9`]: { id: `${B}/likes/9`, type: 'Like', actor: `${B}/users/fay`, object: `${B}/notes/1` },
    [`${B}/users/eve`]: { id: `${B}/users/eve`, type: 'Person', preferredUsername: 'eve' },
    [`${B}/notes/2/likes`]: 401,
  }));
  t.after(close);
  const c = createClient({ proxy: null });
  const likes = await c.reactions(`${B}/notes/1/likes`);
  assert.deepEqual(likes.items.map(i => [i.id, i.actor]), [[`${B}/likes/9`, undefined], [`${B}/users/eve`, undefined]]);
  assert.equal(await c.activityActor(`${B}/likes/9`), `${B}/users/fay`);
  assert.equal(await c.activityActor(`${B}/users/eve`), `${B}/users/eve`);
  assert.equal(await c.activityActor(`${B}/users/eve#likes/5`), `${B}/users/eve`, 'a Mastodon like, as PeerTube lists it');
  assert.equal(await c.activityActor(`${B}/missing`), null);
  assert.equal((await c.reactions(`${B}/notes/2/likes`)).status, 401);
});

test('counts replies from a collection that a post only links to, and stops asking a server that refuses', async t => {
  const { B, close } = await serve(B => ({
    [`${B}/notes/1`]: { id: `${B}/notes/1`, type: 'Note', attributedTo: `${B}/users/ann`, published: '2027-01-01T12:00:00Z', replies: `${B}/notes/1/replies` },
    [`${B}/notes/1/replies`]: { id: `${B}/notes/1/replies`, type: 'OrderedCollection', orderedItems: [`${B}/notes/3`, `${B}/notes/4`] },
    [`${B}/notes/2`]: { id: `${B}/notes/2`, type: 'Note', attributedTo: `${B}/users/ann`, published: '2027-01-01T12:00:00Z', replies: `${B}/notes/2/replies` },
    [`${B}/notes/2/replies`]: { id: `${B}/notes/2/replies`, type: 'OrderedCollection', orderedItems: [] },
  }));
  t.after(close);
  const c = createClient({ proxy: null });
  assert.deepEqual(await c.replyTotal(await c.note(`${B}/notes/1`)), { count: 2, more: false });
  assert.deepEqual(await c.replyTotal(await c.note(`${B}/notes/2`)), { count: 0, more: false }, 'an empty ordered list has no members');
  assert.equal(await c.replyTotal({ url: `${B}/notes/5` }), null, 'a post without replies collection');

  const refusing = await serve(B => ({
    [`${B}/notes/1/replies`]: 401,
    [`${B}/notes/2/replies`]: { id: `${B}/notes/2/replies`, type: 'OrderedCollection', totalItems: 1 },
  }));
  t.after(refusing.close);
  const R = refusing.B;
  assert.equal(await c.replyTotal({ url: `${R}/notes/1`, repliesAt: `${R}/notes/1/replies` }), null);
  const before = requests(c);
  assert.equal(await c.replyTotal({ url: `${R}/notes/2`, repliesAt: `${R}/notes/2/replies` }), null, 'the server refused before');
  assert.equal(requests(c), before);
});
