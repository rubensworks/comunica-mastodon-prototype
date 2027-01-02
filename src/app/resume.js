// Where the reader is in a view, and putting them back there when the home screen app opens it again.
const POSTS = '#app .views article.status[data-url]';

// The first post on screen below the sticky bars and how far down it is, else how far the page is scrolled.
export function spotOnScreen() {
  const y = Math.round(scrollY);
  if (y < 40) return { y: 0 };
  const below = document.querySelector('#app .col-head')?.getBoundingClientRect().bottom ?? 0;
  for (const post of document.querySelectorAll(POSTS)) {
    const r = post.getBoundingClientRect();
    if (r.bottom > below + 8) return { url: post.dataset.url, top: Math.round(r.top), y };
  }
  return { y };
}

// As the view fills, scrolls the saved post back to where it was on screen, or the page as far as it was, and keeps it
// there a moment while more loads. The reader touching or scrolling the page stops it, as does not finding the spot.
export function restoreSpot(spot, { timeout = 20000, hold = 3000, every = 100, onStop = () => {} } = {}) {
  const ac = new AbortController();
  let until = performance.now() + timeout;
  let found = false;
  const stop = () => {
    if (ac.signal.aborted) return;
    ac.abort();
    clearInterval(timer);
    onStop(found);
  };
  for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown']) addEventListener(type, stop, { passive: true, signal: ac.signal });
  const timer = setInterval(() => {
    if (performance.now() > until) return stop();
    let by = null;
    if (spot.url) {
      const post = [...document.querySelectorAll(POSTS)].find(p => p.dataset.url === spot.url);
      if (post) by = post.getBoundingClientRect().top - spot.top;
    } else if (document.documentElement.scrollHeight - innerHeight >= spot.y) {
      by = spot.y - scrollY;
    }
    if (by === null) return;
    if (!found) {
      found = true;
      until = performance.now() + hold;
    }
    if (Math.abs(by) >= 1) scrollBy(0, by);
  }, every);
  return stop;
}
