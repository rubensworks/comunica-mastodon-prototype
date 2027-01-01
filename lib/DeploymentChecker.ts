/* eslint-disable ts/no-unsafe-argument, ts/no-unsafe-assignment, ts/no-unsafe-return */
// Documents from other servers are untyped JSON, which these checks validate.
import { USERNAME_REGEX } from './Site';

export const MASTODON_ACCEPT =
  'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams", text/html;q=0.1';
export const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
// The default Accept header of Comunica, which is longer than browsers allow without asking first with CORS.
export const COMUNICA_ACCEPT = 'application/n-quads,application/trig;q=0.95,application/ld+json;q=0.9,' +
  'application/n-triples;q=0.8,text/turtle;q=0.6,application/rdf+xml;q=0.5,text/n3;q=0.35,application/xml;q=0.3,' +
  'image/svg+xml;q=0.3,text/xml;q=0.3,text/html;q=0.2,application/xhtml+xml;q=0.18,application/json;q=0.135,' +
  'text/shaclc;q=0.1,text/shaclc-ext;q=0.05';
const SUPPORTED_ACTOR_TYPES = new Set([ 'Application', 'Group', 'Organization', 'Person', 'Service' ]);
const AS_CONTEXT = 'https://www.w3.org/ns/activitystreams';
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
const TEST_ORIGIN = 'https://client.example';

export interface ICheck {
  ok: boolean;
  /**
   * If a failure only affects some clients.
   */
  warning?: boolean;
  name: string;
  detail: string;
}

export interface IDeploymentCheckerOptions {
  fetch?: typeof fetch;
  userAgent: string;
  report?: (check: ICheck) => void;
}

type Json = Record<string, any>;

class CheckFailed extends Error {}

/**
 * Checks a deployed profile the way Mastodon and browser clients read it.
 */
export class DeploymentChecker {
  public readonly checks: ICheck[] = [];

  public constructor(private readonly options: IDeploymentCheckerOptions) {}

  protected record(check: ICheck): ICheck {
    this.checks.push(check);
    this.options.report?.(check);
    return check;
  }

  protected pass(name: string, detail: string): void {
    this.record({ ok: true, name, detail });
  }

  protected fail(name: string, detail: string): never {
    this.record({ ok: false, name, detail });
    throw new CheckFailed(detail);
  }

  protected warn(name: string, detail: string): void {
    this.record({ ok: false, warning: true, name, detail });
  }

