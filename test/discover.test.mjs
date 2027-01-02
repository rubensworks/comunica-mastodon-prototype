import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../src/app/data.js';
import { createFollows } from '../src/app/follows.js';
import { accountMemory } from '../src/core/account-memory.js';
import { createTagIndex, rankFollows, tagKey } from '../src/core/discover.js';
import { startMockFediverse } from './mock-fediverse.mjs';

const at = iso => Date.parse(iso);

test('matches hashtags like Mastodon does', () => {
  assert.equal(tagKey('#Fediverse'), 'fediverse');
  assert.equal(tagKey('ＣＡＴＳ'), 'cats', 'full-width letters are the same tag');
  assert.equal(tagKey(' #x '), 'x');
});

test('ranks hashtags by the accounts that used them, then by posts, then by the latest', () => {
  const index = createTagIndex();
  const post = (url, author, day, tags) => index.add({ url, author, time: at(`2027-01-0${day}T00:00:00Z`), tags });
  post('a1', 'a', 1, ['#News', '#cats']);
  post('a2', 'a', 2, ['news']);
  post('a3', 'a', 3, ['#news']);
  post('b1', 'b', 2, ['#Cats', '#CATS']);
  post('c1', 'c', 3, ['#cats', '#rare']);
  post('c1', 'c', 3, ['#cats'], 'a post read twice counts once');
  assert.deepEqual(index.top().map(t => [t.name, t.accounts, t.posts]), [['cats', 3, 3], ['news', 1, 3], ['rare', 1, 1]]);
  assert.equal(index.top()[1].name, 'news', 'the most common way of writing it');
  assert.deepEqual(index.top({ since: at('2027-01-02T00:00:00Z') }).map(t => [t.key, t.accounts, t.posts]), [['cats', 2, 2], ['news', 1, 2], ['rare', 1, 1]]);
  assert.deepEqual(index.top({ limit: 1 }).map(t => t.key), ['cats']);
  assert.equal(index.has('b1', 'cats'), true);
  assert.equal(index.has('b1', 'news'), false);
  assert.equal(index.size, 5);
});

test('ranks accounts by how many of the lists follow them, then by how recently', () => {
  const lists = new Map([
    ['x', ['m', 'p', 'q', 'y']],
    ['y', ['q', 'm', 'x']],
    ['z', ['r', 'q', 'z']],
  ]);
  const ranked = rankFollows(lists, { exclude: new Set(['x', 'y', 'me']) });
  assert.deepEqual(ranked.map(r => [r.actor, r.via]), [['q', ['x', 'y', 'z']], ['m', ['x', 'y']], ['r', ['z']], ['p', ['x']]], 'the accounts already followed, and lists naming their own account, are left out; r was followed more recently than p');
});

test('reads the outboxes of the accounts a profile follows back to a date, with the hashtags of public posts', async t => {
  const mock = await startMockFediverse();
  t.after(mock.close);
  const c = createClient({ proxy: null });
  const memory = accountMemory(null);
  const follows = createFollows(c, { memory });
  const { me, followed, list } = await follows.start(mock.olga);
  assert.equal(me.name, 'Olga');
  assert.equal(followed.length, 7);
  assert.deepEqual(list, { listed: true, status: 200, total: 7 });
  const accounts = [me.actor, ...followed];
  const index = createTagIndex();
  const pages = [];
  await follows.sweep(accounts, at('2026-12-26T00:00:00Z'), (actor, pg) => {
    pages.push(actor);
    for (const i of pg?.items ?? []) if (i.create && pg.tags.has(i.object)) index.add({ url: i.object, author: actor, time: Date.parse(i.published), tags: pg.tags.get(i.object) });
  });
  assert.deepEqual(index.top({ since: at('2026-12-26T00:00:00Z') }).map(t => [t.name, t.accounts, t.posts]), [['cats', 2, 3], ['Fediverse', 2, 2]], 'unlisted posts and posts for followers are left out');
  const eve = follows.outbox(`${mock.S}/ap/eve`);
  assert.deepEqual([eve.pages, eve.more, new Date(eve.oldest).toISOString()], [1, true, '2026-12-24T12:00:00.000Z'], 'an outbox is read until its posts are older than the date');
  assert.equal(follows.outbox(`${mock.C}/users/carol`).why, 'only answers signed requests');
  assert.equal(follows.outbox(`${mock.B}/users/quinn`).why, null, 'an empty outbox is not a failure');
  assert.equal(follows.outbox(`${mock.C}/users/frank`).info.name, 'Frank', 'an actor that its server refuses is named by its API, and its open outbox read');
  assert.equal(memory.get(`${mock.B}/users/sam`).first, `${mock.B}/users/sam/outbox?page=true`, 'first pages are remembered, as the home timeline does');
  assert.equal(memory.get(`${mock.C}/users/carol`).why, 'only answers signed requests');

  await follows.sweep(accounts, -Infinity);
  assert.deepEqual([follows.outbox(`${mock.S}/ap/eve`).pages, follows.outbox(`${mock.S}/ap/eve`).more], [3, false], 'and further back on demand, to its end');
  const c2 = createClient({ proxy: null });
  const remembered = createFollows(c2, { memory });
  await remembered.start(mock.olga);
  const before = c2.fetcher.log.length;
  await remembered.sweep(followed, at('2026-12-26T00:00:00Z'));
  const asked = c2.fetcher.log.slice(before).map(e => e.url);
  assert.ok(!asked.includes(`${mock.B}/users/sam`) && !asked.includes(`${mock.B}/users/sam/outbox`), 'a remembered account goes straight to its first page');
  assert.ok(asked.includes(`${mock.B}/users/sam/outbox?page=true`));
  assert.ok(!asked.some(u => u.includes('/users/carol')), 'and one that could not be read is not asked again');
});

