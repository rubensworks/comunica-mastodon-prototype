// Edit and Delete on the cards of the signed-in account's posts. Edit loads the post's Markdown from its server;
// after a change, the card shows the post as its server serves it then.
import { esc } from '../ui.js';
import { OWN_ACTIONS, statusBody } from './cards.js';
import { composer } from './composer.js';

const CONFIRM = '<span class="own confirm">Delete this post? <button type="button" class="own-action danger" data-own="confirm">Delete</button><button type="button" class="own-action" data-own="keep">Keep</button></span>';

function say(article, html) {
  let p = article.querySelector('.own-note');
  if (!p) {
    p = document.createElement('p');
    p.className = 'own-note';
    p.setAttribute('aria-live', 'polite');
    article.querySelector('.actions').after(p);
  }
  p.innerHTML = html;
}

async function edit(article, url, { poster, client }) {
  const body = article.querySelector('.status-body');
  if (article.classList.contains('editing')) return;
  article.classList.add('editing');
  say(article, 'Loading the post\u2026');
  let source;
  try {
    source = await poster.source(url);
  } catch (err) {
    article.classList.remove('editing');
    say(article, esc(err.message));
    return;
  }
  say(article, '');
  const before = body.innerHTML;
  const close = () => {
    article.classList.remove('editing');
    body.innerHTML = before;
  };
  const box = composer({
    ...source,
    edit: true,
    onCancel: close,
    async onSubmit(fields) {
      await poster.update(url, fields);
      close();
      try {
        await client.reread(url);
        body.innerHTML = statusBody(await client.note(url, { tag: 'post', label: 'Read edited post' }));
        say(article, 'Saved.');
      } catch {
        say(article, 'Saved. Reload to see the change.');
      }
    },
  });
  body.replaceChildren(box.el);
  box.el.elements.namedItem('text').focus();
}

async function remove(article, url, { poster }) {
  const own = article.querySelector('.actions .own');
  own.outerHTML = '<span class="own">Deleting\u2026</span>';
  try {
    await poster.remove(url);
  } catch (err) {
    article.querySelector('.actions .own').outerHTML = OWN_ACTIONS;
    say(article, esc(err.message));
    return;
  }
  article.classList.add('deleted');
  article.querySelector('.status-body').innerHTML = '<p class="content muted">You deleted this post.</p>';
  article.querySelector('.actions').remove();
  article.querySelector('.who-list')?.remove();
  article.querySelector('.own-note')?.remove();
}

// Handles a click on one of the buttons that OWN_ACTIONS and CONFIRM draw.
export function ownAction(button, deps) {
  const article = button.closest('article.status');
  const url = article?.dataset.url;
  if (!url) return;
  const own = button.closest('.own');
  switch (button.dataset.own) {
    case 'edit': return edit(article, url, deps);
    case 'delete':
      own.outerHTML = CONFIRM;
      return article.querySelector('.own [data-own="keep"]').focus();
    case 'keep':
      own.outerHTML = OWN_ACTIONS;
      return undefined;
    default: return remove(article, url, deps);
  }
}
