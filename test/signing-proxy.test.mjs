import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSetting, loadSetting, parseSetting, saveSetting, takeFromHash } from '../src/core/signing-proxy.js';

const SETTING = 'https://social.example/actor/proxy?token=1799057282.abc-_';

test('a setting is the proxy URL with its token', () => {
  assert.deepEqual(parseSetting(` ${SETTING} `), {
    base: 'https://social.example/actor/proxy',
    token: '1799057282.abc-_',
    prefix: 'https://social.example/actor/proxy?token=1799057282.abc-_&url=',
    health: 'https://social.example/actor/proxy/health?token=1799057282.abc-_',
  });
  assert.equal(parseSetting('https://social.example/actor/proxy/?token=t').base, 'https://social.example/actor/proxy');
  for (const value of ['', null, 'not a url', 'https://social.example/actor/proxy', 'ftp://social.example/?token=t']) {
    assert.equal(parseSetting(value), null, String(value));
  }
});

test('a link hands the setting over in its fragment, which is then removed', () => {
  const replaced = [];
  const history = { state: { app: true }, replaceState: (state, _, url) => replaced.push([state, url]) };
  const loc = hash => ({ hash, pathname: '/app/', search: '?home=x' });
  assert.equal(takeFromHash(loc(`#signing-proxy=${encodeURIComponent(SETTING)}`), history), SETTING);
  assert.equal(takeFromHash(loc(`#how&signing-proxy=${encodeURIComponent(SETTING)}`), history), SETTING);
  assert.deepEqual(replaced, [[{ app: true }, '/app/?home=x'], [{ app: true }, '/app/?home=x#how']]);
  assert.equal(takeFromHash(loc('#how'), history), null);
  assert.equal(takeFromHash(loc('#signing-proxy=%E0%A4%A'), history), null, 'a broken encoding');
  assert.equal(takeFromHash(loc('#signing-proxy=nonsense'), history), null, 'not a setting, though it is removed');
  assert.equal(replaced.length, 3);
});

test('the setting is stored, and broken storage is ignored', () => {
  const data = new Map();
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  assert.equal(loadSetting(storage), null);
  saveSetting(SETTING, storage);
  assert.equal(loadSetting(storage), SETTING);
  saveSetting(null, storage);
  assert.equal(loadSetting(storage), null);
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
  assert.equal(loadSetting(broken), null);
  saveSetting(SETTING, broken);
});

test('a check says until when the token is valid, or why the proxy refused', async () => {
  const setting = parseSetting(SETTING);
  const answer = (status, body) => async url => {
    assert.equal(url, setting.health);
    return new Response(body, { status });
  };
  assert.deepEqual(await checkSetting(setting, { fetch: answer(200, '{"actor":"a","expires":"2027-02-01T00:00:00.000Z"}') }),
    { ok: true, expires: new Date('2027-02-01T00:00:00.000Z') });
  assert.deepEqual(await checkSetting(setting, { fetch: answer(200, '{}') }), { ok: true, expires: null });
  assert.deepEqual(await checkSetting(setting, { fetch: answer(401, '{"error":"The token expired"}') }), { ok: false, error: 'The token expired' });
  assert.deepEqual(await checkSetting(setting, { fetch: answer(502, 'Bad gateway') }), { ok: false, error: 'HTTP 502' });
  assert.deepEqual(await checkSetting(setting, { fetch: async () => { throw new TypeError('Failed to fetch'); } }),
    { ok: false, error: 'Could not reach social.example' });
});
