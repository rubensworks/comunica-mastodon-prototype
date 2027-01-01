import * as Path from 'node:path';
import { ActorUrls } from './ActorUrls';
import type { IResolvedActor } from './ContentRenderer';
import { ContentRenderer } from './ContentRenderer';
import { HandleResolver } from './HandleResolver';
import type { IPostView, IProfileView } from './HtmlPages';
import { HtmlPages } from './HtmlPages';
import type { IActor, IMedia, IPost, ISite } from './Site';

export const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
export const CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  {
    toot: 'http://joinmastodon.org/ns#',
    schema: 'http://schema.org#',
    Hashtag: 'as:Hashtag',
    sensitive: 'as:sensitive',
    manuallyApprovesFollowers: 'as:manuallyApprovesFollowers',
    featured: { '@id': 'toot:featured', '@type': '@id' },
    discoverable: 'toot:discoverable',
    indexable: 'toot:indexable',
    PropertyValue: 'schema:PropertyValue',
    value: 'schema:value',
    webfinger: { '@id': 'https://purl.archive.org/socialweb/webfinger#webfinger', '@type': 'xsd:string' },
  },
];

export type JsonObject = Record<string, unknown>;

export interface IGeneratedSite {
  /**
   * JSON-LD documents by URL.
   */
  documents: Map<string, JsonObject>;
  /**
   * HTML pages by URL, served at the same URL as the document with the same URL, if any.
   */
  pages: Map<string, string>;
  /**
   * WebFinger responses by username.
   */
  webfinger: Map<string, JsonObject>;
  /**
   * Media files to copy, by URL.
   */
  media: Map<string, string>;
}

interface IRenderedPost {
  post: IPost;
  id: string;
  note: JsonObject;
  html: string;
  hashtags: string[];
}

/**
 * Generates the documents of a site, once the handles it mentions are resolved.
 */
export class SiteGenerator {
  public constructor(
    private readonly site: ISite,
    private readonly resolver: HandleResolver,
  ) {}

  public static date(date: Date): string {
    return date.toISOString().replace('.000Z', 'Z');
  }

  public static handle(site: ISite, actor: IActor): string {
    return `@${actor.username}@${site.domain}`;
  }

  /**
   * The handles the site needs resolved: those it follows, and those its actors mention.
   * @param site A site.
   */
  public static collectHandles(site: ISite): { following: string[]; mentions: string[] } {
    const renderer = new ContentRenderer({ resolve: () => {}, tagUrl: () => '' });
    const following: string[] = [];
    const mentions: string[] = [];
    for (const actor of site.actors) {
      following.push(...[ ...actor.following, ...actor.alsoKnownAs ].filter(entry => HandleResolver.isHandle(entry)));
      mentions.push(...renderer.render(actor.summary).mentions);
      for (const post of actor.posts) {
        mentions.push(...renderer.render(post.content).mentions);
      }
    }
    return { following, mentions };
  }

  public generate(): IGeneratedSite {
    const output: IGeneratedSite = { documents: new Map(), pages: new Map(), webfinger: new Map(), media: new Map() };
    for (const actor of this.site.actors) {
      this.generateActor(actor, output);
    }
    return output;
  }

  /**
   * Resolve an actor reference, which is either a URL or a handle.
   * @param reference A URL or handle.
   */
  protected actorId(reference: string): string {
    if (!HandleResolver.isHandle(reference)) {
      return reference;
    }
    const actor = this.resolver.get(reference);
    if (!actor) {
      throw new Error(`The handle ${reference} is not resolved`);
    }
    return actor.id;
  }

