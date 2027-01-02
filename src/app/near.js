// Resolves once an element comes within half a screen of the viewport, so that its content is fetched only if it may be seen.
const waiting = new Map();
let observer = null;

export function whenNear(el, signal) {
  if (typeof IntersectionObserver === 'undefined') return Promise.resolve();
  observer ??= new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      observer.unobserve(e.target);
      for (const resolve of waiting.get(e.target) ?? []) resolve();
      waiting.delete(e.target);
    }
  }, { rootMargin: '50% 0px' });
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    waiting.set(el, [...(waiting.get(el) ?? []), resolve]);
    observer.observe(el);
    signal?.addEventListener('abort', () => {
      const rest = (waiting.get(el) ?? []).filter(r => r !== resolve);
      if (rest.length) waiting.set(el, rest);
      else {
        observer.unobserve(el);
        waiting.delete(el);
      }
      reject(signal.reason);
    }, { once: true });
  });
}
