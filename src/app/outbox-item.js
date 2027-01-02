// One outbox item as a card: an embedded post at once, a boosted or linked post once its card nears the viewport,
// or at once when `eager`.
import { loadingCard, statusCard, unreadableCard } from './cards.js';
import { whenNear } from './near.js';

export function outboxItem(ctx, li, item, note, by, signal, { eager = false } = {}) {
  const boostedBy = item.boost ? by : undefined;
  const draw = (n, info) => { li.innerHTML = statusCard(n, { info, boostedBy, replyTo: true }); };
  const show = n => {
    if (n.author === by.actor) return draw(n, by);
    draw(n, null);
    ctx.client.author(n.author).then(info => info && !signal.aborted && draw(n, info));
  };
  if (note) return Promise.resolve(show(note));
  li.innerHTML = loadingCard(`Fetching ${item.boost ? 'a boosted post' : 'a post'} from ${new URL(item.object).host}\u2026`);
  return (eager ? Promise.resolve() : whenNear(li, signal))
    .then(() => ctx.client.note(item.object, { tag: item.boost ? 'boost' : 'outbox', signal }))
    .then(n => (n.author ? show(n) : (li.innerHTML = unreadableCard(item.object, n.status, boostedBy))))
    .catch(() => { if (!signal.aborted) li.innerHTML = unreadableCard(item.object, ctx.client.statusOf(item.object), boostedBy); });
}
