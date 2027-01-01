import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as Path from 'node:path';
import { ActorUrls } from '../lib/ActorUrls';
import { HandleResolver } from '../lib/HandleResolver';
import type { ISite } from '../lib/Site';
import { SiteLoader } from '../lib/Site';
import type { IGeneratedSite } from '../lib/SiteGenerator';
import { SiteGenerator } from '../lib/SiteGenerator';

export const EXAMPLE = Path.join(__dirname, '..', 'example');

export function tempDirectory(): string {
  return mkdtempSync(Path.join(os.tmpdir(), 'activitypub-static-test-'));
}

/**
 * Write files into a new temporary directory.
 * @param files File contents by relative path.
 */
export function writeSite(files: Record<string, string | Buffer>): string {
  const directory = tempDirectory();
  for (const [ path, content ] of Object.entries(files)) {
    mkdirSync(Path.dirname(Path.join(directory, path)), { recursive: true });
    writeFileSync(Path.join(directory, path), content);
  }
  return directory;
}

export const MINIMAL_SITE: Record<string, string> = {
  'config.yml': 'domain: example.org\nbaseUrl: https://www.example.org/ap/\n',
  'actors/alice/profile.yml': 'name: Alice\n',
};

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers }});
}

export type Override = (init: RequestInit & { headers: Record<string, string> }) => Response | undefined;

/**
 * A fetch function that serves a generated site like the generated nginx configuration does.
 * @param site The site.
 * @param generated Its generated files.
 * @param overrides Responses to serve instead, by URL, if they return one.
 */
export function siteFetch(site: ISite, generated: IGeneratedSite, overrides: Record<string, Override> = {}):
typeof fetch {
  const baseHost = new URL(site.baseUrl).host;
  return <typeof fetch> (async(input: string, init: RequestInit & { headers: Record<string, string> }) => {
    const override = overrides[input]?.(init);
    if (override) {
      return override;
    }
    const url = new URL(input);
    const cors = { 'access-control-allow-origin': '*' };
    if (url.pathname === '/.well-known/webfinger') {
      const match = /^acct:([^@]+)@(.+)$/u.exec(url.searchParams.get('resource') ?? '');
      const jrd = match && [ site.domain, baseHost ].includes(match[2]) ? generated.webfinger.get(match[1]) : undefined;
      return jrd ?
        jsonResponse(jrd, 200, { ...cors, 'content-type': 'application/jrd+json' }) :
        new Response('Not found', { status: 404 });
    }
    if (init.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET' },
      });
    }
    if (generated.media.has(input)) {
      return new Response(init.method === 'HEAD' ? null : 'image', { headers: { ...cors, 'content-type': 'image/png' }});
    }
    const wantsJson = /json/u.test(init.headers.accept ?? '');
    const page = generated.pages.get(input);
    if (!wantsJson && page) {
      return new Response(page, { headers: { ...cors, vary: 'Accept', 'content-type': 'text/html; charset=utf-8' }});
    }
    const document = generated.documents.get(input);
    if (document) {
      return jsonResponse(document, 200, { ...cors, vary: 'Accept', 'content-type': 'application/activity+json' });
    }
    return new Response('Not found', { status: 404 });
  });
}

/**
 * Generate a site offline, with the handles in its handles.json.
 * @param directory The site directory.
 */
export function generate(directory: string): { site: ISite; generated: IGeneratedSite; resolver: HandleResolver } {
  const site = SiteLoader.load(directory);
  const resolver = new HandleResolver({ cacheFile: Path.join(directory, 'handles.json'), offline: true, userAgent: 'test' });
  for (const actor of site.actors) {
    const urls = new ActorUrls(site, actor);
    resolver.addLocal(SiteGenerator.handle(site, actor), { id: urls.actor, url: urls.actor });
  }
  return { site, generated: new SiteGenerator(site, resolver).generate(), resolver };
}