  protected generateActor(actor: IActor, output: IGeneratedSite): void {
    const urls = new ActorUrls(this.site, actor);
    const renderer = new ContentRenderer({
      resolve: handle => this.resolver.get(handle),
      tagUrl: tag => urls.tag(tag),
    });
    const language = actor.language ?? this.site.language;
    const posts = [ ...actor.posts ]
      .sort((a, b) => b.published.getTime() - a.published.getTime() || a.slug.localeCompare(b.slug))
      .map(post => this.renderPost(actor, post, urls, renderer, language));

    const summary = renderer.render(actor.summary);
    const actorDocument: JsonObject = {
      '@context': CONTEXT,
      id: urls.actor,
      type: 'Person',
      preferredUsername: actor.username,
      name: actor.name,
      summary: summary.html,
      url: urls.actor,
      inbox: urls.inbox,
      outbox: urls.outbox,
      following: urls.following,
      followers: urls.followers,
      featured: urls.featured,
      manuallyApprovesFollowers: actor.manuallyApprovesFollowers,
      discoverable: actor.discoverable,
      indexable: actor.indexable,
      webfinger: SiteGenerator.handle(this.site, actor).slice(1),
      ...actor.joined ? { published: SiteGenerator.date(actor.joined) } : {},
      ...actor.icon ? { icon: this.image(urls, actor.icon) } : {},
      ...actor.image ? { image: this.image(urls, actor.image) } : {},
      attachment: actor.fields.map(field => ({
        type: 'PropertyValue',
        name: field.name,
        value: SiteGenerator.fieldValue(field.value),
      })),
      tag: this.tags(summary.mentions, summary.hashtags, urls),
      ...actor.alsoKnownAs.length > 0 ? { alsoKnownAs: actor.alsoKnownAs.map(entry => this.actorId(entry)) } : {},
    };
    output.documents.set(urls.actor, actorDocument);
    output.webfinger.set(actor.username, this.webfinger(actor, urls));

    for (const media of [ actor.icon, actor.image, ...actor.posts.flatMap(post => post.attachments) ]) {
      if (media?.file) {
        output.media.set(urls.media(media), Path.join(actor.directory, 'media', media.file));
      }
    }

    for (const post of posts) {
      output.documents.set(post.id, { '@context': CONTEXT, ...post.note });
      output.documents.set(urls.activity(post.post.slug), { '@context': CONTEXT, ...this.create(post, urls) });
    }
    this.generateOutbox(posts, urls, output);
    const following = actor.following.map(entry => this.actorId(entry));
    output.documents.set(urls.following, SiteGenerator.collection(urls.following, following));
    output.documents.set(urls.followers, SiteGenerator.collection(urls.followers, []));
    const pinned = posts.filter(post => post.post.pinned);
    output.documents.set(urls.featured, SiteGenerator.collection(urls.featured, pinned.map(post => post.note)));

    const tags = new Map<string, { name: string; posts: IRenderedPost[] }>();
    for (const post of posts) {
      for (const hashtag of post.hashtags) {
        const url = urls.tag(hashtag);
        const entry = tags.get(url) ?? { name: hashtag, posts: []};
        entry.posts.push(post);
        tags.set(url, entry);
      }
    }
    for (const [ url, tag ] of tags) {
      output.documents.set(url, {
        ...SiteGenerator.collection(url, tag.posts.map(post => post.id)),
        name: `#${tag.name}`,
      });
    }

    if (this.site.html) {
      const profile: IProfileView = {
        url: urls.actor,
        handle: SiteGenerator.handle(this.site, actor),
        name: actor.name,
        summary: summary.html,
        icon: actor.icon ? urls.media(actor.icon) : undefined,
        image: actor.image ? urls.media(actor.image) : undefined,
        fields: actor.fields.map(field => ({ name: field.name, value: SiteGenerator.fieldValue(field.value) })),
        followingCount: following.length,
        language,
      };
      const views = posts.map(post => SiteGenerator.postView(post, urls));
      output.pages.set(urls.actor, HtmlPages.profile(profile, views));
      for (const view of views) {
        output.pages.set(view.url, HtmlPages.post(profile, view));
      }
      for (const [ url, tag ] of tags) {
        output.pages.set(url, HtmlPages.tag(profile, `#${tag.name}`, url, tag.posts.map(post =>
          views.find(view => view.url === post.id)!)));
      }
    }
  }

  protected renderPost(
    actor: IActor,
    post: IPost,
    urls: ActorUrls,
    renderer: ContentRenderer,
    siteLanguage?: string,
  ): IRenderedPost {
    const id = urls.post(post.slug);
    const content = renderer.render(post.content);
    const mentioned = content.mentions
      .map(handle => this.resolver.get(handle))
      .filter((entry): entry is IResolvedActor => entry !== undefined)
      .map(entry => entry.id);
    const followersAndMentions = [ urls.followers, ...new Set(mentioned) ];
    const [ to, cc ] = post.visibility === 'public' ?
        [[ PUBLIC ], followersAndMentions ] :
        [[ urls.followers ], [ PUBLIC, ...followersAndMentions.slice(1) ]];
    const language = post.language ?? siteLanguage;
    const note: JsonObject = {
      id,
      type: 'Note',
      summary: post.summary ?? null,
      inReplyTo: post.inReplyTo ?? null,
      published: SiteGenerator.date(post.published),
      ...post.updated ? { updated: SiteGenerator.date(post.updated) } : {},
      url: id,
      attributedTo: urls.actor,
      to,
      cc,
      sensitive: post.sensitive || post.summary !== undefined,
      content: content.html,
      ...language ? { contentMap: { [language]: content.html }} : {},
      attachment: post.attachments.map(media => ({
        type: 'Document',
        mediaType: media.mediaType,
        url: urls.media(media),
        name: media.alt ?? null,
      })),
      tag: this.tags(content.mentions, content.hashtags, urls),
    };
    return { post, id, note, html: content.html, hashtags: content.hashtags };
  }

