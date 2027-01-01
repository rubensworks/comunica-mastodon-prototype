import { xray, QUERIES } from './core/xray.js';
import { session, signIn, signOut, completeSignIn, resolveViaHome, instanceOrigin } from './auth.js';
import { $, esc, CATS, REASON_TEXT } from './ui.js';
import { createFeed } from './feed.js';
import { EXAMPLES } from './examples.js';
import { HOSTED_PROXY } from './config.js';

const REPO = 'https://github.com/rubensworks/comunica-mastodon-prototype';
const healthy = url => fetch(new URL('/proxy/health', url), { signal: AbortSignal.timeout(5000) }).then(r => r.ok).catch(() => false);

// Comunica mode needs a proxy: Mastodon sends no CORS headers on ActivityPub documents.
let proxy = '';
let proxyChecked = false;
let proxyReady = Promise.resolve();
const detectProxy = () => (proxyReady = findProxy());
async function findProxy() {
  const candidates = [
    /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && ['local', new URL('./proxy?url=', location.href).href],
    localStorage.getItem('xray:proxy') && ['saved', localStorage.getItem('xray:proxy')],
    HOSTED_PROXY && ['hosted', HOSTED_PROXY],
  ].filter(Boolean);
  for (const [kind, url] of candidates) {
    if (await healthy(url)) {
      setProxy(url, kind);
      return;
    }
  }
  const failed = candidates.filter(([kind]) => kind !== 'local').map(([, u]) => `<code>${esc(u)}</code>`);
  setProxy('', '', failed.length ? `Could not reach ${failed.join(' or ')}.` : '');
}
function setProxy(url, kind, problem = '') {
  proxy = url;
  proxyChecked = true;
  $('proxy-url').value = kind === 'hosted' ? '' : url;
  $('proxy-url').placeholder = HOSTED_PROXY || 'http://localhost:8787/proxy?url=';
  const where = { local: () => 'the local proxy that serves this page', saved: () => `<code>${esc(url)}</code>`, hosted: () => `the hosted proxy at <code>${esc(new URL(url).host)}</code>` }[kind]?.();
  $('proxy-status').innerHTML = url
    ? `Comunica mode uses ${where}. It only forwards public ActivityPub and JSON-LD documents.`
    : `${problem} No proxy is reachable, so Comunica mode can\u2019t run. Mastodon sends no CORS headers on ActivityPub documents, so browsers can\u2019t read them from another site. Run <code>npm start</code> from the <a href="${REPO}">repository</a> and use <code>http://localhost:8787/proxy?url=</code>, or host the proxy in <a href="${REPO}/tree/master/proxy"><code>proxy/</code></a>.`;
  renderMode();
}
$('proxy-save').onclick = async () => {
  const value = $('proxy-url').value.trim();
  if (!value) {
    localStorage.removeItem('xray:proxy');
    return detectProxy();
  }
  if (!(await healthy(value))) {
    $('proxy-status').innerHTML = `Could not reach <code>${esc(value)}</code>. Is <code>npm start</code> running?`;
    return;
  }
  localStorage.setItem('xray:proxy', value);
  setProxy(value, 'saved');
};

const noProxyWhy = () => (HOSTED_PROXY ? 'the hosted proxy can\u2019t be reached right now' : 'none is set up for this page');
const mode = () => (document.querySelector('input[name=mode]:checked')?.value ?? 'comunica');
function setMode(value) {
  $(value === 'api' ? 'mode-api' : 'mode-comunica').checked = true;
  renderMode();
}
function renderMode() {
  const note = $('mode-note');
  note.classList.toggle('warn', mode() === 'comunica' && proxyChecked && !proxy);
  note.innerHTML = mode() === 'api'
    ? 'Asks the post\u2019s server for the thread through its Mastodon API. Quick, but it only shows what that one server knows, not how the replies are linked across servers.'
    : proxy || !proxyChecked
      ? 'Comunica reads each server\u2019s ActivityPub documents in your browser and follows the reply links from server to server, like any anonymous client.'
      : `Comunica mode needs a proxy, and ${noProxyWhy()}. <a href="#proxy-setting">Set up a proxy</a> or switch to <b>Mastodon API only</b>.`;
}
document.querySelectorAll('input[name=mode]').forEach(r => { r.onchange = renderMode; });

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

const PHASES = [['root', 'Find root'], ['walk', 'Walk replies'], ['context', 'Home server\u2019s list'], ['origin-api', 'Origin API'], ['home', 'Your server'], ['probe', 'Check missing posts']];

const AP_PHASES = new Set(['context', 'walk', 'probe']);
const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

let currentRun = null;
let currentFeed = null;

