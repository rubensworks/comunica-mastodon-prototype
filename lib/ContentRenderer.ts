import type { RendererObject, TokenizerAndRendererExtension, Tokens } from 'marked';
import { Marked } from 'marked';

// The username and domain rules of Mastodon, which other servers accept too.
const MENTION_REGEX = /^@([a-z0-9_]+(?:[.-]+[a-z0-9_]+)*)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/iu;
const MENTION_START_REGEX = /@[a-z0-9_]+(?:[.-]+[a-z0-9_]+)*@[a-z0-9-]+\.[a-z0-9-]/iu;
const MENTION_PRECEDING_REGEX = /[\p{L}\p{N}_@/]$/u;
const HASHTAG_REGEX = /^#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/u;
const HASHTAG_START_REGEX = /#[\p{L}\p{N}_]/u;
const HASHTAG_PRECEDING_REGEX = /[\p{L}\p{N}_&/#]$/u;

export interface IResolvedActor {
  id: string;
  url: string;
}

export interface IRenderedContent {
  html: string;
  /**
   * The handles of the mentioned actors, such as @alice@example.org, resolved or not.
   */
  mentions: string[];
  /**
   * The hashtags, without #, as written.
   */
  hashtags: string[];
}

interface IMentionToken extends Tokens.Generic {
  username: string;
  domain: string;
}

interface IHashtagToken extends Tokens.Generic {
  tag: string;
}

export interface IContentRendererOptions {
  resolve: (handle: string) => IResolvedActor | undefined;
  tagUrl: (tag: string) => string;
}

/**
 * Renders Markdown to the HTML that fediverse servers expect,
 * with mentions and hashtags like Mastodon renders them.
 */
export class ContentRenderer {
  private readonly marked: Marked;
  private mentions: string[] = [];
  private hashtags: string[] = [];
  private insideLink = false;

  public constructor(private readonly options: IContentRendererOptions) {
    this.marked = new Marked({ gfm: true, breaks: true, async: false });
    this.marked.use({
      extensions: [ this.mentionExtension(), this.hashtagExtension() ],
      renderer: this.linkRenderer(),
    });
  }

  public static escape(text: string): string {
    return text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll('\'', '&#39;');
  }

  /**
   * Check if the inline token before a mention or hashtag lets it start, so it is not part of a word.
   * @param tokens The inline tokens before it.
   * @param preceding A regex for the characters that may not precede it.
   */
  protected static canStartAfter(tokens: Tokens.Generic[], preceding: RegExp): boolean {
    const previous = tokens.at(-1);
    return !previous || !preceding.test(previous.raw);
  }

  protected mentionExtension(): TokenizerAndRendererExtension {
    return {
      name: 'mention',
      level: 'inline',
      start: src => MENTION_START_REGEX.exec(src)?.index,
      tokenizer: (src, tokens) => {
        const match = MENTION_REGEX.exec(src);
        if (match && ContentRenderer.canStartAfter(tokens, MENTION_PRECEDING_REGEX)) {
          return { type: 'mention', raw: match[0], username: match[1], domain: match[2].toLowerCase() };
        }
      },
      renderer: (generic: Tokens.Generic) => {
        const token = <IMentionToken> generic;
        if (this.insideLink) {
          return ContentRenderer.escape(token.raw);
        }
        const handle = `@${token.username}@${token.domain}`;
        this.mentions.push(handle);
        const actor = this.options.resolve(handle);
        if (!actor) {
          return ContentRenderer.escape(token.raw);
        }
        return `<span class="h-card" translate="no"><a href="${ContentRenderer.escape(actor.url)}" class="u-url mention">@<span>${ContentRenderer.escape(token.username)}</span></a></span>`;
      },
    };
  }

  protected hashtagExtension(): TokenizerAndRendererExtension {
    return {
      name: 'hashtag',
      level: 'inline',
      start: src => HASHTAG_START_REGEX.exec(src)?.index,
      tokenizer: (src, tokens) => {
        const match = HASHTAG_REGEX.exec(src);
        if (match && ContentRenderer.canStartAfter(tokens, HASHTAG_PRECEDING_REGEX)) {
          return { type: 'hashtag', raw: match[0], tag: match[1] };
        }
      },
      renderer: (generic: Tokens.Generic) => {
        const token = <IHashtagToken> generic;
        if (this.insideLink) {
          return ContentRenderer.escape(token.raw);
        }
        this.hashtags.push(token.tag);
        return `<a href="${ContentRenderer.escape(this.options.tagUrl(token.tag))}" class="mention hashtag" rel="tag">#<span>${ContentRenderer.escape(token.tag)}</span></a>`;
      },
    };
  }

  /**
   * Render links without mentions and hashtags in their text, as those are links too.
   */
  protected linkRenderer(): RendererObject {
    // eslint-disable-next-line ts/no-this-alias
    const renderer = this;
    return {
      link(this: { parser: { parseInline: (tokens: Tokens.Generic[]) => string }}, token: Tokens.Link): string {
        renderer.insideLink = true;
        const text = this.parser.parseInline(token.tokens);
        renderer.insideLink = false;
        const title = token.title ? ` title="${ContentRenderer.escape(token.title)}"` : '';
        return `<a href="${ContentRenderer.escape(token.href)}"${title}>${text}</a>`;
      },
    };
  }

  public render(markdown: string): IRenderedContent {
    this.mentions = [];
    this.hashtags = [];
    const html = (<string> this.marked.parse(markdown)).trim();
    return { html, mentions: [ ...new Set(this.mentions) ], hashtags: [ ...new Set(this.hashtags) ]};
  }
}
