import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as Path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { Fields } from './Fields';
import { MediaTypes } from './MediaTypes';

/**
 * The usernames Mastodon accepts, restricted to lowercase so that they map to files unambiguously.
 */
export const USERNAME_REGEX = /^[a-z0-9_]+(?:[.-]+[a-z0-9_]+)*$/u;
const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]*$/u;
const HOST_REGEX = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?$/u;

export interface ISite {
  directory: string;
  /**
   * The domain of handles, such as example.org in @alice@example.org.
   */
  domain: string;
  /**
   * The URL under which all files are served, ending with a slash.
   */
  baseUrl: string;
  language?: string;
  html: boolean;
  pageSize: number;
  actors: IActor[];
}

export interface IActor {
  username: string;
  directory: string;
  name: string;
  summary: string;
  icon?: IMedia;
  image?: IMedia;
  joined?: Date;
  fields: IProfileField[];
  following: string[];
  alsoKnownAs: string[];
  discoverable: boolean;
  indexable: boolean;
  manuallyApprovesFollowers: boolean;
  language?: string;
  posts: IPost[];
}

export interface IProfileField {
  name: string;
  value: string;
}

export interface IPost {
  slug: string;
  file: string;
  published: Date;
  updated?: Date;
  content: string;
  summary?: string;
  sensitive: boolean;
  visibility: 'public' | 'unlisted';
  inReplyTo?: string;
  pinned: boolean;
  language?: string;
  attachments: IMedia[];
}

/**
 * A media file, either in the media directory of an actor, or at an external URL.
 */
export interface IMedia {
  file?: string;
  url?: string;
  mediaType: string;
  alt?: string;
}

/**
 * Loads a site directory:
 * config.yml, and for each actor actors/<username>/profile.yml, posts/*.md and media/.
 */
export class SiteLoader {
  public static load(directory: string): ISite {
    const configFile = Path.join(directory, 'config.yml');
    if (!existsSync(configFile)) {
      throw new Error(`No config.yml found in ${directory}`);
    }
    const config = Fields.of(parseYaml(readFileSync(configFile, 'utf8')), configFile);
    const domain = config.string('domain').toLowerCase();
    if (!HOST_REGEX.test(domain)) {
      throw config.error('domain', 'must be a host name, such as example.org');
    }
    const baseUrl = SiteLoader.parseBaseUrl(config, config.string('baseUrl'));
    const site: ISite = {
      directory,
      domain,
      baseUrl,
      language: config.optionalString('language'),
      html: config.boolean('html', true),
      pageSize: config.positiveInteger('pageSize', 20),
      actors: [],
    };
    config.done();

    const actorsDirectory = Path.join(directory, 'actors');
    const usernames = existsSync(actorsDirectory) ?
      readdirSync(actorsDirectory).filter(name => statSync(Path.join(actorsDirectory, name)).isDirectory()).sort() :
        [];
    if (usernames.length === 0) {
      throw new Error(`No actors found: add a directory such as ${Path.join(actorsDirectory, 'alice')}`);
    }
    site.actors = usernames.map(username => SiteLoader.loadActor(Path.join(actorsDirectory, username), username));
    return site;
  }

  protected static parseBaseUrl(config: Fields, value: string): string {
    let url: URL;
    try {
      url = new URL(value.endsWith('/') ? value : `${value}/`);
    } catch {
      throw config.error('baseUrl', 'must be a URL, such as https://www.example.org/ap/');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw config.error('baseUrl', 'must be an https URL');
    }
    if (url.search || url.hash) {
      throw config.error('baseUrl', 'must not have a query or fragment');
    }
    return url.href;
  }

  protected static loadActor(directory: string, username: string): IActor {
    if (!USERNAME_REGEX.test(username)) {
      throw new Error(`${directory}: the directory name is the username, and must consist of a-z, 0-9, _, . and -`);
    }
    const profileFile = Path.join(directory, 'profile.yml');
    if (!existsSync(profileFile)) {
      throw new Error(`No profile.yml found in ${directory}`);
    }
    const profile = Fields.of(parseYaml(readFileSync(profileFile, 'utf8')), profileFile);
    const actor: IActor = {
      username,
      directory,
      name: profile.optionalString('name') ?? username,
      summary: profile.optionalString('summary') ?? '',
      icon: SiteLoader.parseImage(profile, 'icon', directory),
      image: SiteLoader.parseImage(profile, 'image', directory),
      joined: profile.optionalDate('joined'),
      fields: profile.mappingList('fields').map((field) => {
        const result = { name: field.string('name'), value: field.string('value') };
        field.done();
        return result;
      }),
      following: profile.stringList('following'),
      alsoKnownAs: profile.stringList('alsoKnownAs'),
      discoverable: profile.boolean('discoverable', true),
      indexable: profile.boolean('indexable', true),
      manuallyApprovesFollowers: profile.boolean('manuallyApprovesFollowers', true),
      language: profile.optionalString('language'),
      posts: [],
    };
    profile.done();

    const postsDirectory = Path.join(directory, 'posts');
    if (existsSync(postsDirectory)) {
      actor.posts = readdirSync(postsDirectory)
        .filter(name => name.endsWith('.md'))
        .sort()
        .map(name => SiteLoader.loadPost(Path.join(postsDirectory, name), directory));
    }
    return actor;
  }

