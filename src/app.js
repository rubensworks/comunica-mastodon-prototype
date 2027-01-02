import { QUERIES } from './core/reach.js';
import { session, signIn, signOut, completeSignIn, instanceOrigin } from './auth.js';
import { $, esc, CATS, REASON_TEXT } from './ui.js';
import { EXAMPLES, PROFILES } from './examples.js';
import { HOSTED_PROXY } from './config.js';
import { createApp } from './app/shell.js';
import { acctOf, accountIdOf, Q } from './app/data.js';
import { route, routeOf as routeIn } from './app/cards.js';
import { LOCAL } from './app/home-view.js';
import { followList } from './core/follow-list.js';

const REPO = 'https://github.com/rubensworks/comunica-mastodon-prototype';
const healthy = url => fetch(new URL('/proxy/health', url), { signal: AbortSignal.timeout(5000) }).then(r => r.ok).catch(() => false);

// The client needs a proxy: Mastodon sends no CORS headers on most ActivityPub documents.
// Requests still go directly to the server first; see src/core/fetcher.js.
let proxy = '';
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
const NO_PROXY = `Mastodon sends no CORS headers on ActivityPub documents, so browsers can\u2019t read them from another site. Run <code>npm start</code> from the <a href="${REPO}">repository</a> and use <code>http://localhost:8787/proxy?url=</code>, or host the proxy in <a href="${REPO}/tree/master/proxy"><code>proxy/</code></a>.`;
function setProxy(url, kind, problem = '') {
  proxy = url;
  $('proxy-url').value = kind === 'hosted' ? '' : url;
  $('proxy-url').placeholder = HOSTED_PROXY || 'http://localhost:8787/proxy?url=';
  const where = { local: () => 'the local proxy that serves this page', saved: () => `<code>${esc(url)}</code>`, hosted: () => `the hosted proxy at <code>${esc(new URL(url).host)}</code>` }[kind]?.();
  $('proxy-status').innerHTML = url
    ? `The client uses ${where}. It only forwards public ActivityPub and JSON-LD documents.`
    : `${problem} No proxy is reachable, so the client can\u2019t read ActivityPub documents. ${NO_PROXY}`;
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

function updateAuth() {
  const s = session();
  $('auth-form').hidden = !!s;
  $('sign-out').hidden = !s;
  $('auth-status').innerHTML = s
    ? `Signed in on <b>${esc(new URL(s.origin).host)}</b>. Reachability checks add your server\u2019s view of each thread, and your server can fetch replies that need signed requests. Scopes: read statuses and search only.`
    : 'Sign in to add your server\u2019s view to reachability checks, and let it fetch the replies that need signed requests. Asks only for permission to read statuses and search.';
}
$('auth-form').onsubmit = async e => {
  e.preventDefault();
  const instance = $('instance').value.trim();
  if (!instance) return;
  $('sign-in').disabled = true;
  try {
    instanceOrigin(instance);
    await signIn(instance, $('open-input').value.trim());
  } catch (err) {
    $('auth-status').textContent = `Sign-in failed: ${err.message}`;
    $('sign-in').disabled = false;
  }
};
$('sign-out').onclick = async () => {
  await signOut();
  updateAuth();
};

// What a pasted link or handle opens: profiles by their address, anything else as a post.
// The thread view switches to the profile view when the document turns out to be an account.
function classify(raw) {
  const v = raw.trim();
  if (/^@?[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(v)) return { kind: 'profile', url: v.startsWith('@') ? v : `@${v}` };
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return null;
    return { kind: acctOf(u.href) || accountIdOf(u.href) ? 'profile' : 'post', url: u.href };
  } catch {
    return null;
  }
}

// The accounts followed in this browser.
const follows = followList(localStorage);
function showFollows() {
  const n = follows.size;
  $('local-note').textContent = n
    ? `You follow ${n} account${n === 1 ? '' : 's'} in this browser.`
    : 'Add accounts from their profiles, whom an account follows, or a list that Mastodon exported.';
}
follows.subscribe(showFollows);
showFollows();
$('local-form').onsubmit = e => {
  e.preventDefault();
  enter('home', LOCAL);
};

// The client takes over the page; Exit brings the examples back.
const app = createApp($('app'), {
  follows,
  getProxy: () => proxy,
  getSession: session,
  getMe: () => localStorage.getItem(ME),
  onExit: () => {
    history.pushState(null, '', location.pathname);
    leave();
  },
});
let landingScroll = 0;

const routeOf = () => routeIn(new URLSearchParams(location.search));

async function enter(kind, url, { push = true, fromHistory = false, extra = {} } = {}) {
  if (!document.body.classList.contains('in-app')) landingScroll = scrollY;
  if (push) history.pushState({ app: true, depth: 0 }, '', route(kind, url, extra));
  else if (!history.state?.app) history.replaceState({ app: true, depth: 0 }, '', location.href);
  document.body.classList.add('in-app');
  $('landing').hidden = true;
  $('app').hidden = false;
  app.message('<p class="muted pad">Looking for a proxy\u2026</p>');
  await proxyReady;
  if (routeOf()?.url !== url) return;
  if (!proxy) {
    app.message(`<div class="notice"><p><b>This client needs a proxy, and none is reachable right now.</b> ${NO_PROXY}</p></div>`);
    return;
  }
  app.show(kind, url, { fromHistory, extra });
}

function leave() {
  app.hide();
  $('app').hidden = true;
  $('landing').hidden = false;
  document.body.classList.remove('in-app');
  document.title = 'Traversodon';
  scrollTo(0, landingScroll);
}

addEventListener('popstate', () => {
  const r = routeOf();
  if (r) enter(r.kind, r.url, { push: false, fromHistory: true, extra: r.extra });
  else if (document.body.classList.contains('in-app')) leave();
});

// The profile whose home timeline to read, remembered on this device only.
const ME = 'traversodon:me';
$('home-input').value = localStorage.getItem(ME) ?? '';
$('home-form').onsubmit = e => {
  e.preventDefault();
  const raw = $('home-input').value.trim();
  const target = classify(raw);
  $('home-note').textContent = target ? 'No sign-in: whom you follow is public on your profile, and each post comes from its own server.' : 'That is not a profile link or an @user@server handle.';
  if (!target) return;
  localStorage.setItem(ME, raw);
  enter('home', target.url);
};

$('open-form').onsubmit = e => {
  e.preventDefault();
  const target = classify($('open-input').value);
  $('open-note').textContent = target ? '' : 'That is not a link or an @user@server handle.';
  if (target) enter(target.kind, target.url);
};

function renderExamples() {
  const card = (kind, x) => `<a class="example" href="${esc(route(kind, x.url))}" data-kind="${kind}" data-url="${esc(x.url)}">
    <b>${esc(x.title)}</b><span class="by">${esc(x.by)}</span><span>${esc(x.note)}</span></a>`;
  $('examples').innerHTML = EXAMPLES.map(x => card('post', x)).join('');
  $('profiles').innerHTML = PROFILES.map(x => card('profile', x)).join('');
  for (const list of [$('examples'), $('profiles')]) {
    list.onclick = e => {
      const a = e.target.closest('a.example');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      enter(a.dataset.kind, a.dataset.url);
    };
  }
}

function renderHow() {
  $('reason-list').innerHTML = CATS.slice(1).map(c => `<li><b>${c.label}.</b> ${REASON_TEXT[c.k]}</li>`).join('');
  const qs = [
    ['Profile', Q.actor],
    ['A page of posts', Q.page('https://mastodon.social/users/alice/outbox?page=true')],
    ['Reply walk (link traversal)', QUERIES.walk('https://mastodon.social/users/alice/statuses/1')],
    ['Reachability: the home server\u2019s list (one page)', QUERIES.contextItems('https://mastodon.social/contexts/1-1')],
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
detectProxy();
completeSignIn().then(r => {
  updateAuth();
  const pending = r?.pendingUrl && classify(r.pendingUrl);
  if (pending) history.replaceState({ app: true, depth: 0 }, '', route(pending.kind, pending.url));
  const target = routeOf();
  if (target) enter(target.kind, target.url, { push: false, extra: target.extra });
}, err => { $('auth-status').textContent = err.message; });
