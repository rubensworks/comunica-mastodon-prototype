// One outbox item as a card: an embedded post at once, a boosted or linked post once its card nears the viewport,
// or at once when `eager`. Its number of replies comes once the card nears the viewport, as most servers
// only list replies, page by page, in a collection that states no total. `boosters` gives the accounts that
// boosted the post as far as the outboxes read so far show, newest first.
import { boostedLine, loadingCard, replyStat, statusCard, unreadableCard } from './cards.js';
import { whenNear } from './near.js';

export function outboxItem(ctx, li, item, note, by, signal, { eager = false, boosters = () => (item.boost ? [by] : []) } = {}) {
  const draw = (n, info) => { li.innerHTML = statusCard(n, { info, boostedBy: boosters(), replyTo: true }); };
  const unreadable = status => { li.innerHTML = unreadableCard(item.object, status, boosters()); };
  const countReplies = n => {
    if (n.replyCount || !n.repliesAt) return;
    whenNear(li, signal).then(() => ctx.client.replyTotal(n, { signal })).then(listed => {
      if (!listed || signal.aborted) return;
      n.replyCount = listed;
      li.querySelector('[data-stat="replies"]')?.replaceWith(document.createRange()
        .createContextualFragment(replyStat(listed.count, 0, null, new URL(n.url).host, listed)));
    }).catch(() => {});
  };
  const show = n => {
    countReplies(n);
    if (n.author === by.actor) return draw(n, by);
    draw(n, null);
    ctx.client.author(n.author).then(info => info && !signal.aborted && draw(n, info));
  };
  if (note) return Promise.resolve(show(note));
  li.innerHTML = loadingCard(`Fetching ${item.boost ? 'a boosted post' : 'a post'} from ${new URL(item.object).host}\u2026`);
  return (eager ? Promise.resolve() : whenNear(li, signal))
    .then(() => ctx.client.note(item.object, { tag: item.boost ? 'boost' : 'outbox', signal }))
    .then(n => (n.author ? show(n) : unreadable(n.status)))
    .catch(() => { if (!signal.aborted) unreadable(ctx.client.statusOf(item.object)); });
}

// Brings the line of who boosted a drawn card up to date, without drawing the rest of the card again.
export function setBoosted(li, list) {
  const article = li.querySelector('article.status:not(.loading)');
  if (!article) return;
  const old = article.querySelector(':scope > .boosted');
  if ((old?.dataset.by ?? '') === list.map(b => b.actor).join(' ')) return;
  const line = boostedLine(list, { more: !article.classList.contains('unreadable') });
  if (old) old.remove();
  if (line) article.insertAdjacentHTML('afterbegin', line);
}