  protected static parseImage(fields: Fields, field: string, actorDirectory: string): IMedia | undefined {
    const value = fields.optionalString(field);
    if (value === undefined) {
      return undefined;
    }
    const media = SiteLoader.parseMedia(fields, field, value, actorDirectory);
    if (!media.mediaType.startsWith('image/')) {
      throw fields.error(field, 'must be an image');
    }
    return media;
  }

  /**
   * Parse a reference to a media file, relative to the media directory of the actor, or an absolute URL.
   * @param fields The fields the reference is in, for errors.
   * @param field The field name, for errors.
   * @param value The reference.
   * @param actorDirectory The directory of the actor.
   */
  protected static parseMedia(fields: Fields, field: string, value: string, actorDirectory: string): IMedia {
    const mediaType = MediaTypes.fromPath(value);
    if (!mediaType) {
      throw fields.error(field, `has an unsupported file extension, use one of ${MediaTypes.extensions().join(', ')}`);
    }
    if (/^https?:\/\//u.test(value)) {
      return { url: value, mediaType };
    }
    const normalized = Path.posix.normalize(value);
    if (Path.isAbsolute(value) || normalized.startsWith('..')) {
      throw fields.error(field, 'must be a file in the media directory of the actor, or an http(s) URL');
    }
    if (!existsSync(Path.join(actorDirectory, 'media', normalized))) {
      throw fields.error(field, `refers to a missing file ${Path.join(actorDirectory, 'media', normalized)}`);
    }
    return { file: normalized, mediaType };
  }

  protected static loadPost(file: string, actorDirectory: string): IPost {
    const slug = Path.basename(file, '.md');
    if (!SLUG_REGEX.test(slug)) {
      throw new Error(`${file}: the file name becomes part of the URL, and must consist of a-z, 0-9, _ and -`);
    }
    const { frontMatter, body } = SiteLoader.splitFrontMatter(readFileSync(file, 'utf8'), file);
    const fields = Fields.of(frontMatter, file);
    const visibility = fields.optionalString('visibility') ?? 'public';
    if (visibility !== 'public' && visibility !== 'unlisted') {
      throw fields.error('visibility', 'must be public or unlisted');
    }
    const post: IPost = {
      slug,
      file,
      published: fields.date('published'),
      updated: fields.optionalDate('updated'),
      content: body.trim(),
      summary: fields.optionalString('summary'),
      sensitive: fields.boolean('sensitive', false),
      visibility,
      inReplyTo: fields.optionalString('inReplyTo'),
      pinned: fields.boolean('pinned', false),
      language: fields.optionalString('language'),
      attachments: fields.mappingList('attachments').map((attachment) => {
        const media = SiteLoader.parseMedia(attachment, 'file', attachment.string('file'), actorDirectory);
        media.alt = attachment.optionalString('alt');
        attachment.done();
        return media;
      }),
    };
    fields.done();
    if (post.inReplyTo !== undefined && !/^https?:\/\/\S+$/u.test(post.inReplyTo)) {
      throw fields.error('inReplyTo', 'must be the URL of the post you reply to');
    }
    if (!post.content && post.attachments.length === 0) {
      throw new Error(`${file}: has no text and no attachments`);
    }
    return post;
  }

  /**
   * Split a Markdown file into its YAML front matter and its body.
   * @param text The file contents.
   * @param file The file name, for errors.
   */
  public static splitFrontMatter(text: string, file: string): { frontMatter: unknown; body: string } {
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
    if (!match) {
      throw new Error(`${file}: must start with front matter between --- lines, with at least a published date`);
    }
    return { frontMatter: parseYaml(match[1]), body: text.slice(match[0].length) };
  }
}
