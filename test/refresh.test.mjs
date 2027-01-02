import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEvery, createPoller, SOONEST, LATEST } from '../src/core/refresh.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.parse('2027-01-02T12:00:00Z');
// Dates of `n` posts, one every `gap`, the newest `gap` ago.
const posts = (n, gap, now = NOW) => Array.from({ length: n }, (_, i) => new Date(now - (i + 1) * gap).toISOString());

test('checks accounts in proportion to the square root of how often they post', () => {
  assert.equal(checkEvery(posts(20, HOUR), NOW), 5 * MIN, 'hourly');
  assert.equal(checkEvery(posts(20, HOUR / 4), NOW), 2.5 * MIN, 'four times as often, checked twice as often');
  assert.equal(checkEvery(posts(20, MIN), NOW), SOONEST, 'never more often than every 2 minutes');
  assert.equal(checkEvery(posts(20, 24 * HOUR), NOW), 5 * MIN * Math.sqrt(24), 'daily: about every 25 minutes');
  assert.equal(checkEvery(posts(20, 7 * 24 * HOUR), NOW), LATEST, 'weekly: at most every hour');
  assert.equal(checkEvery([], NOW), LATEST, 'no posts');
  assert.equal(checkEvery(['not a date'], NOW), LATEST);
  assert.ok(checkEvery(posts(20, HOUR), NOW + 24 * HOUR) > checkEvery(posts(20, HOUR), NOW), 'a silence slows the checks down');
});

// A clock whose timers run only when it is moved forward, with the checks each timer starts settled in between.
function clock() {
  let t = NOW;
  const timers = new Set();
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      const h = { fn, at: t + ms };
      timers.add(h);
      return h;
    },
    clearTimer: h => timers.delete(h),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await new Promise(r => setImmediate(r));
        const next = [...timers].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        timers.delete(next);
        t = next.at;
        next.fn();
      }
      t = end;
    },
  };
}

function poller(c, checkOf) {
  const checks = [];
  const p = createPoller({
    now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, random: () => 0.5,
    check: async key => {
      checks.push([key, (c.now() - NOW) / MIN]);
      return checkOf(key, c.now());
    },
  });
  return { p, checks, of: key => checks.filter(([k]) => k === key).map(([, at]) => at) };
}

test('checks busy accounts more often than quiet ones', async () => {
  const c = clock();
  const { p, of } = poller(c, (key, now) => (key === 'busy' ? posts(20, HOUR / 4, now) : posts(20, 24 * HOUR, now)));
  p.track('busy', posts(20, HOUR / 4));
  p.track('quiet', posts(20, 24 * HOUR));
  await c.advance(HOUR);
  assert.equal(of('busy').length, 24, 'every 2.5 minutes');
  assert.deepEqual(of('quiet').map(m => Math.round(m)), [24, 49], 'about every 25 minutes');
});

test('checks nothing while paused, and what is overdue as soon as it resumes', async () => {
  const c = clock();
  const { p, of } = poller(c, (key, now) => posts(20, HOUR, now));
  p.track('a', posts(20, HOUR));
  await c.advance(6 * MIN);
  assert.deepEqual(of('a'), [5]);
  p.pause();
  await c.advance(HOUR);
  assert.deepEqual(of('a'), [5], 'a hidden tab checks nothing');
  p.resume();
  await c.advance(0);
  assert.deepEqual(of('a'), [5, 66], 'the overdue check runs at once');
  await c.advance(5 * MIN);
  assert.deepEqual(of('a'), [5, 66, 71]);
  p.stop();
  await c.advance(HOUR);
  assert.equal(of('a').length, 3);
});

test('waits twice as long after each failed check, up to an hour, and recovers', async () => {
  const c = clock();
  let failing = true;
  const { p, of } = poller(c, (key, now) => {
    if (failing) throw new Error('down');
    return posts(20, HOUR, now);
  });
  p.track('a', posts(20, HOUR));
  await c.advance(4 * HOUR);
  assert.deepEqual(of('a'), [5, 15, 35, 75, 135, 195]);
  failing = false;
  await c.advance(HOUR);
  assert.deepEqual(of('a').slice(6, 9), [255, 260, 265]);
});

test('a key tracked again starts over', async () => {
  const c = clock();
  const { p, of } = poller(c, (key, now) => posts(20, 24 * HOUR, now));
  p.track('a', posts(20, 24 * HOUR));
  assert.equal(p.nextAt('a'), NOW + 5 * MIN * Math.sqrt(24));
  p.track('a', posts(20, HOUR));
  await c.advance(6 * MIN);
  assert.deepEqual(of('a'), [5]);
  assert.equal(p.nextAt('missing'), null);
});

test('an untracked key is checked no more, also when its check is running', async () => {
  const c = clock();
  let release;
  const { p, of } = poller(c, key => (key === 'slow' ? new Promise(r => { release = r; }) : posts(20, HOUR, c.now())));
  p.track('a', posts(20, HOUR));
  p.track('slow', posts(20, HOUR));
  await c.advance(6 * MIN);
  assert.deepEqual([of('a'), of('slow')], [[5], [5]]);
  p.untrack('a');
  p.untrack('slow');
  release(posts(20, HOUR, c.now()));
  await c.advance(HOUR);
  assert.deepEqual([of('a'), of('slow')], [[5], [5]]);
  assert.equal(p.nextAt('slow'), null);
});