test('reads whom the followed accounts follow, a page at a time, and which of them hide it', async t => {
  const mock = await startMockFediverse();
  t.after(mock.close);
  const c = createClient({ proxy: null });
  const follows = createFollows(c);
  const { me, followed } = await follows.start(mock.olga);
  await follows.deepen(followed);
  const state = a => {
    const s = follows.list(a);
    return { members: s.members.map(m => m.split('/').pop()), total: s.total, more: s.more, hidden: s.hidden, why: s.why };
  };
  assert.deepEqual(state(`${mock.B}/users/sam`), { members: ['dan', 'bob'], total: 3, more: true, hidden: false, why: null });
  assert.deepEqual(state(`${mock.B}/users/quinn`), { members: ['dan', 'rita'], total: 2, more: false, hidden: false, why: null });
  assert.deepEqual(state(`${mock.B}/users/pia`), { members: [], total: 4, more: false, hidden: true, why: null }, 'a list that states its size but names nobody is hidden');
  assert.deepEqual(state(`${mock.S}/ap/eve`), { members: [], total: 0, more: false, hidden: false, why: null }, 'an empty list is not hidden');
  assert.equal(state(`${mock.C}/users/frank`).why, 'only answers signed requests');
  assert.equal(state(`${mock.C}/users/carol`).why, 'only answers signed requests');
  const exclude = new Set([me.actor, ...followed]);
  const rank = () => rankFollows(new Map(followed.map(a => [a, follows.list(a).members])), { exclude }).map(r => [r.actor.split('/').pop(), r.via.length]);
  assert.deepEqual(rank(), [['dan', 2], ['bob', 1], ['rita', 1]]);
  const asked = c.fetcher.log.length;
  await follows.deepen(followed);
  assert.equal(c.fetcher.log.length - asked, 1, 'only the list with more pages is read further');
  assert.deepEqual(rank(), [['dan', 2], ['rita', 2], ['bob', 1]]);
  assert.equal(follows.list(`${mock.B}/users/sam`).more, false);
  assert.equal((await c.author(`${mock.B}/users/bob`, { priority: 'normal' })).discoverable, false, 'bob opted out of discovery');
  assert.equal((await c.author(`${mock.B}/users/rita`, { priority: 'normal' })).discoverable, true);
  assert.equal((await c.author(`${mock.B}/users/dan`, { priority: 'normal' })).discoverable, undefined);
});

test('reads the accounts of a list kept in the browser, and looks up handles that have no actor yet', async t => {
  const mock = await startMockFediverse();
  t.after(mock.close);
  const sam = `${mock.B}/users/sam`;
  const pia = `${mock.B}/users/pia`;
  const client = { ...createClient({ proxy: null }), webfinger: async h => (h === '@sam@b.test' ? sam : null) };
  const follows = createFollows(client);
  const resolved = [];
  const started = await follows.start('local', {
    entries: [{ actor: pia }, { handle: '@sam@b.test' }, { handle: '@nobody@b.test' }, { actor: sam, handle: '@sam@b.test' }],
    resolve: (h, actor) => resolved.push([h, actor]),
  });
  assert.equal(started.me, null, 'no profile');
  assert.deepEqual(started.followed.sort(), [pia, sam]);
  assert.deepEqual(started.list.lost, ['@nobody@b.test']);
  assert.deepEqual(resolved, [['@sam@b.test', sam]], 'the list learns the actor of a handle');
  await follows.sweep(started.followed, at('2026-12-26T00:00:00Z'));
  assert.deepEqual([follows.outbox(sam).pages, follows.outbox(pia).pages], [1, 1]);
});

