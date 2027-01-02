import { QUERIES } from './core/reach.js';
import { session, signIn, signOut, completeSignIn, instanceOrigin } from './auth.js';
import { $, esc, CATS, REASON_TEXT } from './ui.js';
import { EXAMPLES, PROFILES } from './examples.js';
import { CLIENT_ID, HOSTED_PROXY, REDIRECT_URIS } from './config.js';
import { SESSION_KEY, c2sAccount, discover, finishSignIn, isReturn, signInUrl } from './core/c2s.js';
import { checkSetting, loadSetting, parseSetting, saveSetting, takeFromHash } from './core/signing-proxy.js';
import { createApp } from './app/shell.js';
import { acctOf, accountIdOf, Q } from './app/data.js';
import { handle, route, routeOf as routeIn, setOwner } from './app/cards.js';
import { LOCAL } from './app/home-view.js';
import { followList } from './core/follow-list.js';
import { LIST_KEY } from './app/thread-view.js';
import { launchState, launchEntries } from './core/launch-state.js';
import { readTransfer, transferLink } from './core/transfer.js';
import { restoreSpot, spotOnScreen } from './app/resume.js';

const REPO = 'https://github.com/rubensworks/comunica-mastodon-prototype';
const ME = 'traversodon:me';

// The home screen app starts at ?launch (see public/manifest.webmanifest) and goes back to the views it showed last,
// with Back leading through them. It also picks up where the reader was in the last one.
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const incoming = location.hash;
const launch = launchState(localStorage, { valid: search => !!routeIn(new URLSearchParams(search)) });
const launched = new URLSearchParams(location.search).has('launch');
if (launched) {
  const [start, ...views] = launchEntries(launch.stack(), location.pathname);
  history.replaceState(start.state, '', start.url);
  for (const v of views) history.pushState(v.state, '', v.url);
}
const resumeAt = launched || standalone ? launch.spot(location.search) : null;
let restoring = !!resumeAt;
const healthy = url => fetch(new URL('/proxy/health', url), { signal: AbortSignal.timeout(5000) }).then(r => r.ok).catch(() => false);

// The client needs a proxy: Mastodon sends no CORS headers on most ActivityPub documents.
// Requests still go directly to the server first; see src/core/fetcher.js.
let proxy = '';
let proxySigns = false;
let proxyReady = Promise.resolve();
const detectProxy = () => (proxyReady = findProxy());
const fromLink = takeFromHash();
if (fromLink) saveSetting(fromLink);

