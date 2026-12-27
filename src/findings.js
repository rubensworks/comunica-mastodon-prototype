import { reasonFor } from './core/reasons.js';
import { $, esc, pct, CATS, catOf, renderThread } from './ui.js';

function prepareRecorded(t) {
  const parentOf = q => (q.parent >= 0 ? t.posts[q.parent] : undefined);
  const readable = t.rootStatus === 200;
  for (const p of t.posts) p.reason = p.parent === -1 ? 'root' : null;
  for (const p of t.posts) if (p.reason !== 'root') p.reason = reasonFor(p, parentOf, readable);
  return t;
}

function summarize(threads) {
  const readable = threads.filter(t => t.rootStatus === 200);
  const replies = readable.flatMap(t => t.posts.filter(p => p.reason !== 'root'));
  const by = k => replies.filter(p => p.reason === k).length;
  const signedHosts = new Set(threads.flatMap(t => t.posts.filter(p => p.reason === 'signed-fetch').map(p => p.host)));
  const withCtx = readable.filter(t => t.strategies.context?.available);
  const walkOnly = withCtx.reduce((n, t) => n + t.posts.filter(p => p.inWalk && !p.inContext).length, 0);
  const avg = (list, k) => (list.length ? Math.round(list.reduce((n, t) => n + (t.strategies[k]?.requests ?? 0), 0) / list.length) : 0);
  return {
    threads: threads.length, readable: readable.length, unreadable: threads.length - readable.length,
    replies: replies.length, walk: by('walk'), signed: by('signed-fetch'), parent: by('parent-unreachable'),
    signedHosts: signedHosts.size, walkOnly, ctxThreads: withCtx.length,
    ctxRequests: avg(withCtx, 'context'), walkRequests: avg(readable, 'walk'),
  };
}

function renderFindings(data) {
  const threads = data.threads.map(prepareRecorded);
  const s = summarize(threads);
  $('headline').textContent = `Anonymous clients reach ${pct(s.walk, s.replies)}% of a thread\u2019s replies by following its links`;
  $('lede').innerHTML = `We walked the reply links of ${s.threads} trending threads with <a href="https://comunica.dev/">Comunica</a>, reading each server\u2019s ActivityPub documents directly, and compared that with the list kept by the thread\u2019s home server. ${pct(s.signed, s.replies)}% of the replies sit on servers that only answer signed requests.`;
  $('figs').innerHTML = [
    [`${pct(s.walk, s.replies)}%`, `of ${s.replies} replies found by walking <code>replies</code> links`],
    [`${pct(s.signed, s.replies)}%`, `on ${s.signedHosts} servers that require signed requests`, true],
    [`${s.unreadable} of ${s.threads}`, 'threads whose root post itself needs a signed request'],
    [`${s.ctxRequests} vs ${s.walkRequests}`, 'average requests: home server\u2019s list vs reply walk'],
    [`${s.walkOnly}`, `${s.walkOnly === 1 ? 'reply' : 'replies'} the walk found that the home server\u2019s list missed, across ${s.ctxThreads} threads with a list`],
  ].map(([b, t, hot]) => `<div class="fig${hot ? ' hot' : ''}"><b>${b}</b><span>${t}</span></div>`).join('');
  $('findings-title').textContent = `${s.threads} recorded threads`;
  $('findings-note').textContent = `Trending posts with 5 to 120 replies on ${data.trendSources.length} large Mastodon servers, recorded on ${data.collected}. Each bar is one thread: the share of its known replies by what the anonymous reply walk could do with them. Select a thread to see its tree.`;
  $('key').innerHTML = CATS.map(c => `<span style="--c:${c.c}">${c.label}</span>`).join('');
  const sorted = threads.map((t, i) => ({ t, i })).sort((a, b) => (b.t.rootStatus === 200) - (a.t.rootStatus === 200) || b.t.replies - a.t.replies);
  $('bars').innerHTML = sorted.map(({ t, i }) => {
    const replies = t.posts.filter(p => p.reason !== 'root');
    const segs = CATS.map(c => [c, replies.filter(p => catOf(p.reason) === c).length]).filter(([, n]) => n);
    const label = `${esc(t.rootHost)}<small>${esc(t.software ?? 'unknown software')}</small>`;
    if (t.rootStatus !== 200) {
      return `<button class="bar unreadable" data-i="${i}" aria-label="Thread on ${esc(t.rootHost)}: root not readable"><span class="label">${label}</span><span class="track" title="Root post answered HTTP ${t.rootStatus}"><em>Root post needs a signed request (HTTP ${esc(t.rootStatus)})</em></span><span class="n">${replies.length ? replies.length : '?'}</span></button>`;
    }
    return `<button class="bar" data-i="${i}" aria-label="Thread on ${esc(t.rootHost)} with ${replies.length} replies"><span class="label">${label}</span><span class="track">${segs.map(([c, n]) => `<i style="--c:${c.c};width:${(100 * n) / replies.length}%" title="${c.label}: ${n}"></i>`).join('')}</span><span class="n">${replies.length}</span></button>`;
  }).join('');
  $('bars').onclick = e => {
    const b = e.target.closest('.bar');
    if (b) location.hash = `thread-${b.dataset.i}`;
  };
  const show = () => {
    const m = location.hash.match(/^#thread-(\d+)$/);
    document.querySelectorAll('.bar').forEach(b => b.setAttribute('aria-current', String(!!m && b.dataset.i === m[1])));
    if (!m || !threads[m[1]]) return;
    const t = threads[m[1]];
    $('detail-band').hidden = false;
    renderThread($('detail'), { ...t, title: `Recorded thread on ${t.rootHost}`, recorded: true });
    $('detail-band').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  addEventListener('hashchange', show);
  show();
}

fetch('./data/threads.json')
  .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then(renderFindings)
  .catch(err => { $('findings-note').textContent = `Could not load recorded threads (${err.message}).`; });
