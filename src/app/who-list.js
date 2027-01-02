// Who boosted or favourited a post, read when its count is clicked, from the shares or likes collection of the post.
// ActivityPub defines these as the Announce and Like activities the post received, but many servers, such as Mastodon,
// publish only their number. Then the boosts in the outboxes read so far, which the card names, are listed instead.
import { esc } from '../ui.js';
import { avatar, handle, navLink } from './cards.js';

const WORDS = {
  likes: { verb: 'favourited', noun: 'favourites' },
  shares: { verb: 'boosted', noun: 'boosts' },
};
const BATCH = 20;

const hostOf = url => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

// Opens the list of a count's accounts below its card, or closes it when it is open.
export function toggleWho(client, button) {
  const card = button.closest('article.status');
  const panel = card?.querySelector('.who-list');
  if (!panel) return;
  const kind = button.dataset.who;
  const closing = !panel.hidden && panel.dataset.kind === kind;
  panel.stop?.abort();
  for (const b of card.querySelectorAll('button[data-who]')) b.setAttribute('aria-expanded', String(!closing && b === button));
  panel.hidden = closing;
  if (closing) return;
  panel.dataset.kind = kind;
  panel.stop = new AbortController();
  const at = card.querySelector(`footer button[data-who="${kind}"]`)?.dataset.at;
  const seen = kind === 'shares' ? card.querySelector(':scope > .boosted')?.dataset.by.split(' ').filter(Boolean) ?? [] : [];
  show(client, panel, WORDS[kind], at, card.dataset.url, seen, panel.stop.signal);
}

function refusal(host, status) {
  if (status === 401 || status === 403) return `${esc(host)} only shows this list to servers that sign their requests.`;
  if (status === 404 || status === 410) return `${esc(host)} no longer has this list.`;
  return status ? `${esc(host)} answered HTTP ${esc(status)}.` : `${esc(host)} did not answer.`;
}

async function show(client, panel, w, at, post, seen, signal) {
  const paint = html => { if (!signal.aborted) panel.innerHTML = html; };
  // A server that lists no accounts: what it says, then the boosts the outboxes read here show.
  const unlisted = text => {
    paint(`<p class="muted">${text}</p>`);
    if (!seen.length || signal.aborted) return;
    const list = document.createElement('ul');
    for (const actor of seen) list.append(entry(client, { actor }, signal));
    panel.insertAdjacentHTML('beforeend', '<p class="muted">The outboxes read here show boosts by:</p>');
    panel.append(list);
  };
  if (!at) return unlisted(`${esc(hostOf(post))} publishes no list of ${w.noun} for this post.`);
  const host = hostOf(at);
  paint(`<p class="muted">Reading who ${w.verb} this post from ${esc(host)}\u2026</p>`);
  const got = await client.reactions(at, { signal }).catch(() => null);
  if (signal.aborted) return;
  if (!got || got.status !== 200) return unlisted(refusal(host, got?.status));
  if (!got.items.length) {
    return unlisted(got.total
      ? `${esc(host)} publishes only the number of ${w.noun}, not who ${w.verb} this post.`
      : seen.length ? `${esc(host)} lists no ${w.noun}.` : `No ${w.noun} yet.`);
  }
  const listed = got.items.length;
  const note = got.total != null && got.total > listed
    ? `<p class="muted">${esc(host)} lists ${listed}${got.more ? '+' : ''} of ${got.total} ${w.noun}.</p>`
    : '';
  paint(`${note}<ul></ul><button type="button" class="ghost more-who" hidden>Show more</button>`);
  const list = panel.querySelector('ul');
  const more = panel.querySelector('.more-who');
  let shown = 0;
  const next = () => {
    for (const item of got.items.slice(shown, shown + BATCH)) list.append(entry(client, item, signal));
    shown = Math.min(shown + BATCH, listed);
    more.hidden = shown >= listed;
  };
  more.onclick = next;
  next();
}

// One account, named once its actor document is read; an activity the list only links to is read first.
function entry(client, item, signal) {
  const li = document.createElement('li');
  const draw = (actor, info) => {
    if (signal.aborted) return;
    const who = handle(actor, info);
    const name = info?.name || who;
    li.innerHTML = navLink('profile', actor, `${avatar(actor, info)}<span class="who-name">${esc(name)}</span>${name === who ? '' : `<span class="acct">${esc(who)}</span>`}`);
  };
  li.innerHTML = '<span class="muted">\u2026</span>';
  (item.actor ? Promise.resolve(item.actor) : client.activityActor(item.id, { signal }))
    .then(actor => {
      if (!actor) return li.remove();
      draw(actor, null);
      return client.author(actor).then(info => info && draw(actor, info));
    })
    .catch(() => li.remove());
  return li;
}
