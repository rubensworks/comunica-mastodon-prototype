import type { IActor, IMedia, ISite } from './Site';

/**
 * The URLs of the documents of one actor, all under the base URL of the site.
 */
export class ActorUrls {
  public readonly actor: string;

  public constructor(site: ISite, actor: IActor) {
    this.actor = new URL(actor.username, site.baseUrl).href;
  }

  public get inbox(): string {
    return `${this.actor}/inbox`;
  }

  public get outbox(): string {
    return `${this.actor}/outbox`;
  }

  /**
   * A page of the outbox, where page 1 holds the newest posts.
   * @param page The page number, starting at 1.
   */
  public outboxPage(page: number): string {
    return `${this.outbox}/page/${page}`;
  }

  public get following(): string {
    return `${this.actor}/following`;
  }

  public get followers(): string {
    return `${this.actor}/followers`;
  }

  public get featured(): string {
    return `${this.actor}/featured`;
  }

  public post(slug: string): string {
    return `${this.actor}/posts/${slug}`;
  }

  public activity(slug: string): string {
    return `${this.post(slug)}/activity`;
  }

  public static normalizeTag(tag: string): string {
    return tag.normalize('NFKC').toLowerCase();
  }

  public tag(tag: string): string {
    return `${this.actor}/tags/${encodeURIComponent(ActorUrls.normalizeTag(tag))}`;
  }

  public media(media: IMedia): string {
    return media.url ?? `${this.actor}/media/${media.file!.split('/').map(encodeURIComponent).join('/')}`;
  }
}
