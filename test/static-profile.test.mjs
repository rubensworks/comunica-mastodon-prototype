import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createClient } from '../src/app/data.js';

// A profile made of plain files, served as application/json like most static hosts do.
async function staticHost() {
  const server = createServer((req, res) => {
    const doc = files[req.url];
    res.writeHead(doc ? 200 : 404, { 'content-type': 'application/json' });
    res.end(doc ? JSON.stringify({ '@context': 'https://www.w3.org/ns/activitystreams', ...doc }) : '{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const B = `http://127.0.0.1:${server.address().port}`;
  const files = {
    '/actor.json': { id: `${B}/actor.json`, type: 'Person', preferredUsername: 'static', name: 'Static', outbox: `${B}/outbox.json` },
    '/outbox.json': {
      id: `${B}/outbox.json`, type: 'OrderedCollection', totalItems: 2, orderedItems: [
        { id: `${B}/a/2`, type: 'Create', actor: `${B}/actor.json`, published: '2027-01-02T00:00:00Z', object: `${B}/notes/2.json` },
        { id: `${B}/a/1`, type: 'Create', actor: `${B}/actor.json`, published: '2027-01-01T00:00:00Z', object: { id: `${B}/notes/1.json`, type: 'Note', attributedTo: `${B}/actor.json`, content: 'Embedded', published: '2027-01-01T00:00:00Z' } },
      ],
    },
    '/notes/2.json': { id: `${B}/notes/2.json`, type: 'Note', attributedTo: `${B}/actor.json`, content: 'Linked', published: '2027-01-02T00:00:00Z' },
  };
  return { B, close: () => server.close() };
}

test('reads a profile and its posts from a static host that serves application/json', async t => {
  const h = await staticHost();
  t.after(h.close);
  const c = createClient({ proxy: null });
  const p = await c.profile(`${h.B}/actor.json`);
  assert.equal(p.name, 'Static');
  const ob = await c.outbox(p.outbox);
  const pg = await c.page(ob.first);
  assert.deepEqual(pg.items.map(i => [i.object, i.create]), [[`${h.B}/notes/2.json`, true], [`${h.B}/notes/1.json`, true]]);
  assert.equal(pg.notes.get(`${h.B}/notes/1.json`).content, 'Embedded');
  assert.equal(pg.notes.has(`${h.B}/notes/2.json`), false, 'a linked post is read on its own');
  assert.equal((await c.note(`${h.B}/notes/2.json`)).content, 'Linked');
});
