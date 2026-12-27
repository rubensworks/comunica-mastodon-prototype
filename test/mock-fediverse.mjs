// Three tiny fake servers holding one thread, plus Mastodon-style REST and OAuth on the home server.
// A: home of the thread (context collection, REST API, OAuth). B: open server. C: requires signed requests.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const AS = 'https://www.w3.org/ns/activitystreams';

export async function startMockFediverse() {
  const servers = await Promise.all([0, 0, 0].map(() => listen()));
  const [A, B, C] = servers.map(s => `http://127.0.0.1:${s.address().port}`);
  const root = `${A}/users/alice/statuses/1`;
  const bob = `${B}/users/bob/statuses/2`;
  const carol = `${C}/users/carol/statuses/3`;
  const dan = `${B}/users/dan/statuses/4`;
  const ctx = `${A}/contexts/1-1`;
  const minute = { [root]: 0, [bob]: 1, [carol]: 2, [dan]: 3 };
  const at = id => `2026-12-01T10:0${minute[id] ?? 0}:00Z`;
  const note = (id, parent, text) => ({
    '@context': AS, id, type: 'Note', attributedTo: id.split('/statuses/')[0], content: `<p>${text}</p>`,
    inReplyTo: parent, context: ctx, published: at(id),
    replies: { id: `${id}/replies`, type: 'Collection', first: { type: 'CollectionPage', partOf: `${id}/replies`, next: `${id}/replies?page=2`, items: [] } },
  });
  const page = (id, items) => ({ '@context': AS, id: `${id}/replies?page=2`, type: 'CollectionPage', partOf: `${id}/replies`, items });
  const docs = {
    [root]: note(root, null, 'Root post by Alice'),
    [`${root}/replies`]: { '@context': AS, ...note(root, null, '').replies },
    [`${root}/replies?page=2`]: page(root, [bob, carol]),
    [bob]: note(bob, root, 'Bob replies to Alice'),
    [`${bob}/replies`]: { '@context': AS, ...note(bob, null, '').replies },
    [`${bob}/replies?page=2`]: page(bob, [dan]),
    [dan]: note(dan, bob, 'Dan replies to Bob without mentioning Alice'),
    [`${dan}/replies`]: { '@context': AS, ...note(dan, null, '').replies },
    [`${dan}/replies?page=2`]: page(dan, []),
    [ctx]: { '@context': AS, id: ctx, type: 'Collection', attributedTo: `${A}/users/alice`, first: { type: 'CollectionPage', partOf: ctx, items: [root, bob, carol] } },
  };
  const status = (id, uri, parentId, text, acct) => ({ id, uri, in_reply_to_id: parentId, content: `<p>${text}</p>`, created_at: at(uri), account: { acct } });
  const state = { codes: new Map(), tokens: new Set(), apps: 0 };

  const handle = which => async (req, res) => {
    const origin = { A, B, C }[which];
    const { pathname, searchParams } = new URL(req.url, origin);
    const full = origin + pathname + (searchParams.size ? `?${searchParams}` : '');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, accept');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return end(res, 204);
    const body = req.method === 'POST' ? await readBody(req) : null;
    const authed = state.tokens.has((req.headers.authorization ?? '').replace('Bearer ', ''));

    if (which === 'C') {
      if (pathname === '/api/v1/statuses/3/context') return json(res, 200, { ancestors: [status('1', root, null, 'Root post by Alice', 'alice')], descendants: [] });
      return json(res, 401, { error: 'Request not signed' });
    }
    if (docs[full]) {
      res.setHeader('cache-control', 'max-age=180, public');
      return json(res, 200, docs[full], 'application/activity+json');
    }
    if (which !== 'A') return json(res, 404, { error: 'Not found' });

    if (pathname === '/api/v1/statuses/1/context' && !authed) {
      return json(res, 200, { ancestors: [], descendants: [status('2', bob, '1', 'Bob replies to Alice', `bob@${hostOf(B)}`), status('3', carol, '1', 'Carol replies to Alice', `carol@${hostOf(C)}`)] });
    }
    if (pathname === '/api/v1/statuses/1') return json(res, 200, status('1', root, null, 'Root post by Alice', 'alice'));
    if (pathname === '/api/v1/apps' && req.method === 'POST') {
      state.apps++;
      return json(res, 200, { client_id: 'cid', client_secret: 'csecret', redirect_uri: body.redirect_uris });
    }
    if (pathname === '/oauth/authorize') {
      const code = `code${state.codes.size}`;
      state.codes.set(code, searchParams.get('code_challenge'));
      res.statusCode = 302;
      res.setHeader('location', `${searchParams.get('redirect_uri')}?code=${code}&state=${searchParams.get('state')}`);
      return res.end();
    }
    if (pathname === '/oauth/token' && req.method === 'POST') {
      const challenge = state.codes.get(body.code);
      const ok = challenge && createHash('sha256').update(body.code_verifier).digest('base64url') === challenge && body.client_secret === 'csecret';
      if (!ok) return json(res, 400, { error: 'invalid_grant' });
      state.tokens.add('tok');
      return json(res, 200, { access_token: 'tok', token_type: 'Bearer', scope: body.scope });
    }
    if (pathname === '/oauth/revoke') {
      state.tokens.delete(body.token);
      return json(res, 200, {});
    }
    if (!authed) return json(res, 401, { error: 'The access token is invalid' });
    if (pathname === '/api/v2/search') {
      const q = searchParams.get('q');
      const map = { [root]: status('1', root, null, 'Root post by Alice', 'alice'), [carol]: status('3', carol, '1', 'Carol replies to Alice (fetched by your server)', `carol@${hostOf(C)}`) };
      return json(res, 200, { accounts: [], hashtags: [], statuses: map[q] ? [map[q]] : [] });
    }
    if (pathname === '/api/v1/statuses/1/context') {
      return json(res, 200, { ancestors: [], descendants: [status('2', bob, '1', 'Bob replies to Alice', `bob@${hostOf(B)}`), status('4', dan, '2', 'Dan replies to Bob', `dan@${hostOf(B)}`)] });
    }
    return json(res, 404, { error: 'Not found' });
  };
  servers[0].on('request', handle('A'));
  servers[1].on('request', handle('B'));
  servers[2].on('request', handle('C'));
  return { A, B, C, root, bob, carol, dan, ctx, state, close: () => Promise.all(servers.map(s => new Promise(r => s.close(r)))) };
}

const hostOf = url => new URL(url).host;
const listen = () => new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => resolve(s)); });
const end = (res, code) => { res.statusCode = code; res.end(); };
function json(res, code, data, type = 'application/json') {
  res.statusCode = code;
  res.setHeader('content-type', `${type}; charset=utf-8`);
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if ((req.headers['content-type'] ?? '').includes('json')) return JSON.parse(raw || '{}');
  return Object.fromEntries(new URLSearchParams(raw));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const m = await startMockFediverse();
  console.log(JSON.stringify({ A: m.A, B: m.B, C: m.C, root: m.root }));
}
