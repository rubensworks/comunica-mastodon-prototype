// A box for a post in Markdown, with an optional content warning, public or unlisted. Editing a post uses the same box,
// filled with the post's Markdown, without the choice of audience.
import { esc } from '../ui.js';

export function composer({ text = '', cw = '', edit = false, onSubmit, onCancel = () => {} }) {
  const form = document.createElement('form');
  form.className = `composer${edit ? ' editing' : ''}`;
  form.innerHTML = `
    <textarea name="text" rows="${edit ? 5 : 3}" required aria-label="${edit ? 'The post, in Markdown' : 'New post, in Markdown'}" placeholder="Write a post, in Markdown"></textarea>
    <input name="cw" aria-label="Content warning" placeholder="Content warning, shown instead of the post until it is opened" autocomplete="off" hidden>
    <div class="composer-bar">
      <button type="button" class="ghost cw-toggle" aria-pressed="false" title="Hide the post behind a content warning">CW</button>
      ${edit ? '' : `<select name="visibility" aria-label="Who sees it">
        <option value="public">Public</option>
        <option value="unlisted" title="Not on public timelines or hashtag pages">Unlisted</option>
      </select>`}
      <span class="composer-note" aria-live="polite"></span>
      ${edit ? '<button type="button" class="ghost cancel">Cancel</button>' : ''}
      <button type="submit">${edit ? 'Save' : 'Post'}</button>
    </div>`;
  const field = name => form.elements.namedItem(name);
  const toggle = form.querySelector('.cw-toggle');
  const note = html => { form.querySelector('.composer-note').innerHTML = html; };
  const showCw = on => {
    field('cw').hidden = !on;
    toggle.setAttribute('aria-pressed', String(on));
  };
  field('text').value = text;
  field('cw').value = cw;
  showCw(!!cw);

  toggle.onclick = () => {
    const on = field('cw').hidden;
    showCw(on);
    if (on) field('cw').focus();
    else field('cw').value = '';
  };
  form.querySelector('.cancel')?.addEventListener('click', () => onCancel());
  field('text').addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  // Enter in the content warning goes on to the text, rather than sending the post.
  field('cw').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      field('text').focus();
    }
  });
  form.onsubmit = async e => {
    e.preventDefault();
    const fields = { text: field('text').value, cw: field('cw').hidden ? '' : field('cw').value, visibility: field('visibility')?.value };
    if (!fields.text.trim()) return;
    const buttons = [...form.querySelectorAll('button, select')];
    const busy = on => {
      buttons.forEach(b => { b.disabled = on; });
      field('text').readOnly = on;
      field('cw').readOnly = on;
    };
    busy(true);
    note(edit ? 'Saving\u2026' : 'Posting\u2026');
    try {
      await onSubmit(fields, { note });
    } catch (err) {
      note(`<span class="composer-error">${esc(err.message)}</span>`);
    } finally {
      busy(false);
    }
  };

  return {
    el: form,
    note,
    reset() {
      form.reset();
      showCw(false);
    },
  };
}

// The post that a Create made, read from its server at once, as an outbox item.
export async function postedItem(client, location, actor) {
  const notes = await client.notesIn(location, { tag: 'post', label: 'Read new post' });
  const note = notes.get(location) ?? [...notes.values()].find(n => n.author === actor);
  return note ? { id: location, object: note.url, published: note.published, create: true, note } : null;
}

// The box for new posts of the signed-in account, which hands each new post to `onPosted` once its server serves it.
export function postComposer(ctx, onPosted) {
  const box = composer({
    async onSubmit(fields, { note }) {
      const location = await ctx.poster.create(fields);
      box.reset();
      const item = location ? await postedItem(ctx.client, location, ctx.poster.current()?.actor).catch(() => null) : null;
      if (item) onPosted(item);
      note(item ? 'Posted.' : 'Posted. It shows here once your server lists it.');
    },
  });
  return box.el;
}
