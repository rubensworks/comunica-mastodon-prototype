// A profile: its header, then its outbox page by page; boosts are fetched from the servers they live on.
import { esc } from '../ui.js';
import { ICONS, avatar, bigCount, clean, handle, loadingCard, statusCard, unreadableCard } from './cards.js';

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
    const info = { username: p.username, icon: p.icon, name: p.name };
    const host = p.host ?? new URL(p.actor).host;
    const joined = Date.parse(p.published) ? new Date(p.published).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '';
    const source = p.source === 'comunica'
      ? `Read with Comunica from ${esc(host)}\u2019s ActivityPub documents.`
      : `${esc(host)} refuses unsigned requests for profile documents (HTTP ${esc(p.refused ?? '?')}), so this header comes from its Mastodon API. The posts below are still read with Comunica.`;
    const el2 = $q('.profile-head');
    el2.classList.remove('loading');
    el2.innerHTML = `
      <div class="banner">${p.header ? `<img src="${esc(p.header)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</div>
      <div class="profile-id">
        ${avatar(p.actor, info, 'avatar big')}
        <a class="ghost-btn" href="${esc(p.url ?? p.actor)}" target="_blank" rel="noopener">${ICONS.external}<span>Open on ${esc(host)}</span></a>
      </div>
      <div class="pad">
        <h2 class="display-name">${esc(p.name || p.username)}</h2>
        <p class="acct">${esc(handle(p.actor, info))}</p>
        ${p.summary ? `<div class="bio">${clean(p.summary)}</div>` : ''}
        ${p.fields?.length ? `<dl class="fields">${p.fields.map(f => `<div><dt>${esc(f.name)}</dt><dd>${clean(f.value)}</dd></div>`).join('')}</dl>` : ''}
        <p class="counts"><span><b>${bigCount(p.counts.posts)}</b> posts</span><span><b>${bigCount(p.counts.following)}</b> following</span><span><b>${bigCount(p.counts.followers)}</b> followers</span>${joined ? `<span>Joined ${esc(joined)}</span>` : ''}</p>
        <p class="source ${p.source}">${source}</p>
      </div>`;
  }

  // A boosted post, or an own post that the outbox links to without embedding it.
  async function linked(li, item) {
    const n = await ctx.client.note(item.object, { tag: item.boost ? 'boost' : 'outbox', signal });
    if (!n.author) {
      li.innerHTML = unreadableCard(item.object, n.status, self);
      return;
    }
    const boostedBy = item.boost ? self : undefined;
    const draw = info => { li.innerHTML = statusCard(n, { info, boostedBy, replyTo: true }); };
    if (n.author === self.actor) return draw(self);
    draw(null);
    ctx.client.author(n.author).then(info => info && !signal.aborted && draw(info));
  }

  async function loadPage(url) {
    loading = true;
    const more = $q('.more');
    more.disabled = true;
    more.textContent = 'Loading\u2026';
    const pg = await ctx.client.page(url, { signal });
    const list = $q('.timeline');
    const boosts = [];
    for (const item of pg.items) {
      const li = document.createElement('li');
      const n = item.create && pg.notes.get(item.object);
      if (n) {
        li.innerHTML = statusCard(n, { info: n.author === self.actor ? self : null, replyTo: true });
      } else {
        li.innerHTML = loadingCard(`Fetching ${item.boost ? 'a boosted post' : 'a post'} from ${new URL(item.object).host}\u2026`);
        boosts.push(linked(li, item).catch(() => { li.innerHTML = unreadableCard(item.object, ctx.client.statusOf(item.object), self); }));
      }
      list.append(li);
    }
    next = pg.next;
    more.hidden = !next;
    more.disabled = false;
    more.textContent = 'Show older posts';
    await Promise.all(boosts);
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
    self = { actor: p.actor, name: p.name, username: p.username, icon: p.icon };
    ctx.setTitle(p.name || handle(p.actor, p));
    head(p);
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
