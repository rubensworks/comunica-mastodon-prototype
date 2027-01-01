import { ContentRenderer } from './ContentRenderer';

export interface IProfileView {
  url: string;
  handle: string;
  name: string;
  summary: string;
  icon?: string;
  image?: string;
  fields: { name: string; value: string }[];
  followingCount: number;
  language?: string;
}

export interface IPostView {
  url: string;
  published: Date;
  updated?: Date;
  html: string;
  summary?: string;
  inReplyTo?: string;
  pinned: boolean;
  language?: string;
  attachments: { url: string; mediaType: string; alt?: string }[];
}

const STYLE = `
:root { color-scheme: light dark; --muted: #667; --line: #ddd; --accent: #3a5bd9; }
@media (prefers-color-scheme: dark) { :root { --muted: #99a; --line: #333; --accent: #8ea4ff; } }
body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 0 auto; padding: 1rem; }
a { color: var(--accent); }
header img.banner { width: 100%; max-height: 12rem; object-fit: cover; border-radius: .5rem; }
.who { display: flex; gap: .75rem; align-items: center; }
.who img { width: 3rem; height: 3rem; border-radius: .5rem; object-fit: cover; }
.who .name { font-weight: 600; }
.muted, .who .handle, time { color: var(--muted); font-size: .9rem; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; }
dt { font-weight: 600; }
dd { margin: 0; }
article { border-top: 1px solid var(--line); padding: 1rem 0; }
article .meta { display: flex; justify-content: space-between; gap: 1rem; }
article img, article video { max-width: 100%; border-radius: .5rem; }
.mention span, .hashtag span { text-decoration: inherit; }
footer { border-top: 1px solid var(--line); padding-top: 1rem; }
`;

/**
 * The HTML pages that browsers get, at the same URLs as the ActivityPub documents.
 */
export class HtmlPages {
  protected static readonly escape = ContentRenderer.escape;

  public static formatDate(date: Date): string {
    return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }

  /**
   * Plain text of some HTML, for descriptions.
   * @param html Some HTML.
   * @param length The maximum length.
   */
  public static excerpt(html: string, length = 200): string {
    const text = html
      .replaceAll(/<br\s*\/?>|<\/p>/gu, ' ')
      .replaceAll(/<[^>]*>/gu, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', '\'')
      .replaceAll('&amp;', '&')
      .replaceAll(/\s+/gu, ' ')
      .trim();
    return text.length > length ? `${text.slice(0, length - 1)}…` : text;
  }

  protected static document(options: {
    title: string;
    description: string;
    url: string;
    image?: string;
    language?: string;
    body: string;
  }): string {
    const escape = HtmlPages.escape;
    return `<!DOCTYPE html>
<html lang="${escape(options.language ?? 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(options.title)}</title>
<meta name="description" content="${escape(options.description)}">
<meta property="og:title" content="${escape(options.title)}">
<meta property="og:description" content="${escape(options.description)}">
<meta property="og:url" content="${escape(options.url)}">
${options.image ? `<meta property="og:image" content="${escape(options.image)}">\n` : ''}<link rel="alternate" type="application/activity+json" href="${escape(options.url)}">
<style>${STYLE}</style>
</head>
<body>
${options.body}
</body>
</html>
`;
  }

  protected static who(profile: IProfileView): string {
    const escape = HtmlPages.escape;
    const icon = profile.icon ? `<img src="${escape(profile.icon)}" alt="">` : '';
    return `<div class="who">${icon}<div><a class="name" href="${escape(profile.url)}">${escape(profile.name)}</a><div class="handle">${escape(profile.handle)}</div></div></div>`;
  }

  protected static attachment(attachment: IPostView['attachments'][number]): string {
    const escape = HtmlPages.escape;
    const alt = escape(attachment.alt ?? '');
    if (attachment.mediaType.startsWith('video/')) {
      return `<video controls src="${escape(attachment.url)}" aria-label="${alt}"></video>`;
    }
    if (attachment.mediaType.startsWith('audio/')) {
      return `<audio controls src="${escape(attachment.url)}" aria-label="${alt}"></audio>`;
    }
    return `<a href="${escape(attachment.url)}"><img src="${escape(attachment.url)}" alt="${alt}"></a>`;
  }

