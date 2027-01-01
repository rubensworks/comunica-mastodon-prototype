import { ContentRenderer } from '../lib/ContentRenderer';

describe('ContentRenderer', () => {
  const renderer = new ContentRenderer({
    resolve: handle => handle === '@alice@example.org' ?
        { id: 'https://example.org/users/alice', url: 'https://example.org/@alice' } :
      undefined,
    tagUrl: tag => `https://www.example.org/tags/${tag.toLowerCase()}`,
  });
  const alice = '<span class="h-card" translate="no"><a href="https://example.org/@alice" class="u-url mention">@<span>alice</span></a></span>';

  it('should escape HTML', () => {
    expect(ContentRenderer.escape(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('should render Markdown with line breaks', () => {
    expect(renderer.render('Hello **world**\nnext line\n\nnext paragraph')).toEqual({
      html: '<p>Hello <strong>world</strong><br>next line</p>\n<p>next paragraph</p>',
      mentions: [],
      hashtags: [],
    });
  });

  it('should render resolved mentions like Mastodon', () => {
    expect(renderer.render('Hi @alice@Example.org!')).toEqual({
      html: `<p>Hi ${alice}!</p>`,
      mentions: [ '@alice@example.org' ],
      hashtags: [],
    });
  });

  it('should keep unresolved mentions as text', () => {
    expect(renderer.render('Hi @bob@other.example and @alice@example.org.')).toEqual({
      html: `<p>Hi @bob@other.example and ${alice}.</p>`,
      mentions: [ '@bob@other.example', '@alice@example.org' ],
      hashtags: [],
    });
  });

  it('should render hashtags like Mastodon', () => {
    expect(renderer.render('#Fediverse and #über, twice #fediverse, not #123')).toEqual({
      html: '<p><a href="https://www.example.org/tags/fediverse" class="mention hashtag" rel="tag">#<span>Fediverse</span></a> and <a href="https://www.example.org/tags/über" class="mention hashtag" rel="tag">#<span>über</span></a>, twice <a href="https://www.example.org/tags/fediverse" class="mention hashtag" rel="tag">#<span>fediverse</span></a>, not #123</p>',
      mentions: [],
      hashtags: [ 'Fediverse', 'über', 'fediverse' ],
    });
  });

  it('should not find mentions and hashtags in words, URLs, e-mail addresses and code', () => {
    const result = renderer.render('a@alice@example.org a#b &#35; https://example.org/@alice@example.org/#c ' +
      'me@example.org `@alice@example.org #d`');
    expect(result.mentions).toEqual([]);
    expect(result.hashtags).toEqual([]);
    expect(result.html).toBe('<p>a@<a href="mailto:alice@example.org">alice@example.org</a> a#b &#35; <a href="https://example.org/@alice@example.org/#c">https://example.org/@alice@example.org/#c</a> <a href="mailto:me@example.org">me@example.org</a> <code>@alice@example.org #d</code></p>');
  });

  it('should not render mentions and hashtags in link texts', () => {
    expect(renderer.render('[@alice@example.org #a](https://example.org/ "Title") [b](https://example.org/b)')).toEqual({
      html: '<p><a href="https://example.org/" title="Title">@alice@example.org #a</a> <a href="https://example.org/b">b</a></p>',
      mentions: [],
      hashtags: [],
    });
  });

  it('should start each rendering without earlier mentions', () => {
    renderer.render('#a @alice@example.org');
    expect(renderer.render('text')).toEqual({ html: '<p>text</p>', mentions: [], hashtags: []});
  });
});
