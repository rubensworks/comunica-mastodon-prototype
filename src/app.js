import { xray, QUERIES } from './core/xray.js';
import { session, signIn, signOut, completeSignIn, resolveViaHome, instanceOrigin } from './auth.js';
import { $, esc, CATS, REASON_TEXT, renderThread } from './ui.js';
import { EXAMPLES } from './examples.js';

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
    : 'No proxy set, so the home server\u2019s list and the reply walk are skipped: Mastodon sends no CORS headers on ActivityPub documents, so browsers can\u2019t read them from another site. Run <code>npm start</code> from the <a href="https://github.com/rubensworks/comunica-mastodon-prototype">repository</a> and use <code>http://localhost:8787/proxy?url=</code>.');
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
      <div class="counter">${requests} request${requests === 1 ? '' : 's'} to ${hosts.size} server${hosts.size === 1 ? '' : 's'}</div>`;
  };
  const schedule = () => { frame ||= requestAnimationFrame(paint); };
  prog.hidden = false;
  prog.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  $('live-result').innerHTML = '';
  $('run').disabled = true;
  $('examples').classList.add('busy');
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
    $('examples').classList.remove('busy');
  }
}

// A run is reflected in the address bar, so every result can be shared as a link.
function start(url, { push = true } = {}) {
  if ($('run').disabled) return;
  $('post-url').value = url;
  const target = `${location.pathname}?${new URLSearchParams({ post: url })}`;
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

addEventListener('popstate', () => {
  const url = new URLSearchParams(location.search).get('post');
  if (url && url !== $('post-url').value) start(url, { push: false });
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
    history.replaceState(null, '', `${location.pathname}?${new URLSearchParams({ post: url })}`);
  } else {
    start(url, { push: false });
  }
}, err => { $('auth-status').textContent = err.message; });