  protected static article(post: IPostView): string {
    const escape = HtmlPages.escape;
    const reply = post.inReplyTo ?
      `<p class="muted">In reply to <a href="${escape(post.inReplyTo)}">${escape(post.inReplyTo)}</a></p>` :
      '';
    const attachments = post.attachments.map(attachment => HtmlPages.attachment(attachment)).join('\n');
    const body = `${post.html}\n${attachments}`;
    const content = post.summary === undefined ?
      body :
      `<details><summary>${escape(post.summary)}</summary>\n${body}\n</details>`;
    const updated = post.updated ? ` · edited ${HtmlPages.formatDate(post.updated)}` : '';
    const pinned = post.pinned ? '<span class="muted">Pinned</span>' : '<span></span>';
    return `<article${post.language ? ` lang="${escape(post.language)}"` : ''}>
<div class="meta">${pinned}<a href="${escape(post.url)}"><time datetime="${post.published.toISOString()}">${HtmlPages.formatDate(post.published)}</time></a></div>
${reply}${content}
${updated ? `<p class="muted">${updated.slice(3)}</p>\n` : ''}</article>`;
  }

  protected static footer(profile: IProfileView): string {
    return `<footer class="muted">Follow or reply from any fediverse account: search for <strong>${HtmlPages.escape(profile.handle)}</strong> or for the URL of a post on your server.</footer>`;
  }

  public static profile(profile: IProfileView, posts: IPostView[]): string {
    const escape = HtmlPages.escape;
    const fields = profile.fields.length > 0 ?
      `<dl>\n${profile.fields.map(field => `<dt>${escape(field.name)}</dt><dd>${field.value}</dd>`).join('\n')}\n</dl>\n` :
      '';
    const sorted = [ ...posts.filter(post => post.pinned), ...posts.filter(post => !post.pinned) ];
    return HtmlPages.document({
      title: `${profile.name} (${profile.handle})`,
      description: HtmlPages.excerpt(profile.summary),
      url: profile.url,
      image: profile.icon,
      language: profile.language,
      body: `<header>
${profile.image ? `<img class="banner" src="${escape(profile.image)}" alt="">\n` : ''}${HtmlPages.who(profile)}
${profile.summary}
${fields}<p class="muted">${posts.length} post${posts.length === 1 ? '' : 's'} · following ${profile.followingCount}</p>
</header>
<main>
${sorted.map(post => HtmlPages.article(post)).join('\n')}
</main>
${HtmlPages.footer(profile)}`,
    });
  }

  public static post(profile: IProfileView, post: IPostView): string {
    return HtmlPages.document({
      title: `${profile.name}: ${HtmlPages.excerpt(post.summary ?? post.html, 60)}`,
      description: HtmlPages.excerpt(post.summary ?? post.html),
      url: post.url,
      image: post.attachments.find(attachment => attachment.mediaType.startsWith('image/'))?.url ?? profile.icon,
      language: post.language ?? profile.language,
      body: `<header>${HtmlPages.who(profile)}</header>
<main>
${HtmlPages.article(post)}
</main>
${HtmlPages.footer(profile)}`,
    });
  }

  public static tag(profile: IProfileView, name: string, url: string, posts: IPostView[]): string {
    return HtmlPages.document({
      title: `${name} by ${profile.name}`,
      description: `Posts of ${profile.name} tagged ${name}`,
      url,
      language: profile.language,
      body: `<header>${HtmlPages.who(profile)}<h1>${HtmlPages.escape(name)}</h1></header>
<main>
${posts.map(post => HtmlPages.article(post)).join('\n')}
</main>
${HtmlPages.footer(profile)}`,
    });
  }
}