  /**
   * Fetch a URL, following up to the given number of redirects.
   * @param url The URL.
   * @param init The request.
   * @param redirects How many redirects to follow.
   */
  protected async request(url: string, init: RequestInit & { headers?: Record<string, string> }, redirects = 0):
  Promise<Response & { finalUrl: string; withoutCors?: string }> {
    let current = url;
    let withoutCors: string | undefined;
    for (let hop = 0; ; hop++) {
      let response: Response;
      try {
        response = await (this.options.fetch ?? fetch)(current, {
          ...init,
          redirect: 'manual',
          headers: { 'user-agent': this.options.userAgent, ...init.headers },
        });
      } catch (error: unknown) {
        throw new CheckFailed(`${current} could not be fetched: ${(<Error> error).message}`);
      }
      if (!withoutCors && response.headers.get('access-control-allow-origin') !== '*') {
        withoutCors = current;
      }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location && hop < redirects) {
        current = new URL(location, current).href;
        continue;
      }
      return Object.assign(response, { finalUrl: current, withoutCors });
    }
  }

  /**
   * Check if a response has a content type that Mastodon accepts for ActivityPub documents.
   * @param contentType A Content-Type header value.
   */
  public static isActivityPubContentType(contentType: string | null): boolean {
    const [ mediaType, ...parameters ] = (contentType ?? '').split(';').map(part => part.trim());
    if (mediaType === 'application/activity+json') {
      return true;
    }
    return mediaType === 'application/ld+json' && parameters.some(parameter =>
      parameter.startsWith('profile="') && parameter.slice(9, -1).split(/\s+/u).includes(AS_CONTEXT));
  }

  /**
   * Fetch an ActivityPub document like Mastodon does: without redirects, and with the id it is fetched by.
   * @param name The name of the check.
   * @param url The URL.
   */
  protected async fetchDocument(name: string, url: string): Promise<Json> {
    const response = await this.request(url, { headers: { accept: MASTODON_ACCEPT }});
    if (response.status >= 300 && response.status < 400) {
      this.fail(name, `${url} redirects to ${response.headers.get('location')}, but must serve the document itself`);
    }
    if (response.status !== 200) {
      this.fail(name, `${url} returned HTTP ${response.status}`);
    }
    if (!DeploymentChecker.isActivityPubContentType(response.headers.get('content-type'))) {
      this.fail(name, `${url} has content type ${response.headers.get('content-type')}, but Mastodon only accepts application/activity+json`);
    }
    let document: Json;
    try {
      document = <Json> await response.json();
    } catch {
      this.fail(name, `${url} is not valid JSON`);
    }
    if (document.id !== url) {
      this.fail(name, `${url} has id ${document.id}, but it must equal its URL`);
    }
    const contexts: unknown[] = Array.isArray(document['@context']) ? document['@context'] : [ document['@context'] ];
    if (!contexts.includes(AS_CONTEXT)) {
      this.fail(name, `${url} does not use the ActivityStreams context`);
    }
    return document;
  }

  protected async webfinger(name: string, username: string, domain: string): Promise<Json> {
    const url = `https://${domain}/.well-known/webfinger?resource=acct:${username}@${domain}`;
    const response = await this.request(url, { headers: { accept: 'application/jrd+json, application/json' }}, 3);
    if (response.status !== 200) {
      this.fail(name, `${url} returned HTTP ${response.status}`);
    }
    let jrd: Json;
    try {
      jrd = <Json> await response.json();
    } catch {
      this.fail(name, `${url} is not valid JSON`);
    }
    if (typeof jrd.subject !== 'string') {
      this.fail(name, `${url} has no subject`);
    }
    return Object.assign(jrd, {
      finalUrl: response.finalUrl,
      withoutCors: response.withoutCors,
    });
  }

  protected static selfLink(jrd: Json): string | undefined {
    return (<Json[]> jrd.links ?? []).find(link => link.rel === 'self' &&
      (link.type === 'application/activity+json' ||
        link.type === 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"'))?.href;
  }

  /**
   * Check the profile of a handle, and return if all required checks passed.
   * @param handle A handle such as @alice@example.org.
   */
  public async check(handle: string): Promise<boolean> {
    try {
      await this.checkHandle(handle);
    } catch (error: unknown) {
      if (!(error instanceof CheckFailed)) {
        throw error;
      }
      if (!this.checks.some(check => !check.ok && !check.warning)) {
        this.record({ ok: false, name: 'Request', detail: error.message });
      }
    }
    return this.checks.every(check => check.ok || check.warning);
  }

  protected async checkHandle(handle: string): Promise<void> {
    const match = /^@?([^@\s]+)@([^@\s/]+)$/u.exec(handle);
    if (!match) {
      this.fail('Handle', `${handle} is not a handle such as @alice@example.org`);
    }
    const [ , username, domain ] = match;

    const jrd = await this.webfinger('WebFinger', username, domain);
    const actorUrl = DeploymentChecker.selfLink(jrd);
    if (!actorUrl) {
      this.fail('WebFinger', `${jrd.finalUrl} has no self link of type application/activity+json`);
    }
    if (jrd.subject.toLowerCase() !== `acct:${username}@${domain}`.toLowerCase()) {
      this.fail('WebFinger', `${jrd.finalUrl} has subject ${jrd.subject}, expected acct:${username}@${domain}`);
    }
    this.pass('WebFinger', `${handle} is ${actorUrl}`);
    if (jrd.withoutCors === jrd.finalUrl) {
      this.warn('WebFinger for browsers', `${jrd.finalUrl} has no Access-Control-Allow-Origin: *`);
    } else if (jrd.withoutCors) {
      this.warn('WebFinger for browsers', `${jrd.withoutCors} redirects without Access-Control-Allow-Origin: *, which browsers do not follow`);
    }

    const actor = await this.fetchDocument('Actor', actorUrl);
    if (!SUPPORTED_ACTOR_TYPES.has(actor.type)) {
      this.fail('Actor', `${actorUrl} has type ${actor.type}, expected one of ${[ ...SUPPORTED_ACTOR_TYPES ].join(', ')}`);
    }
    if (typeof actor.inbox !== 'string') {
      this.fail('Actor', `${actorUrl} has no inbox, which Mastodon requires`);
    }
    if (typeof actor.preferredUsername !== 'string' || !USERNAME_REGEX.test(actor.preferredUsername.toLowerCase())) {
      this.fail('Actor', `${actorUrl} has no valid preferredUsername`);
    }
    this.pass('Actor', `${actor.type} ${actor.name ?? actor.preferredUsername}`);

    const actorHost = new URL(actorUrl).host;
    if (actorHost === domain) {
      if (actor.preferredUsername !== username) {
        this.fail('Handle', `${actorUrl} has preferredUsername ${actor.preferredUsername}, expected ${username}`);
      }
    } else {
      // Mastodon before FEP-2c59 support looks up preferredUsername at the host of the actor first.
      const legacy = await this.webfinger('Handle for older Mastodon versions', actor.preferredUsername, actorHost);
      if (legacy.subject.toLowerCase() !== `acct:${username}@${domain}`.toLowerCase() ||
        DeploymentChecker.selfLink(legacy) !== actorUrl) {
        this.fail('Handle for older Mastodon versions', `${legacy.finalUrl} must have subject acct:${username}@${domain} and link to ${actorUrl}`);
      }
      this.pass('Handle for older Mastodon versions', `acct:${actor.preferredUsername}@${actorHost} points to ${handle}`);
    }
    if (actor.webfinger !== undefined && actor.webfinger.replace(/^acct:/u, '') !== `${username}@${domain}`) {
      this.fail('Handle', `${actorUrl} has webfinger ${actor.webfinger}, expected ${username}@${domain}`);
    }

    await this.checkBrowsers(actorUrl);
    await this.checkCollections(actor);
    await this.checkImage('Avatar', actor.icon);
  }

  protected async checkBrowsers(actorUrl: string): Promise<void> {
    const preflight = await this.request(actorUrl, {
      method: 'OPTIONS',
      headers: {
        origin: TEST_ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'accept',
      },
    });
    const allowedHeaders = (preflight.headers.get('access-control-allow-headers') ?? '')
      .toLowerCase()
      .split(/\s*,\s*/u);
    const allowOrigin = preflight.headers.get('access-control-allow-origin');
    if (!preflight.ok || (allowOrigin !== '*' && allowOrigin !== TEST_ORIGIN) ||
      (!allowedHeaders.includes('*') && !allowedHeaders.includes('accept'))) {
      this.warn('Browser clients', `${actorUrl} does not allow cross-origin requests with an Accept header (OPTIONS returned HTTP ${preflight.status})`);
      return;
    }
    const response = await this.request(actorUrl, { headers: { accept: COMUNICA_ACCEPT, origin: TEST_ORIGIN }});
    if (!response.ok || !response.headers.get('access-control-allow-origin') ||
      !/json/u.test(response.headers.get('content-type') ?? '')) {
      this.warn('Browser clients', `${actorUrl} did not return JSON with CORS headers to a Comunica request`);
      return;
    }
    this.pass('Browser clients', 'cross-origin requests are allowed');

    const page = await this.request(actorUrl, { headers: { accept: BROWSER_ACCEPT }});
    if (page.ok && page.headers.get('content-type')?.startsWith('text/html')) {
      if (/\baccept\b/iu.test(page.headers.get('vary') ?? '')) {
        this.pass('Profile page', 'browsers get HTML at the same URL');
      } else {
        this.warn('Profile page', `${actorUrl} serves HTML and JSON, but has no Vary: Accept, so caches may mix them up`);
      }
    }
  }

  protected async checkCollections(actor: Json): Promise<void> {
    for (const key of [ 'following', 'followers', 'featured' ]) {
      if (typeof actor[key] === 'string') {
        const collection = await this.fetchDocument(`Collection ${key}`, actor[key]);
        this.pass(`Collection ${key}`, `${collection.totalItems ?? 'unknown number of'} items`);
      }
    }
    const outbox = await this.fetchDocument('Outbox', actor.outbox);
    this.pass('Outbox', `${outbox.totalItems ?? 'unknown number of'} posts`);
    if (typeof outbox.first !== 'string') {
      return;
    }
    const page = await this.fetchDocument('Outbox page', outbox.first);
    const items: Json[] = page.orderedItems ?? page.items ?? [];
    this.pass('Outbox page', `${items.length} items`);
    const note = items.map(item => item.object).find(object => typeof object?.id === 'string');
    if (note) {
      const fetched = await this.fetchDocument('Post', note.id);
      if (fetched.attributedTo !== actor.id) {
        this.fail('Post', `${note.id} is attributed to ${fetched.attributedTo}, expected ${actor.id}`);
      }
      if (new URL(note.id).host !== new URL(actor.id).host) {
        this.fail('Post', `${note.id} is on another host than its actor, which Mastodon rejects`);
      }
      const audience = [ fetched.to, fetched.cc ].flat();
      this.pass('Post', audience.includes(PUBLIC) ? `${note.id} is public` : `${note.id} is not public`);
    }
  }

  protected async checkImage(name: string, image?: Json): Promise<void> {
    const url = typeof image?.url === 'string' ? image.url : undefined;
    if (!url) {
      return;
    }
    const response = await this.request(url, { method: 'HEAD' }, 3);
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
      this.warn(name, `${url} returned HTTP ${response.status} with content type ${response.headers.get('content-type')}`);
      return;
    }
    this.pass(name, url);
  }
}
