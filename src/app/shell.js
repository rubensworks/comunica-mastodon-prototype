// The client's frame: exit and back, the live request meter, the activity panel, and in-app navigation.
import { esc } from '../ui.js';
import { ICONS, route, routeOf } from './cards.js';
import { createClient } from './data.js';
import { discoverView, tagView } from './discover-view.js';
import { homeView } from './home-view.js';
import { profileView } from './profile-view.js';
import { threadView } from './thread-view.js';
import { toggleWho } from './who-list.js';
import { ownAction } from './own-posts.js';
import { createTrace } from '../core/trace.js';

const TAGS = {
  walk: 'Reply walk', root: 'Thread root', post: 'Post', profile: 'Profile', counts: 'Counts', outbox: 'Posts', boost: 'Boosted post',
  author: 'Author', followed: 'Followed account', following: 'Following list', webfinger: 'WebFinger', listed: 'Listed post', 'api-fallback': 'Mastodon API', 'reply-count': 'Reply count (API)', context: 'Thread list', 'origin-api': 'Reachability', home: 'Your server', probe: 'Reachability',
  refresh: 'New posts check', replies: 'Reply count', reactions: 'Likes and boosts', console: 'Query console', suggested: 'Suggested account',
  compare: 'Comparison (API)',
};
const CODE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8.6 16.6 4 12l4.6-4.6L7.2 6l-6 6 6 6 1.4-1.4zm6.8 0L20 12l-4.6-4.6L16.8 6l6 6-6 6-1.4-1.4z"/></svg>';
const SPARK_BUCKETS = 30;
const SPARK_MS = 400;
const MAX_ROWS = 200;
const KEEP_VIEWS = 15;

