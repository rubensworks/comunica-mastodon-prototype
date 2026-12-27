import { xray, QUERIES, REASONS, reasonFor } from './core/xray.js';
import { session, signIn, signOut, completeSignIn, resolveViaHome, instanceOrigin } from './auth.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const textOf = html => (html ? new DOMParser().parseFromString(html, 'text/html').body.textContent.trim() : '');

const CATS = [
  { k: 'walk', label: 'Found by walking reply links', c: 'var(--walk)' },
  { k: 'signed-fetch', label: 'Server requires signed requests', c: 'var(--signed)' },
  { k: 'parent-unreachable', label: 'An ancestor was unreachable', c: 'var(--parent)' },
  { k: 'not-listed', label: 'Not listed by parent\u2019s server', c: 'var(--listed)' },
  { k: 'gone', label: 'Deleted, error or unknown', c: 'var(--gone)', also: ['error', 'unknown', 'unchecked'] },
];
const SHORT = { walk: 'Walked', 'signed-fetch': 'Signed fetch only', 'parent-unreachable': 'Ancestor unreachable', 'not-listed': 'Not listed', gone: 'Deleted', error: 'Error or timeout', unknown: 'Position unknown', unchecked: 'Not checked' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const catOf = reason => CATS.find(c => c.k === reason || c.also?.includes(reason)) ?? CATS.at(-1);
const COLS = [
  { k: 'inContext', label: 'Home server\u2019s list', strat: 'context' },
  { k: 'inWalk', label: 'Reply walk', strat: 'walk' },
  { k: 'inOriginApi', label: 'Origin API', strat: 'origin-api' },
  { k: 'inHome', label: 'Your server', strat: 'home' },
];

// ---------- Recorded findings ----------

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

// ---------- Thread detail (recorded and live) ----------

function renderThread(el, t, { onViaHome } = {}) {
  const cols = COLS.filter(c => c.strat !== 'home' || t.strategies.home);
  const replies = t.posts.filter(p => p.reason !== 'root');
  const walked = replies.filter(p => p.inWalk).length;
  const signed = replies.filter(p => p.reason === 'signed-fetch').length;
  const strat = c => {
    const s = t.strategies[c.strat];
    if (!s) return '';
    if (!s.available) return `<div class="strat off"><h3>${c.label}</h3><b>Not available</b><small>${esc(s.reason)}</small></div>`;
    const extra = c.strat === 'walk' ? `, ${s.hosts} servers` : '';
    return `<div class="strat"><h3>${c.label}</h3><b>${s.count}</b><small>replies \u00b7 ${s.requests} request${s.requests === 1 ? '' : 's'}${extra} \u00b7 ${(s.ms / 1000).toFixed(1)} s</small></div>`;
  };
  const row = p => {
    const cat = catOf(p.reason);
    const isRoot = p.reason === 'root';
    const text = t.recorded ? '' : textOf(p.viaHome ? p.homeContent : p.content ?? p.apiContent ?? p.homeContent);
    const who = t.recorded
      ? `${isRoot ? 'Root post' : 'Reply'} on ${esc(p.host)}`
      : `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.author || p.host)}</a>`;
    const chip = isRoot
      ? `<span class="chip" style="--c:var(--ink);--cf:var(--bg)">Root post</span>`
      : `<span class="chip" style="--c:${cat.c}${cat.k === 'walk' ? ';--cf:var(--bg)' : ''}${cat.k === 'parent-unreachable' ? ';--cf:var(--ink)' : ''}">${esc(SHORT[p.reason] ?? p.reason)}</span>`;
    const cells = cols.map(c => {
      const yes = isRoot ? null : p[c.k] || (c.k === 'inHome' && p.viaHome);
      return `<span class="c ${yes ? 'yes' : 'no'}" aria-label="${c.label}: ${yes ? 'yes' : 'no'}">${isRoot ? '' : yes ? '\u2713' : '\u2013'}</span>`;
    }).join('');
    const via = p.viaHome ? '<span class="t via-tag">Fetched by your server</span>' : '';
    return `<div class="post" style="--d:${Math.min(p.depth ?? 0, 10)};--cols:${cols.length}"><span class="who">${who}${text ? `<span class="t">${esc(text.slice(0, 160))}${text.length > 160 ? '\u2026' : ''}</span>` : ''}${via}</span>${cells}${chip}</div>`;
  };
  const placed = t.posts.filter(p => p.placed !== false);
  const floating = t.posts.filter(p => p.placed === false);
  const hidden = !t.recorded && t.homeSession ? replies.filter(p => ['signed-fetch', 'parent-unreachable', 'error'].includes(p.reason) && !p.inHome && !p.viaHome) : [];
  el.innerHTML = `
    <h2>${esc(t.title)}</h2>
    <p>${t.rootStatus === 200
      ? `The reply walk reached <b>${walked} of ${replies.length}</b> known replies. ${signed} sit on servers that require signed requests.`
      : t.activityPub === false ? 'ActivityPub was not read, so only the origin API and your server are shown.'
      : `The root post answered HTTP ${esc(t.rootStatus)}, so neither the walk nor the home server\u2019s list could start.`}
      ${t.software ? `Root server runs ${esc(t.software)}.` : ''}</p>
    <div class="strats">${cols.map(strat).join('')}</div>
    ${hidden.length ? `<div class="notice via"><p>${hidden.length} replies could not be read anonymously. Your server can fetch them with its own signed requests. This imports them into your server, like opening them there would.</p><button type="button" id="via-home">Fetch ${hidden.length} via ${esc(new URL(t.homeSession.origin).host)}</button></div>` : ''}
    <div class="tree">
      <div class="post head" style="--cols:${cols.length}"><span class="who">Post</span>${cols.map(c => `<span class="c">${c.label}</span>`).join('')}<span>Reply walk result</span></div>
      ${placed.map(row).join('')}
      ${floating.length ? `<div class="group">Position in the thread unknown</div>${floating.map(row).join('')}` : ''}
    </div>`;
  if (hidden.length && onViaHome) $('via-home').onclick = () => onViaHome(hidden);
}

// ---------- Live mode ----------

let proxy = '';
async function detectProxy() {
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if (local) {
    const ok = await fetch(new URL('./proxy/health', location.href)).then(r => r.text()).then(t => t === 'ok').catch(() => false);
    if (ok) {
      proxy = new URL('./proxy?url=', location.href).href;
      $('proxy-url').value = proxy;
      $('proxy-status').textContent = 'Using the local proxy that serves this page.';
      return;
    }
  }
  proxy = localStorage.getItem('xray:proxy') ?? '';
  $('proxy-url').value = proxy;
  updateProxyStatus();
}
function updateProxyStatus(msg) {
  $('proxy-status').innerHTML = msg ?? (proxy
    ? `Using <code>${esc(proxy)}</code>.`
    : 'No proxy set. Mastodon\u2019s ActivityPub documents send no CORS headers, so a web page on another site can\u2019t read them. Without a proxy, only the origin API and your own server are shown. Run <code>npm run proxy</code> from the repository and use <code>http://localhost:8787/proxy?url=</code>.');
}
$('proxy-save').onclick = async () => {
  const value = $('proxy-url').value.trim();
  if (!value) {
    proxy = '';
    localStorage.removeItem('xray:proxy');
    return updateProxyStatus();
  }
  const ok = await fetch(new URL('/proxy/health', value)).then(r => r.ok).catch(() => false);
  if (!ok) return updateProxyStatus(`Could not reach <code>${esc(value)}</code>. Is <code>npm run proxy</code> running?`);
  proxy = value;
  localStorage.setItem('xray:proxy', value);
  updateProxyStatus();
};

function updateAuth() {
  const s = session();
  $('auth-form').hidden = !!s;
  $('sign-out').hidden = !s;
  $('auth-status').innerHTML = s
    ? `Signed in on <b>${esc(new URL(s.origin).host)}</b>. Your server\u2019s view of each thread is added, and it can fetch replies that need signed requests. Scopes: read statuses and search only.`
    : 'Sign in to add your server\u2019s view, and let it fetch the replies that need signed requests. Asks only for permission to read statuses and search.';
}
$('auth-form').onsubmit = async e => {
  e.preventDefault();
  const instance = $('instance').value.trim();
  if (!instance) return;
  $('sign-in').disabled = true;
  try {
    instanceOrigin(instance);
    await signIn(instance, $('post-url').value.trim());
  } catch (err) {
    $('auth-status').textContent = `Sign-in failed: ${err.message}`;
    $('sign-in').disabled = false;
  }
};
$('sign-out').onclick = async () => {
  await signOut();
  updateAuth();
};

const PHASES = [['root', 'Find root'], ['context', 'Home server\u2019s list'], ['walk', 'Walk replies'], ['origin-api', 'Origin API'], ['home', 'Your server'], ['probe', 'Check missing posts']];

const AP_PHASES = new Set(['context', 'walk', 'probe']);

async function runLive(url) {
  const s = session();
  const prog = $('live-progress');
  const hosts = new Map();
  let requests = 0;
  let phase = 'root';
  const done = new Set();
  let frame = 0;
  const paint = () => {
    frame = 0;
    prog.innerHTML = `<div class="phases">${PHASES.filter(([k]) => (k !== 'home' || s) && (proxy || !AP_PHASES.has(k))).map(([k, l]) => `<span class="${k === phase ? 'on' : done.has(k) ? 'done' : ''}">${l}</span>`).join('')}</div>
      <div class="hosts">${[...hosts].map(([h, v]) => `<span class="host ${v.bad === 401 || v.bad === 403 ? 's401' : v.bad ? 'serr' : ''}" title="${v.n} requests">${esc(h)} ${v.n}</span>`).join('')}</div>
      <div class="counter">${requests} requests to ${hosts.size} servers</div>`;
  };
  const schedule = () => { frame ||= requestAnimationFrame(paint); };
  prog.hidden = false;
  $('live-result').innerHTML = '';
  $('run').disabled = true;
  paint();
  try {
    const result = await xray(url, {
      proxy,
      activityPub: !!proxy,
      home: s,
      onPhase: p => { done.add(phase); phase = p; schedule(); },
      onRequest: (entry, stage) => {
        if (stage !== 'end') return;
        requests++;
        const h = hosts.get(entry.host) ?? { n: 0, bad: 0 };
        h.n++;
        if (entry.status !== 200 && entry.status !== 304) h.bad = entry.status;
        hosts.set(entry.host, h);
        schedule();
      },
    });
    done.add(phase);
    phase = '';
    paint();
    const view = { ...result, title: `Live thread on ${result.rootHost}`, homeSession: s };
    const draw = () => renderThread($('live-result'), view, {
      onViaHome: async list => {
        $('via-home').disabled = true;
        let got = 0;
        for (const p of list) {
          $('via-home').textContent = `Fetching ${++got} of ${list.length}\u2026`;
          const st = await resolveViaHome(s, p.url).catch(() => null);
          if (st) {
            p.viaHome = true;
            p.homeContent = st.content;
          }
        }
        draw();
      },
    });
    draw();
  } catch (err) {
    $('live-result').innerHTML = `<div class="notice"><p>The X-ray failed: ${esc(err.message)}</p></div>`;
  } finally {
    $('run').disabled = false;
  }
}

$('live-form').onsubmit = e => {
  e.preventDefault();
  runLive($('post-url').value.trim());
};

// ---------- How it works ----------

function renderHow() {
  $('reason-list').innerHTML = CATS.slice(1).map(c => `<li><b>${c.label}.</b> ${{
    'signed-fetch': 'The post\u2019s server returns 401 to unsigned requests (often called authorized fetch or secure mode). Only another server can sign.',
    'parent-unreachable': 'The post may be public, but the walk could not read a post above it, so it never saw the link down to this one.',
    'not-listed': 'Its parent was read, but the parent\u2019s server does not list this reply. Usually that server never received it.',
    gone: 'The post was deleted, the server failed or timed out, or the post\u2019s place in the thread is unknown.',
  }[c.k]}</li>`).join('');
  const ex = 'https://mastodon.social/users/alice/statuses/1';
  const qs = [
    ['Root post, and its context', QUERIES.post(ex)],
    ['Home server\u2019s list (one page)', QUERIES.contextItems('https://mastodon.social/contexts/1-1')],
    ['Reply walk (link traversal)', QUERIES.walk(ex)],
  ];
  $('queries').innerHTML = qs.map(([title, q], i) => `<div class="q"><header>${title}<button type="button" class="ghost" data-q="${i}">Copy</button></header><pre><code>${esc(q)}</code></pre></div>`).join('');
  $('queries').onclick = e => {
    const b = e.target.closest('button[data-q]');
    if (!b) return;
    navigator.clipboard.writeText(qs[b.dataset.q][1]).then(() => { b.textContent = 'Copied'; }, () => { b.textContent = 'Copy failed'; });
  };
}

// ---------- Boot ----------

renderHow();
updateAuth();
detectProxy();
completeSignIn().then(r => {
  updateAuth();
  if (r?.pendingUrl) {
    $('post-url').value = r.pendingUrl;
    location.hash = 'live';
  }
}, err => { $('auth-status').textContent = err.message; });
fetch('./data/threads.json')
  .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then(renderFindings)
  .catch(err => { $('findings-note').textContent = `Could not load recorded threads (${err.message}).`; });
