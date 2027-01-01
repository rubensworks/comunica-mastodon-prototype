import type { IPostView, IProfileView } from '../lib/HtmlPages';
import { HtmlPages } from '../lib/HtmlPages';

describe('HtmlPages', () => {
  const profile: IProfileView = {
    url: 'https://www.example.org/ap/alice',
    handle: '@alice@example.org',
    name: 'Alice <3',
    summary: '<p>Bio</p>',
    icon: 'https://www.example.org/ap/alice/media/avatar.png',
    image: 'https://www.example.org/ap/alice/media/header.png',
    fields: [{ name: 'Website', value: '<a href="https://www.example.org/">www.example.org</a>' }],
    followingCount: 2,
    language: 'nl',
  };
  const post: IPostView = {
    url: 'https://www.example.org/ap/alice/posts/p',
    published: new Date('2027-01-01T12:34:56Z'),
    html: '<p>Hello <b>world</b></p>',
    pinned: false,
    attachments: [],
  };

  it('should format dates in UTC', () => {
    expect(HtmlPages.formatDate(new Date('2027-01-01T12:34:56Z'))).toBe('2027-01-01 12:34 UTC');
  });

  it('should make plain text excerpts', () => {
    expect(HtmlPages.excerpt('<p>a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;</p><p>f<br>g</p>')).toBe('a & b <c> "d" \'e\' f g');
    expect(HtmlPages.excerpt('<p>abcdef</p>', 4)).toBe('abc…');
  });

  it('should render profiles with pinned posts first', () => {
    const html = HtmlPages.profile(profile, [
      { ...post, url: `${post.url}1` },
      { ...post, url: `${post.url}2`, pinned: true },
    ]);
    expect(html).toContain('<html lang="nl">');
    expect(html).toContain('<title>Alice &lt;3 (@alice@example.org)</title>');
    expect(html).toContain('<meta name="description" content="Bio">');
    expect(html).toContain('<meta property="og:image" content="https://www.example.org/ap/alice/media/avatar.png">');
    expect(html).toContain('<link rel="alternate" type="application/activity+json" href="https://www.example.org/ap/alice">');
    expect(html).toContain('<img class="banner" src="https://www.example.org/ap/alice/media/header.png" alt="">');
    expect(html).toContain('<dt>Website</dt><dd><a href="https://www.example.org/">www.example.org</a></dd>');
    expect(html).toContain('2 posts · following 2');
    expect(html.indexOf(`${post.url}2`)).toBeLessThan(html.indexOf(`${post.url}1`));
    expect(html).toContain('<span class="muted">Pinned</span>');
  });

  it('should render minimal profiles', () => {
    const html = HtmlPages.profile({ ...profile, icon: undefined, image: undefined, fields: [], language: undefined }, [ post ]);
    expect(html).toContain('<html lang="en">');
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('class="banner"');
    expect(html).not.toContain('<dl>');
    expect(html).toContain('1 post · following 2');
  });

  it('should render posts', () => {
    const html = HtmlPages.post(profile, post);
    expect(html).toContain('<title>Alice &lt;3: Hello world</title>');
    expect(html).toContain('<time datetime="2027-01-01T12:34:56.000Z">2027-01-01 12:34 UTC</time>');
    expect(html).toContain('<p>Hello <b>world</b></p>');
    expect(html).toContain('<article>');
    expect(html).toContain('<meta property="og:image" content="https://www.example.org/ap/alice/media/avatar.png">');
    expect(html).not.toContain('In reply to');
    expect(html).not.toContain('<details>');
  });

  it('should render replies, content warnings, edits and attachments', () => {
    const html = HtmlPages.post(profile, {
      ...post,
      language: 'de',
      summary: 'Spoilers',
      inReplyTo: 'https://social.example/users/carol/statuses/1',
      updated: new Date('2027-01-02T00:00:00Z'),
      attachments: [
        { url: 'https://cdn.example/a.png', mediaType: 'image/png', alt: 'A "square"' },
        { url: 'https://cdn.example/b.mp4', mediaType: 'video/mp4' },
        { url: 'https://cdn.example/c.mp3', mediaType: 'audio/mpeg', alt: 'Song' },
      ],
    });
    expect(html).toContain('<html lang="de">');
    expect(html).toContain('<article lang="de">');
    expect(html).toContain('<title>Alice &lt;3: Spoilers</title>');
    expect(html).toContain('In reply to <a href="https://social.example/users/carol/statuses/1">');
    expect(html).toContain('<details><summary>Spoilers</summary>');
    expect(html).toContain('<p class="muted">edited 2027-01-02 00:00 UTC</p>');
    expect(html).toContain('<img src="https://cdn.example/a.png" alt="A &quot;square&quot;">');
    expect(html).toContain('<video controls src="https://cdn.example/b.mp4" aria-label=""></video>');
    expect(html).toContain('<audio controls src="https://cdn.example/c.mp3" aria-label="Song"></audio>');
    expect(html).toContain('<meta property="og:image" content="https://cdn.example/a.png">');
  });

  it('should render posts without any image', () => {
    const html = HtmlPages.post({ ...profile, icon: undefined }, post);
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('<img');
  });

  it('should render tag pages', () => {
    const html = HtmlPages.tag(profile, '#Café', 'https://www.example.org/ap/alice/tags/caf%C3%A9', [ post ]);
    expect(html).toContain('<title>#Café by Alice &lt;3</title>');
    expect(html).toContain('<h1>#Café</h1>');
    expect(html).toContain('<p>Hello <b>world</b></p>');
  });
});
