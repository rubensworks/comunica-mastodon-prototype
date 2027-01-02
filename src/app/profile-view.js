// A profile: its header, then its outbox page by page; boosts are fetched from the servers they live on once near the viewport.
import { esc } from '../ui.js';
import { ICONS, avatar, bigCount, clean, handle, navLink } from './cards.js';
import { outboxItem } from './outbox-item.js';
import { postComposer } from './composer.js';

const isIri = v => /^https?:\/\//.test(v);

export function profileView(ctx, input) {
  const el = document.createElement('div');
  el.className = 'view profile-view';
  el.innerHTML = `<section class="profile-head loading"><div class="banner"></div><p class="muted pad">Reading the profile\u2026</p></section>
    <div class="tabs"><span class="on">Posts</span></div>
    <p class="timeline-note" hidden></p>
    <ol class="timeline" aria-label="Posts"></ol>
    <div class="more-box"><button type="button" class="ghost more" hidden>Show older posts</button></div>`;
  const $q = sel => el.querySelector(sel);
  const ac = new AbortController();
  const signal = ac.signal;
  let loading = true;
  let next = null;
  let self = null;

  ctx.setTitle('Profile');

  function head(p) {
    const info = { username: p.username, icon: p.icon, name: p.name, handle: p.handle };
    const host = p.host ?? new URL(p.actor).host;
    const joined = Date.parse(p.published) ? new Date(p.published).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '';
    const routes = new Set(p.routes);
    const signed = routes.has('signed') ? ', and signed by your server where it requires signatures' : '';
    const how = routes.size === 1 && signed ? 'signed by your server, as it only answers signed requests'
      : !routes.has('proxy') && !signed ? 'directly, as it allows cross-origin reads'
        : routes.has('direct') ? `partly through the proxy, as it allows cross-origin reads of only some of them${signed}`
          : `through the proxy, as it does not allow cross-origin reads${signed}`;
    const source = p.source === 'comunica'
      ? `Read with Comunica from ${esc(host)}\u2019s ActivityPub documents, ${how}.`
      : `${esc(host)} refuses unsigned requests for profile documents (HTTP ${esc(p.refused ?? '?')}), so this header comes from its Mastodon API. The posts below are still read with Comunica.`;
    const el2 = $q('.profile-head');
    el2.classList.remove('loading');
    el2.innerHTML = `
      <div class="banner">${p.header ? `<img src="${esc(p.header)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</div>
      <div class="profile-id">
        ${avatar(p.actor, info, 'avatar big')}
        <div class="profile-actions">
          <button type="button" class="ghost-btn follow-here" title="Kept in this browser only, and the account is not told"></button>
          ${p.following ? navLink('home', p.actor, '<span>Home timeline</span>', 'ghost-btn home-link') : ''}
          ${p.following ? navLink('discover', p.actor, '<span>Discover</span>', 'ghost-btn discover-link') : ''}
          <a class="ghost-btn" href="${esc(p.url ?? p.actor)}" target="_blank" rel="noopener">${ICONS.external}<span>Open on ${esc(host)}</span></a>
        </div>
      </div>
      <div class="pad">
        <h2 class="display-name">${esc(p.name || p.username)}</h2>
        <p class="acct">${esc(handle(p.actor, info))}</p>
        ${p.summary ? `<div class="bio">${clean(p.summary)}</div>` : ''}
        ${p.fields?.length ? `<dl class="fields">${p.fields.map(f => `<div><dt>${esc(f.name)}</dt><dd>${clean(f.value)}</dd></div>`).join('')}</dl>` : ''}
        <p class="counts"><span><b>${bigCount(p.counts.posts)}</b> posts</span><span><b>${bigCount(p.counts.following)}</b> following</span><span><b>${bigCount(p.counts.followers)}</b> followers</span>${joined ? `<span>Joined ${esc(joined)}</span>` : ''}</p>
        <p class="source ${p.source}">${source}</p>
      </div>`;
    const entry = { actor: p.actor, handle: p.handle ?? (isIri(input) ? undefined : input) };
    const button = $q('.follow-here');
    const show = () => {
      const on = ctx.follows.has(entry);
      button.setAttribute('aria-pressed', String(on));
      button.textContent = on ? 'On your timeline' : 'Add to your timeline';
    };
    button.onclick = () => (ctx.follows.has(entry) ? ctx.follows.remove(entry) : ctx.follows.add(entry));
    show();
    signal.addEventListener('abort', ctx.follows.subscribe(show), { once: true });
  }

  async function loadPage(url) {
    loading = true;
    const more = $q('.more');
    more.disabled = true;
    more.textContent = 'Loading\u2026';
    const pg = await ctx.client.page(url, { signal });
    const list = $q('.timeline');
    for (const item of pg.items) {
      const li = document.createElement('li');
      outboxItem(ctx, li, item, item.create && pg.notes.get(item.object), self, signal);
      list.append(li);
    }
    next = pg.next;
    more.hidden = !next;
    more.disabled = false;
    more.textContent = 'Show older posts';
    loading = false;
  }

  $q('.more').onclick = () => next && loadPage(next).catch(fail);

  function fail(err) {
    loading = false;
    if (signal.aborted) return;
    const note = $q('.timeline-note');
    note.hidden = false;
    note.textContent = `Could not read the posts: ${err.message}`;
  }

  (async () => {
    const p = await ctx.client.profile(input, { signal });
    self = { actor: p.actor, name: p.name, username: p.username, icon: p.icon, handle: p.handle };
    ctx.setTitle(p.name || handle(p.actor, p));
    head(p);
    const own = ctx.poster?.current()?.actor === p.actor;
    if (own) {
      $q('.profile-head').after(postComposer(ctx, item => {
        const li = document.createElement('li');
        outboxItem(ctx, li, item, item.note, self, signal);
        $q('.timeline').prepend(li);
      }));
    }
    const ob = p.outbox ? await ctx.client.outbox(p.outbox, { signal }) : { status: null };
    if (ob.status !== 200) {
      const note = $q('.timeline-note');
      note.hidden = false;
      note.textContent = ob.status === 401 || ob.status === 403
        ? `${p.host} only shows this account\u2019s posts to servers that sign their requests (HTTP ${ob.status}), so an anonymous client can\u2019t list them.`
        : `The account\u2019s outbox could not be read${ob.status ? ` (HTTP ${ob.status})` : ''}.`;
      loading = false;
      return;
    }
    // Caches may still hold the posts from before a change made here.
    if (own) await ctx.client.reread(ob.first, { signal, priority: 'high' }).catch(() => {});
    await loadPage(ob.first);
  })().catch(err => {
    if (signal.aborted) return;
    loading = false;
    $q('.profile-head').innerHTML = `<div class="notice"><p>Could not read this profile: ${esc(err.message)}</p></div>`;
  });

  return {
    el,
    done: () => !loading,
    dispose: () => ac.abort(),
  };
}
