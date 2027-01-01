import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { IResolvedActor } from './ContentRenderer';

const HANDLE_REGEX = /^@?([^@\s]+)@([^@\s/]+)$/u;
const ACTIVITYPUB_TYPES = new Set([
  'application/activity+json',
  'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
]);

export interface IHandleResolverOptions {
  /**
   * The JSON file in which resolved handles are kept, so builds do not depend on other servers.
   */
  cacheFile: string;
  fetch?: typeof fetch;
  /**
   * If handles that are not in the cache may not be looked up.
   */
  offline?: boolean;
  userAgent: string;
}

/**
 * Resolves handles such as @alice@example.org to actors with WebFinger, and remembers them.
 */
export class HandleResolver {
  private readonly cache: Record<string, IResolvedActor>;
  private readonly local: Record<string, IResolvedActor> = {};
  private changed = false;

  public constructor(private readonly options: IHandleResolverOptions) {
    this.cache = existsSync(options.cacheFile) ?
      <Record<string, IResolvedActor>> JSON.parse(readFileSync(options.cacheFile, 'utf8')) :
        {};
  }

  /**
   * Bring a handle in the form @user@domain, with a lowercase domain.
   * @param handle A handle, with or without leading @.
   */
  public static normalize(handle: string): string | undefined {
    const match = HANDLE_REGEX.exec(handle.trim());
    return match ? `@${match[1]}@${match[2].toLowerCase()}` : undefined;
  }

  public static isHandle(value: string): boolean {
    return HandleResolver.normalize(value) !== undefined && !/^https?:/u.test(value);
  }

  public get(handle: string): IResolvedActor | undefined {
    const normalized = HandleResolver.normalize(handle);
    return normalized ? this.local[normalized] ?? this.cache[normalized] : undefined;
  }

  /**
   * Make an actor of this site known, without looking it up or remembering it.
   * @param handle A handle.
   * @param actor The actor.
   */
  public addLocal(handle: string, actor: IResolvedActor): void {
    this.local[HandleResolver.normalize(handle)!] = actor;
  }

  /**
   * Resolve the given handles that are not known yet.
   * @param handles Handles.
   * @return The errors of the handles that could not be resolved, by handle.
   */
  public async resolveAll(handles: string[]): Promise<Record<string, string>> {
    const errors: Record<string, string> = {};
    for (const handle of new Set(handles.map(entry => HandleResolver.normalize(entry) ?? entry))) {
      if (this.get(handle)) {
        continue;
      }
      try {
        if (this.options.offline) {
          throw new Error('not resolved yet, and running offline');
        }
        this.cache[handle] = await this.resolve(handle);
        this.changed = true;
      } catch (error: unknown) {
        errors[handle] = (<Error> error).message;
      }
    }
    return errors;
  }

  /**
   * Look up a handle with WebFinger.
   * @param handle A normalized handle.
   */
  public async resolve(handle: string): Promise<IResolvedActor> {
    const match = HANDLE_REGEX.exec(handle);
    if (!match) {
      throw new Error('is not a handle such as @alice@example.org');
    }
    const [ , username, domain ] = match;
    const url = `https://${domain}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${username}@${domain}`)}`;
    const response = await (this.options.fetch ?? fetch)(url, {
      headers: { accept: 'application/jrd+json, application/json', 'user-agent': this.options.userAgent },
    });
    if (!response.ok) {
      throw new Error(`WebFinger lookup at ${url} failed with HTTP ${response.status}`);
    }
    const jrd = <{ links?: { rel?: string; type?: string; href?: string }[] }> await response.json();
    const links = jrd.links ?? [];
    const self = links.find(link => link.rel === 'self' && link.href && ACTIVITYPUB_TYPES.has(link.type!));
    if (!self) {
      throw new Error(`WebFinger response of ${url} has no ActivityPub actor link`);
    }
    const profile = links.find(link => link.rel === 'http://webfinger.net/rel/profile-page' && link.href);
    return { id: self.href!, url: profile?.href ?? self.href! };
  }

  /**
   * Write newly resolved handles to the cache file.
   */
  public save(): void {
    if (this.changed) {
      const sorted = Object.fromEntries(Object.entries(this.cache).sort(([ a ], [ b ]) => a.localeCompare(b)));
      writeFileSync(this.options.cacheFile, `${JSON.stringify(sorted, null, 2)}\n`);
      this.changed = false;
    }
  }
}