test('says why a list read in part stopped', async () => {
  const a = 'https://x.test/users/a';
  const pages = {
    [`${a}/following`]: { status: 200, members: ['https://x.test/users/b', 'https://x.test/users/c'], total: 30, next: `${a}/following?page=2` },
    [`${a}/following?page=2`]: { status: 429, members: [], total: null, next: null },
  };
  const client = { members: async url => pages[url], statusOf: () => 429, author: async () => null };
  const follows = createFollows(client, { memory: { get: () => ({ info: { following: `${a}/following` } }) } });
  await follows.deepen([a]);
  assert.equal(follows.list(a).left, 14, 'the rest of the list, at 2 per page');
  await follows.deepen([a]);
  const s = follows.list(a);
  assert.deepEqual([s.members.length, s.more, s.why, s.cut, s.left], [2, false, null, 'asked for fewer requests (HTTP 429)', 0]);
});

test('stops asking a server that answered 429, and keeps what it read before', async () => {
  const x = 'https://x.test/users';
  const asked = [];
  const pages = {
    [`${x}/a/outbox?page=1`]: { status: 200, items: [{ create: true, object: `${x}/a/1`, published: '2027-01-01T00:00:00Z' }], notes: new Map(), next: `${x}/a/outbox?page=2` },
    [`${x}/a/outbox?page=2`]: { status: 429 },
  };
  const client = {
    async profile() { return { actor: `${x}/me`, following: `${x}/me/following` }; },
    async members(url, { onPage = () => {} } = {}) {
      asked.push(url);
      if (url === `${x}/me/following`) {
        onPage([`${x}/a`, `${x}/b`], 40);
        return { status: 429, members: [`${x}/a`, `${x}/b`], total: 40 };
      }
      return { status: 200, members: [], total: 0 };
    },
    async author(actor) { return { actor, outbox: `${actor}/outbox`, following: `${actor}/following` }; },
    async outbox(url) { asked.push(url); return { status: 200, first: `${url}?page=1` }; },
    async page(url) { asked.push(url); return pages[url]; },
    async hashtags() { return new Map(); },
    statusOf: () => 429,
  };
  const follows = createFollows(client, { memory: null });
  const heard = [];
  const started = await follows.start(`${x}/me`, { onAccount: (actor, total) => heard.push([actor.split('/').pop(), total]) });
  assert.deepEqual(heard, [['a', 40], ['b', 40]], 'each account, with the size of the list');
  assert.deepEqual([started.followed.length, started.list.status, started.list.total], [2, 429, 40], 'a list stopped in part keeps the accounts read');
  asked.length = 0;
  await follows.sweep(started.followed, at('2026-12-01T00:00:00Z'));
  assert.equal(follows.outbox(`${x}/b`).why, 'asked for fewer requests (HTTP 429)');
  assert.deepEqual(asked, [], 'the server is not asked again');
  await follows.deepen(started.followed);
  assert.equal(follows.list(`${x}/a`).why, 'asked for fewer requests (HTTP 429)');
  assert.deepEqual(asked, []);
});

test('says which outboxes a server stopped before the date searched back to', async () => {
  const x = 'https://x.test/users';
  const pages = {
    [`${x}/a/outbox?page=1`]: { status: 200, items: [{ create: true, object: `${x}/a/1`, published: '2027-01-01T00:00:00Z' }], notes: new Map(), next: `${x}/a/outbox?page=2` },
    [`${x}/a/outbox?page=2`]: { status: 429 },
  };
  const client = {
    async author(actor) { return { actor, outbox: `${actor}/outbox` }; },
    async outbox(url) { return { status: 200, first: `${url}?page=1` }; },
    async page(url) { return pages[url]; },
    async hashtags() { return new Map(); },
    statusOf: () => 429,
  };
  const follows = createFollows(client, { memory: null });
  await follows.sweep([`${x}/a`], at('2026-12-01T00:00:00Z'));
  const s = follows.outbox(`${x}/a`);
  assert.deepEqual([s.pages, s.more, s.why, s.cut], [1, false, null, 'asked for fewer requests (HTTP 429)']);
});
