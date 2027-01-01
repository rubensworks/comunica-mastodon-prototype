import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as Path from 'node:path';
import { ActorUrls } from './ActorUrls';
import { HandleResolver } from './HandleResolver';
import type { ISite } from './Site';
import { SiteLoader } from './Site';
import type { IGeneratedSite } from './SiteGenerator';
import { SiteGenerator } from './SiteGenerator';

export const USER_AGENT = 'activitypub-static/0.0';
const MARKER_FILE = '.activitypub-static';

export interface IBuildOptions {
  siteDirectory: string;
  outputDirectory: string;
  offline?: boolean;
  fetch?: typeof fetch;
  warn: (message: string) => void;
}

export interface IBuildResult {
  site: ISite;
  generated: IGeneratedSite;
  files: number;
}

/**
 * Builds a site directory into the files to serve.
 */
export class SiteBuilder {
  public static async build(options: IBuildOptions): Promise<IBuildResult> {
    const site = SiteLoader.load(options.siteDirectory);
    const resolver = new HandleResolver({
      cacheFile: Path.join(options.siteDirectory, 'handles.json'),
      fetch: options.fetch,
      offline: options.offline,
      userAgent: USER_AGENT,
    });
    for (const actor of site.actors) {
      const urls = new ActorUrls(site, actor);
      resolver.addLocal(SiteGenerator.handle(site, actor), { id: urls.actor, url: urls.actor });
    }

    const handles = SiteGenerator.collectHandles(site);
    const errors = await resolver.resolveAll([ ...handles.following, ...handles.mentions ]);
    resolver.save();
    const failedFollowing = handles.following
      .map(handle => HandleResolver.normalize(handle)!)
      .filter(handle => errors[handle]);
    if (failedFollowing.length > 0) {
      throw new Error(`Could not resolve ${failedFollowing.map(handle => `${handle} (${errors[handle]})`).join(', ')}`);
    }
    for (const [ handle, error ] of Object.entries(errors)) {
      options.warn(`The mention ${handle} stays plain text: ${error}`);
    }

    const generated = new SiteGenerator(site, resolver).generate();
    const files = SiteBuilder.write(generated, options.outputDirectory);
    return { site, generated, files };
  }

  /**
   * The file that serves the given URL, without extension, relative to the output directory.
   * @param url A URL.
   */
  public static pathOf(url: string): string {
    return decodeURIComponent(new URL(url).pathname).replace(/^\/+/u, '');
  }

  /**
   * Write the generated files to a directory, replacing an earlier build.
   * @param generated The generated files.
   * @param directory The output directory.
   * @return The number of files written.
   */
  public static write(generated: IGeneratedSite, directory: string): number {
    if (existsSync(directory) && readdirSync(directory).length > 0) {
      if (!existsSync(Path.join(directory, MARKER_FILE))) {
        throw new Error(`Refusing to replace ${directory}: it is not empty and was not built by activitypub-static`);
      }
      rmSync(directory, { recursive: true });
    }
    const files: [string, string | { copy: string }][] = [
      [ MARKER_FILE, 'This directory is replaced by every build of activitypub-static.\n' ],
    ];
    for (const [ url, document ] of generated.documents) {
      files.push([ `${SiteBuilder.pathOf(url)}.json`, `${JSON.stringify(document, null, 2)}\n` ]);
    }
    for (const [ url, page ] of generated.pages) {
      files.push([ `${SiteBuilder.pathOf(url)}.html`, page ]);
    }
    for (const [ username, jrd ] of generated.webfinger) {
      files.push([ `.well-known/webfinger/${username}.json`, `${JSON.stringify(jrd, null, 2)}\n` ]);
    }
    for (const [ url, source ] of generated.media) {
      files.push([ SiteBuilder.pathOf(url), { copy: source }]);
    }
    for (const [ path, content ] of files) {
      const file = Path.join(directory, path);
      mkdirSync(Path.dirname(file), { recursive: true });
      if (typeof content === 'string') {
        writeFileSync(file, content);
      } else {
        copyFileSync(content.copy, file);
      }
    }
    return files.length;
  }
}