async function runLive(url) {
  currentRun?.abort();
  currentFeed?.destroy();
  const run = currentRun = new AbortController();
  const live = () => currentRun === run;
  const comunica = mode() === 'comunica';
  if (comunica && !proxyChecked) {
    $('live-result').innerHTML = '<div class="notice"><p>Looking for a proxy\u2026</p></div>';
    await proxyReady;
    if (!live()) return;
  }
  if (comunica && !proxy) {
    $('live-progress').hidden = true;
    $('live-result').innerHTML = `<div class="notice need-proxy"><p><b>Comunica mode needs a proxy.</b> Mastodon servers don’t let browsers read their ActivityPub documents from another site, and ${noProxyWhy()}.</p>
      <div class="row"><button type="button" id="use-api">Use the Mastodon API instead</button><a class="ghost-link" href="#proxy-setting">Set up a proxy</a></div></div>`;
    $('use-api').onclick = () => { setMode('api'); start(url); };
    $('live-result').scrollIntoView({ behavior: smooth(), block: 'start' });
    return;
  }
  const s = session();
  const prog = $('live-progress');
  const hosts = new Map();
  let requests = 0;
  let phase = 'root';
  const done = new Set();
  let frame = 0;
  const paint = () => {
    frame = 0;
    prog.innerHTML = `<div class="phases">${PHASES.filter(([k]) => (k !== 'home' || s) && (comunica || !AP_PHASES.has(k))).map(([k, l]) => `<span class="${k === phase ? 'on' : done.has(k) ? 'done' : ''}">${l}</span>`).join('')}</div>
      <div class="hosts">${[...hosts].map(([h, v]) => `<span class="host ${v.bad === 401 || v.bad === 403 ? 's401' : v.bad ? 'serr' : ''}" title="${v.n} requests">${esc(h)} ${v.n}</span>`).join('')}</div>
      <div class="counter">${requests} request${requests === 1 ? '' : 's'} to ${hosts.size} server${hosts.size === 1 ? '' : 's'}</div>`;
  };
  const schedule = () => { if (live()) frame ||= requestAnimationFrame(paint); };
  prog.hidden = false;
  prog.scrollIntoView({ behavior: smooth(), block: 'start' });
  const feed = currentFeed = createFeed($('live-result'), { live: comunica });
  paint();
  try {
    const result = await xray(url, {
      proxy,
      activityPub: comunica,
      home: s,
      signal: run.signal,
      onPhase: p => {
        if (!live()) return;
        if (phase === 'walk') feed.walkEnded();
        if (p === 'walk' && comunica) feed.walkStarted();
        done.add(phase);
        phase = p;
        schedule();
      },
      onRoot: p => live() && feed.root(p),
      onReply: p => live() && feed.reply(p),
      onRequest: (entry, stage) => {
        if (stage !== 'end' || !live()) return;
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
    const view = { ...result, title: `${comunica ? 'Live thread' : 'Thread'} on ${result.rootHost}`, homeSession: s };
    const onViaHome = async list => {
      $('via-home').disabled = true;
      let got = 0;
      for (const p of list) {
        if (!live()) return;
        $('via-home').textContent = `Fetching ${++got} of ${list.length}\u2026`;
        const st = await resolveViaHome(s, p.url).catch(() => null);
        if (st) {
          p.viaHome = true;
          p.homeContent = st.content;
        }
      }
      if (live()) feed.finish(view, { onViaHome });
    };
    feed.finish(view, { onViaHome });
  } catch (err) {
    if (live()) $('live-result').innerHTML = `<div class="notice"><p>The X-ray failed: ${esc(err.message)}</p></div>`;
  }
}

// A run is reflected in the address bar, so every result can be shared as a link.
const linkFor = url => `${location.pathname}?${new URLSearchParams({ post: url, ...(mode() === 'api' ? { mode: 'api' } : {}) })}`;
let lastRun = {};
// Starting a run cancels the one in progress.
function start(url, { push = true } = {}) {
  lastRun = { url, mode: mode() };
  $('post-url').value = url;
  const target = linkFor(url);
  if (push && location.search !== target.slice(location.pathname.length)) history.pushState(null, '', target);
  runLive(url);
}

$('live-form').onsubmit = e => {
  e.preventDefault();
  start($('post-url').value.trim());
};

function renderExamples() {
  $('examples').innerHTML = EXAMPLES.map((x, i) => `<a class="example" href="?${new URLSearchParams({ post: x.url })}" data-i="${i}">
    <b>${esc(x.title)}</b><span class="by">${esc(x.by)}</span><span>${esc(x.note)}</span></a>`).join('');
  $('examples').onclick = e => {
    const a = e.target.closest('a.example');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    start(EXAMPLES[a.dataset.i].url);
  };
}

// Also fires for in-page #links, which must not re-run the X-ray.
addEventListener('popstate', () => {
  const params = new URLSearchParams(location.search);
  const url = params.get('post');
  const m = params.get('mode') === 'api' ? 'api' : 'comunica';
  if (!url || (url === lastRun.url && m === lastRun.mode)) return;
  setMode(m);
  start(url, { push: false });
});

function renderHow() {
  $('reason-list').innerHTML = CATS.slice(1).map(c => `<li><b>${c.label}.</b> ${REASON_TEXT[c.k]}</li>`).join('');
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

setMode(new URLSearchParams(location.search).get('mode'));
renderExamples();
renderHow();
updateAuth();
const ready = detectProxy();
completeSignIn().then(async r => {
  updateAuth();
  const url = r?.pendingUrl || new URLSearchParams(location.search).get('post');
  if (!url) return;
  await ready;
  if (r?.pendingUrl) {
    $('post-url').value = url;
    history.replaceState(null, '', linkFor(url));
  } else {
    start(url, { push: false });
  }
}, err => { $('auth-status').textContent = err.message; });