export function createApp(el, { getProxy, getProxySigns = () => false, getSession, getMe = () => null, onExit, onShow = () => {}, follows, poster = null }) {
  el.innerHTML = `
  <header class="app-bar">
    <button type="button" class="exit" title="Back to the examples">${ICONS.exit}<span>Exit</span></button>
    <div class="app-title"><b>Traversodon</b><span>Client-driven reading of the fediverse, with Comunica</span></div>
    <button type="button" class="meter" aria-expanded="false" aria-controls="activity" title="Show what Comunica is fetching">
      <span class="pulse" aria-hidden="true"></span>
      <span class="m-stat"><b data-m="requests">0</b> requests</span>
      <span class="m-stat m-flight"><b data-m="flight">0</b> in flight</span>
      <span class="m-stat m-wide"><b data-m="hosts">0</b> servers</span>
      <span class="m-stat"><b data-m="rate">0</b>/s</span>
      <span class="spark" aria-hidden="true">${'<i></i>'.repeat(SPARK_BUCKETS)}</span>
    </button>
  </header>
  <div class="app-body">
    <main class="column">
      <div class="col-head">
        <button type="button" class="back" hidden>${ICONS.back}<span>Back</span></button>
        <h1 class="col-title"></h1>
        <button type="button" class="view-queries" aria-haspopup="dialog" title="The SPARQL queries behind this view, the documents it read, and a console to query them" hidden>${CODE_ICON}<span>Queries</span></button>
      </div>
      <div class="views"></div>
    </main>
    <aside class="activity" id="activity" aria-label="Under the hood">
      <div class="act-head"><h2>Under the hood</h2><button type="button" class="ghost act-close">Close</button></div>
      <p class="act-lede">Everything this client shows comes from Comunica queries over public ActivityPub documents. These are the requests they make, live: directly to each server, or through the proxy for documents a server does not share cross-origin.</p>
      <dl class="act-figs">
        <div><dt>Requests</dt><dd data-m="requests">0</dd></div>
        <div><dt>In flight</dt><dd data-m="flight">0</dd></div>
        <div><dt>Waiting</dt><dd data-m="queued">0</dd></div>
        <div><dt>Servers</dt><dd data-m="hosts">0</dd></div>
        <div><dt>Per second</dt><dd data-m="rate">0</dd></div>
        <div><dt>From cache</dt><dd data-m="cached">0</dd></div>
      </dl>
      <h3>Comunica queries <span class="muted">all views</span></h3>
      <button type="button" class="ghost act-view-queries" hidden>Queries behind this view, and a console</button>
      <ul class="queries"></ul>
      <h3>Requests <span class="muted">newest first</span></h3>
      <ol class="requests"></ol>
    </aside>
  </div>`;
  const $q = sel => el.querySelector(sel);
  const viewsEl = $q('.views');
  const requestsEl = $q('.requests');
  const queriesEl = $q('.queries');
  const meterBtn = $q('.meter');

  let client = null;
  let clientProxy = null;
  const views = new Map();
  let current = null;

  // Meter and activity panel.
  const stats = { requests: 0, cached: 0, hosts: new Set(), starts: [] };
  const rows = new Map();
  const groups = new Map();
  let paintTimer = 0;
  let idleSince = 0;

  function onRequest(entry, stage) {
    if (stage === 'cache') stats.cached++;
    if (stage === 'start') {
      stats.requests++;
      stats.hosts.add(entry.host);
      stats.starts.push(performance.now());
      const li = document.createElement('li');
      let path = entry.url;
      try {
        const u = new URL(entry.url);
        path = u.pathname + u.search;
      } catch {}
      li.className = 'pending';
      const route = entry.route === 'proxy' ? '<span class="route">via proxy</span> ' : '';
      li.innerHTML = `<span class="st">\u2026</span><span class="where"><b>${esc(entry.host)}</b><span>${esc(path)}</span></span><span class="tag">${route}${esc(TAGS[entry.tag] ?? entry.tag)}</span><span class="ms"></span>`;
      requestsEl.prepend(li);
      rows.set(entry, li);
      while (requestsEl.children.length > MAX_ROWS) requestsEl.lastElementChild.remove();
    }
    if (stage === 'end') {
      const li = rows.get(entry);
      rows.delete(entry);
      if (li) {
        const ok = entry.status === 200;
        li.className = ok ? 'ok' : entry.status === 401 || entry.status === 403 ? 'signed' : 'bad';
        li.querySelector('.st').textContent = entry.status > 0 ? entry.status : entry.error === 'timeout' ? 'time' : entry.refused ? 'cors' : 'err';
        li.querySelector('.ms').textContent = `${entry.ms} ms`;
        if (entry.refused) {
          li.classList.add('refused');
          li.title = 'The server does not allow this cross-origin read, so it is asked again through the proxy.';
        }
        if (entry.signed) {
          li.querySelector('.route').textContent = 'signed by your server';
          li.title = 'The server only answers signed requests, so the proxy of your server signed this one.';
        }
      }
    }
    schedule();
  }

  function onQuery(label, sparql) {
    const g = groups.get(label) ?? groups.set(label, { label, total: 0, running: 0, results: 0, sparql, li: null }).get(label);
    g.total++;
    g.running++;
    g.sparql = sparql;
    g.at = performance.now();
    schedule();
    return n => {
      g.running--;
      g.results += n;
      schedule();
    };
  }

  function paintQueries() {
    const list = [...groups.values()].sort((a, b) => (b.running > 0) - (a.running > 0) || b.at - a.at);
    list.forEach((g, i) => {
      if (!g.li) {
        g.li = document.createElement('li');
        g.li.innerHTML = '<details><summary><span class="ql"></span><span class="qn"></span></summary><pre><code></code></pre></details>';
        g.li.querySelector('.ql').textContent = g.label;
      }
      g.li.classList.toggle('running', g.running > 0);
      g.li.querySelector('.qn').textContent = `${g.total}\u00d7${g.running ? `, ${g.running} running` : ''}, ${g.results} result${g.results === 1 ? '' : 's'}`;
      const code = g.li.querySelector('code');
      if (!g.li.firstElementChild.open && code.textContent !== g.sparql) code.textContent = g.sparql;
      if (queriesEl.children[i] !== g.li) queriesEl.insertBefore(g.li, queriesEl.children[i] ?? null);
    });
  }

  function paint() {
    paintTimer = 0;
    const now = performance.now();
    stats.starts = stats.starts.filter(t => now - t < SPARK_BUCKETS * SPARK_MS);
    const { active = 0, queued = 0 } = client?.fetcher.pending() ?? {};
    const rate = stats.starts.filter(t => now - t < 3000).length / 3;
    const values = { requests: stats.requests, flight: active, queued, hosts: stats.hosts.size, rate: rate < 10 ? rate.toFixed(1) : Math.round(rate), cached: stats.cached };
    for (const node of el.querySelectorAll('[data-m]')) node.textContent = values[node.dataset.m];
    const buckets = new Array(SPARK_BUCKETS).fill(0);
    for (const t of stats.starts) buckets[Math.min(SPARK_BUCKETS - 1, Math.floor((now - t) / SPARK_MS))]++;
    const top = Math.max(4, ...buckets);
    $q('.spark').querySelectorAll('i').forEach((bar, i) => { bar.style.height = `${(100 * buckets[SPARK_BUCKETS - 1 - i]) / top}%`; });
    const busy = active + queued > 0;
    meterBtn.classList.toggle('busy', busy);
    paintQueries();
    if (busy || stats.starts.length) idleSince = now;
    if (now - idleSince < SPARK_BUCKETS * SPARK_MS + 500) paintTimer = setTimeout(paint, 250);
  }
  const schedule = () => { paintTimer ||= setTimeout(paint, 100); };

  const toggleActivity = open => {
    el.classList.toggle('show-activity', open);
    meterBtn.setAttribute('aria-expanded', String(open));
  };
  meterBtn.onclick = () => toggleActivity(!el.classList.contains('show-activity'));
  $q('.act-close').onclick = () => toggleActivity(false);
  $q('.exit').onclick = () => onExit();
  $q('.back').onclick = () => history.back();

  // The query panel is loaded on the first open, and is drawn only while open.
  async function openPanel() {
    const view = current;
    if (!view) return;
    const { queryPanel } = await import('./query-panel.js');
    if (view !== current) return;
    toggleActivity(false);
    view.panel ??= queryPanel({ trace: view.trace, client, tags: TAGS });
    view.panel.open(el);
  }
  $q('.view-queries').onclick = openPanel;
  $q('.act-view-queries').onclick = openPanel;

  // Views.
  function setTitle(view, text) {
    view.title = text;
    if (view === current) {
      $q('.col-title').textContent = text;
      document.title = `${text} \u00b7 Traversodon`;
    }
  }

  // Batched writes of what is known about accounts must not be lost when the page goes.
  addEventListener('pagehide', () => client?.memory.flush());

  function ensureClient() {
    const proxy = getProxy();
    if (!client || clientProxy !== proxy) {
      client?.memory.flush();
      client = createClient({ proxy, proxySigns: getProxySigns(), onRequest, onQuery });
      clientProxy = proxy;
      for (const v of views.values()) v.dispose();
      views.clear();
    }
    return client;
  }

  function leave() {
    if (!current) return;
    current.panel?.close();
    current.scrollY = scrollY;
    if (!current.done()) {
      current.dispose();
      views.delete(current.key);
    }
    current.el.remove();
    current = null;
  }

  function show(kind, url, { fromHistory = false, extra = {} } = {}) {
    ensureClient();
    leave();
    const key = `${kind} ${url} ${new URLSearchParams(extra)}`;
    let view = views.get(key);
    const reused = !!view;
    if (!view) {
      let early = '';
      const trace = createTrace();
      const ctx = {
        client: client.scoped(trace), session: getSession(), poster, follows, navigate, replace,
        reload: () => {
          views.get(key)?.dispose();
          views.delete(key);
          show(kind, url, { extra });
        },
        setTitle: text => (view ? setTitle(view, text) : (early = text)),
      };
      view = ({ post: threadView, home: homeView, discover: discoverView, tag: tagView }[kind] ?? profileView)(ctx, url, extra);
      view.title ??= early;
      view.key = key;
      view.trace = trace;
      view.client = ctx.client;
      const dispose = view.dispose;
      view.dispose = () => {
        view.panel?.close();
        dispose();
      };
      views.set(key, view);
      if (views.size > KEEP_VIEWS) {
        const [oldest] = views.values();
        oldest.dispose();
        views.delete(oldest.key);
      }
    }
    current = view;
    viewsEl.replaceChildren(view.el);
    setTitle(view, view.title ?? '');
    $q('.back').hidden = !(history.state?.depth > 0);
    $q('.view-queries').hidden = false;
    $q('.act-view-queries').hidden = false;
    scrollTo(0, reused && fromHistory ? view.scrollY ?? 0 : 0);
    schedule();
    onShow();
  }

  function navigate(kind, url, extra = {}) {
    history.pushState({ app: true, depth: (history.state?.depth ?? 0) + 1 }, '', route(kind, url, extra));
    show(kind, url, { extra });
  }
  function replace(kind, url, extra = {}) {
    history.replaceState({ ...history.state, app: true }, '', route(kind, url, extra));
    show(kind, url, { extra });
  }

  el.addEventListener('click', e => {
    const who = e.target.closest('button[data-who]');
    if (who) {
      toggleWho(current?.client ?? client, who);
      return;
    }
    const own = e.target.closest('button[data-own]');
    if (own) {
      ownAction(own, { poster, client: current?.client ?? client });
      return;
    }
    const reveal = e.target.closest('.reveal');
    if (reveal) {
      reveal.closest('.cw, .hider')?.classList.toggle('open');
      if (reveal.closest('.cw')) reveal.textContent = reveal.closest('.cw').classList.contains('open') ? 'Show less' : 'Show more';
      return;
    }
    const plain = !(e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0);
    const a = e.target.closest('a[data-nav]');
    if (a) {
      if (!plain) return;
      e.preventDefault();
      const r = routeOf(new URL(a.href).searchParams);
      if (r) navigate(r.kind, r.url, r.extra);
      return;
    }
    // A hashtag opens its posts among the accounts that the current view reads, or that the remembered profile follows.
    const tag = e.target.closest('a.hashtag[data-tag]');
    const scope = tag && (current?.scope ?? getMe());
    if (tag && plain && scope) {
      e.preventDefault();
      navigate('tag', tag.dataset.tag, { in: scope });
      return;
    }
    // Like Mastodon: a click on a post's background opens its thread.
    const card = e.target.closest('article.status[data-url]');
    if (card && !card.classList.contains('focus') && !card.classList.contains('unreadable') && !card.classList.contains('deleted')
      && !e.target.closest('a, button, video, audio, summary, details, form, .own-note') && !getSelection()?.toString()) {
      navigate('post', card.dataset.url);
    }
  });

  return {
    show,
    message(html) {
      leave();
      viewsEl.innerHTML = html;
      $q('.col-title').textContent = '';
      $q('.back').hidden = true;
      $q('.view-queries').hidden = true;
      $q('.act-view-queries').hidden = true;
    },
    hide() {
      leave();
      toggleActivity(false);
    },
  };
}
