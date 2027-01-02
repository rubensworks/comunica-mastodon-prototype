// When to check each account again for new posts.
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const SOONEST = 2 * MINUTE;
export const LATEST = 60 * MINUTE;
// How often an account that posts once an hour is checked.
const HOURLY = 5 * MINUTE;

// For a given number of requests, new posts show soonest on average when each account is checked in proportion to the
// square root of how often it posts: an account that posts four times as often is checked twice as often.
// The rate comes from the dates on its newest page, counted up to now, so a long silence slows the checks down.
export function checkEvery(times, now = Date.now()) {
  const t = times.map(d => (typeof d === 'number' ? d : Date.parse(d))).filter(Number.isFinite);
  if (!t.length) return LATEST;
  const perHour = t.length / (Math.max(now - Math.min(...t), SOONEST) / HOUR);
  return Math.min(LATEST, Math.max(SOONEST, HOURLY / Math.sqrt(perHour)));
}

// Checks each tracked key when its time comes, never while paused. `check` resolves to the dates on the key's newest
// page, which set its next check; a check that fails waits twice as long as the last time.
export function createPoller({ check, now = Date.now, random = Math.random, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const due = new Map();
  let timer = null;
  let paused = false;

  function arm() {
    clearTimer(timer);
    timer = null;
    if (paused) return;
    let at = Infinity;
    for (const d of due.values()) if (!d.running) at = Math.min(at, d.at);
    if (at < Infinity) timer = setTimer(fire, Math.max(0, at - now()));
  }

  function fire() {
    timer = null;
    const t = now();
    for (const [key, d] of due) if (!d.running && d.at <= t) run(key, d);
    arm();
  }

  async function run(key, d) {
    d.running = true;
    let every;
    try {
      every = checkEvery(await check(key), now());
    } catch {
      every = Math.min(LATEST, d.every * 2);
    }
    if (due.get(key) === d) plan(key, every);
  }

  // Spread a little, so that accounts read at the same time are not checked at the same time ever after.
  function plan(key, every) {
    due.set(key, { at: now() + every * (0.9 + 0.2 * random()), every, running: false });
    arm();
  }

  return {
    track: (key, times) => plan(key, checkEvery(times, now())),
    untrack(key) {
      due.delete(key);
      arm();
    },
    pause() {
      paused = true;
      arm();
    },
    resume() {
      paused = false;
      arm();
    },
    stop() {
      due.clear();
      arm();
    },
    nextAt: key => due.get(key)?.at ?? null,
  };
}