  protected create(post: IRenderedPost, urls: ActorUrls): JsonObject {
    return {
      id: urls.activity(post.post.slug),
      type: 'Create',
      actor: urls.actor,
      published: post.note.published,
      to: post.note.to,
      cc: post.note.cc,
      object: post.note,
    };
  }

  protected generateOutbox(posts: IRenderedPost[], urls: ActorUrls, output: IGeneratedSite): void {
    const pageSize = this.site.pageSize;
    const pages = Math.max(1, Math.ceil(posts.length / pageSize));
    output.documents.set(urls.outbox, {
      '@context': CONTEXT,
      id: urls.outbox,
      type: 'OrderedCollection',
      totalItems: posts.length,
      first: urls.outboxPage(1),
      last: urls.outboxPage(pages),
    });
    for (let page = 1; page <= pages; page++) {
      output.documents.set(urls.outboxPage(page), {
        '@context': CONTEXT,
        id: urls.outboxPage(page),
        type: 'OrderedCollectionPage',
        partOf: urls.outbox,
        ...page < pages ? { next: urls.outboxPage(page + 1) } : {},
        ...page > 1 ? { prev: urls.outboxPage(page - 1) } : {},
        orderedItems: posts.slice((page - 1) * pageSize, page * pageSize).map(post => this.create(post, urls)),
      });
    }
  }

  public static collection(id: string, items: unknown[]): JsonObject {
    return { '@context': CONTEXT, id, type: 'OrderedCollection', totalItems: items.length, orderedItems: items };
  }

  protected tags(mentions: string[], hashtags: string[], urls: ActorUrls): JsonObject[] {
    const tags: JsonObject[] = [];
    for (const handle of mentions) {
      const actor = this.resolver.get(handle);
      if (actor) {
        tags.push({ type: 'Mention', href: actor.id, name: handle });
      }
    }
    for (const hashtag of hashtags) {
      tags.push({ type: 'Hashtag', href: urls.tag(hashtag), name: `#${hashtag}` });
    }
    return tags;
  }

  protected image(urls: ActorUrls, media: IMedia): JsonObject {
    return { type: 'Image', mediaType: media.mediaType, url: urls.media(media) };
  }

  protected webfinger(actor: IActor, urls: ActorUrls): JsonObject {
    return {
      subject: `acct:${actor.username}@${this.site.domain}`,
      aliases: [ urls.actor ],
      links: [
        { rel: 'self', type: 'application/activity+json', href: urls.actor },
        ...this.site.html ? [{ rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: urls.actor }] : [],
      ],
    };
  }

  /**
   * Render a profile field value as HTML, linking URLs with rel="me" so servers can verify them.
   * @param value A plain text value.
   */
  public static fieldValue(value: string): string {
    if (/^https?:\/\/\S+$/u.test(value)) {
      const text = value.replace(/^https?:\/\//u, '').replace(/\/$/u, '');
      return `<a href="${ContentRenderer.escape(value)}" rel="me nofollow noopener" target="_blank">${ContentRenderer.escape(text)}</a>`;
    }
    return ContentRenderer.escape(value);
  }

  protected static postView(post: IRenderedPost, urls: ActorUrls): IPostView {
    return {
      url: post.id,
      published: post.post.published,
      updated: post.post.updated,
      html: post.html,
      summary: post.post.summary,
      inReplyTo: post.post.inReplyTo,
      pinned: post.post.pinned,
      language: <string | undefined> Object.keys(<JsonObject> post.note.contentMap ?? {})[0],
      attachments: post.post.attachments.map(media => ({
        url: urls.media(media),
        mediaType: media.mediaType,
        alt: media.alt,
      })),
    };
  }
}