// The signing proxy of the reader's own server goes first; without one, or if it refuses, a CORS proxy.
async function findProxy() {
  const signing = parseSetting(loadSetting());
  $('signing-remove').hidden = !signing;
  if (signing) {
    const result = await checkSetting(signing);
    const host = esc(new URL(signing.base).host);
    if (result.ok) {
      const until = result.expires ? ` The token is valid until ${esc(result.expires.toLocaleDateString())}.` : '';
      $('signing-status').innerHTML = `The client reads through the proxy of <b>${host}</b>, which signs requests for servers that only answer signed ones.${until}`;
      setProxy(signing.prefix, 'signing');
      return;
    }
    $('signing-status').innerHTML = `The proxy of <b>${host}</b> is not used: ${esc(result.error)}.`;
  } else {
    $('signing-status').innerHTML = SIGNING_HELP;
  }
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
const SIGNING_HELP = 'With a <a href="https://github.com/rubensworks/hermit-crab.js">Hermit Crab</a> site that runs <code>hermit-crab proxy</code>, paste what <code>hermit-crab proxy-token</code> prints, or open the link it prints with <code>--link</code>. The client then also reads servers that only answer signed requests. Only do this in your own browsers: the token lets anyone read as your server.';
function setProxy(url, kind, problem = '') {
  proxy = url;
  proxySigns = kind === 'signing';
  $('proxy-url').value = kind === 'hosted' || kind === 'signing' ? '' : url;
  $('proxy-url').placeholder = HOSTED_PROXY || 'http://localhost:8787/proxy?url=';
  const where = { local: () => 'the local proxy that serves this page', saved: () => `<code>${esc(url)}</code>`, hosted: () => `the hosted proxy at <code>${esc(new URL(url).host)}</code>`, signing: () => `the signing proxy of <code>${esc(new URL(url).host)}</code>` }[kind]?.();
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
  if (!proxySigns) setProxy(value, 'saved');
};
$('signing-save').onclick = async () => {
  const value = $('signing-url').value.trim();
  const signing = parseSetting(value);
  if (!signing) {
    $('signing-status').innerHTML = 'That is not a proxy URL with a token, such as <code>https://social.example/actor/proxy?token=…</code>.';
    return;
  }
  const result = await checkSetting(signing);
  if (!result.ok) {
    $('signing-status').innerHTML = `The proxy of <b>${esc(new URL(signing.base).host)}</b> refused: ${esc(result.error)}.`;
    return;
  }
  saveSetting(value);
  $('signing-url').value = '';
  detectProxy();
};
$('signing-remove').onclick = () => {
  saveSetting(null);
  detectProxy();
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

// Posting through ActivityPub's client-to-server API, for accounts on servers that offer it. The server's sign-in page
// returns to this page, which must be one that the client document lists.
const poster = c2sAccount({ storage: localStorage });
const postRedirect = new URL('./', location.href).href;
const POST_HELP = 'Sign in with an account on a server that offers ActivityPub\u2019s client-to-server API, such as a <a href="https://github.com/rubensworks/hermit-crab.js">Hermit Crab</a> site, to write posts on your home timeline and profile, and edit or delete them. Mastodon does not offer this API.';
const POST_KEPT = 'The login stays in this browser, and renews itself as long as you use it at least once a month.';
function updatePosting(problem = '') {
  const s = poster.current();
  setOwner(s?.actor);
  $('post-form').hidden = !!s;
  $('post-signed-in').hidden = !s;
  const usable = REDIRECT_URIS.includes(postRedirect);
  $('post-sign-in').disabled = !usable;
  $('post-status').innerHTML = [
    problem && `<b>${esc(problem)}</b>`,
    s ? `Signed in as <b>${esc(s.handle ?? handle(s.actor))}</b>. Write posts on your home timeline and your profile, and edit or delete them from their cards. ${POST_KEPT}` : POST_HELP,
    !s && (usable ? POST_KEPT : `Posting works on <a href="${esc(REDIRECT_URIS[0])}">${esc(REDIRECT_URIS[0])}</a>, the address that Traversodon\u2019s client document names.`),
  ].filter(Boolean).join(' ');
}
// Another tab may sign in or out, or renew the token.
addEventListener('storage', e => (e.key === SESSION_KEY || e.key === null) && updatePosting());
$('post-form').onsubmit = async e => {
  e.preventDefault();
  const who = $('post-account').value.trim();
  if (!who) return;
  $('post-sign-in').disabled = true;
  $('post-status').textContent = `Looking up ${who}\u2026`;
  try {
    const found = await discover(who);
    location.assign(await signInUrl(found, { clientId: CLIENT_ID, redirectUri: postRedirect, pending: sessionStorage }));
  } catch (err) {
    updatePosting(err.message);
  }
};
$('post-sign-out').onclick = async () => {
  await poster.signOut();
  updatePosting();
};
$('post-home').onclick = () => {
  const s = poster.current();
  if (s) enter('home', s.handle ?? s.actor);
};

// Finishes a sign-in that the server sent back to this page, either to post or to the Mastodon account.
async function returnFromSignIn() {
  const params = new URLSearchParams(location.search);
  if (!isReturn(params, sessionStorage)) {
    const r = await completeSignIn();
    updateAuth();
    const pending = r?.pendingUrl && classify(r.pendingUrl);
    if (pending) history.replaceState({ app: true, depth: 0 }, '', route(pending.kind, pending.url));
    return;
  }
  history.replaceState(null, '', location.pathname + location.hash);
  try {
    const { session: s } = await finishSignIn(params, { pending: sessionStorage, storage: localStorage });
    const who = s.handle ?? s.actor;
    localStorage.setItem(ME, who);
    $('home-input').value = who;
    updatePosting();
    history.replaceState({ app: true, depth: 0 }, '', route('home', who));
  } catch (err) {
    updatePosting(err.message);
    requestAnimationFrame(() => $('post-setting').scrollIntoView({ block: 'center' }));
  }
}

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
  if (n) $('local-note').textContent = `You follow ${n} account${n === 1 ? '' : 's'} ${standalone ? 'in this app' : 'in this browser'}.`;
  else if (standalone) $('local-note').innerHTML = 'This app keeps its own data, apart from the browser. <a href="#app-setting">Bring the accounts you follow there over with a link</a>, or add accounts from their profiles.';
  else $('local-note').textContent = 'Add accounts from their profiles, whom an account follows, or a list that Mastodon exported.';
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
  getProxySigns: () => proxySigns,
  getSession: session,
  poster,
  getMe: () => localStorage.getItem(ME),
  onShow: () => launch.show(history.state?.depth ?? 0, location.search),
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
  launch.exit();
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

// Where the reader is, for the next launch: kept when scrolling stops and when the app goes to the background, where iOS
// may end it without another event.
let spotTimer = 0;
function keepSpot() {
  clearTimeout(spotTimer);
  if (!restoring && document.body.classList.contains('in-app')) launch.scrolled(location.search, spotOnScreen());
}
addEventListener('scroll', () => {
  clearTimeout(spotTimer);
  spotTimer = setTimeout(keepSpot, 400);
}, { passive: true });
addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && keepSpot());
addEventListener('pagehide', keepSpot);

// The home screen app keeps storage of its own on iOS, apart from Safari's: a link carries what matters over.
function showInstall(persisted = false) {
  $('install-status').textContent = standalone
    ? `This is the home screen app. It opens where you left it. ${persisted
      ? 'Its storage is marked persistent, so the system keeps it when space runs low.'
      : 'The system may clear its storage, for example when space runs low, so keep a copy of the link below.'}`
    : 'On iPhone or iPad: in Safari, tap Share, then Add to Home Screen. Elsewhere: Install in the browser menu. The app opens full screen, where you left it.';
}
showInstall();
if (standalone && navigator.storage?.persist) {
  navigator.storage.persisted().then(yes => yes || navigator.storage.persist()).then(showInstall, () => {});
}
const transferNote = html => { $('transfer-note').innerHTML = html; };
const carried = ({ follows: list, me }) => [list.length && `${list.length} account${list.length === 1 ? '' : 's'}`, me && `your profile ${esc(me)}`].filter(Boolean).join(' and ');
$('transfer-copy').onclick = async () => {
  const data = { follows: follows.entries(), me: localStorage.getItem(ME) ?? '', threadList: localStorage.getItem(LIST_KEY) };
  if (!data.follows.length && !data.me) return transferNote('There is nothing to carry over yet: no accounts followed here, and no profile for the home timeline.');
  const link = transferLink(location.href, data);
  const out = $('transfer-out');
  try {
    await navigator.clipboard.writeText(link);
    out.hidden = true;
    transferNote(`Copied a link with ${carried(data)}. Paste it here in the other browser or the app.`);
  } catch {
    out.hidden = false;
    out.value = link;
    out.select();
    transferNote(`Copy this link with ${carried(data)}, and paste it here in the other browser or the app.`);
  }
};
function importTransfer(text) {
  let data;
  try {
    data = readTransfer(text);
  } catch (err) {
    return transferNote(esc(err.message));
  }
  if (!data) return transferNote('That is not a link from <b>Copy a link with them</b>.');
  const added = follows.add(data.follows).length;
  if (data.me) {
    localStorage.setItem(ME, data.me);
    $('home-input').value = data.me;
  }
  if (data.threadList) localStorage.setItem(LIST_KEY, data.threadList);
  $('transfer-input').value = '';
  if (/[#&]transfer=/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
  transferNote(`Imported ${carried(data) || 'the settings'}${data.follows.length ? `: ${added} new here` : ''}.`);
}
$('transfer-import').onclick = () => importTransfer($('transfer-input').value);
$('transfer-input').onkeydown = e => {
  if (e.key === 'Enter') importTransfer($('transfer-input').value);
};
// A link opened in a browser asks first, since anyone can make one.
try {
  const offered = readTransfer(incoming);
  if (offered) {
    $('transfer-input').value = location.href;
    transferNote(`This link holds ${carried(offered) || 'settings'} from another browser. Import to add them here.`);
    if (!routeOf()) requestAnimationFrame(() => $('app-setting').scrollIntoView({ block: 'center' }));
  }
} catch (err) {
  transferNote(esc(err.message));
}

// The profile whose home timeline to read, remembered on this device only.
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
updatePosting();
detectProxy();
returnFromSignIn().then(() => {
  const target = routeOf();
  if (!target) restoring = false;
  else {
    enter(target.kind, target.url, { push: false, extra: target.extra }).then(() => {
      if (resumeAt?.search === location.search && restoring) restoreSpot(resumeAt, { onStop: () => { restoring = false; } });
      else restoring = false;
    });
  }
}, err => {
  restoring = false;
  $('auth-status').textContent = err.message;
});

// Keeps the app shell for the home screen app (see src/sw.js), in built versions only.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
