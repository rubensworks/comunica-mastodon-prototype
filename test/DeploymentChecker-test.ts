import type { ICheck } from '../lib/DeploymentChecker';
import { DeploymentChecker } from '../lib/DeploymentChecker';
import type { JsonObject } from '../lib/SiteGenerator';
import type { Override } from './util';
import { EXAMPLE, generate, jsonResponse, MINIMAL_SITE, siteFetch, writeSite } from './util';

const ACTOR = 'https://www.example.org/ap/alice';
const WEBFINGER = 'https://example.org/.well-known/webfinger?resource=acct:alice@example.org';
const LEGACY_WEBFINGER = 'https://www.example.org/.well-known/webfinger?resource=acct:alice@www.example.org';
const example = generate(EXAMPLE);

function activityPub(body: unknown): Response {
  return jsonResponse(body, 200, { 'content-type': 'application/activity+json', 'access-control-allow-origin': '*' });
}

function document(url: string, changes: JsonObject = {}): Response {
  return activityPub({ ...example.generated.documents.get(url), ...changes });
}

// Only answers GET requests for ActivityPub documents, and leaves the rest to the site.
function get(response: () => Response): Override {
  return init => init.method === undefined && /activity/u.test(init.headers.accept) ? response() : undefined;
}

async function run(
  overrides: Record<string, Override> = {},
  handle = '@alice@example.org',
  site = example,
): Promise<{ ok: boolean; checks: ICheck[]; failed: ICheck[] }> {
  const checks: ICheck[] = [];
  const checker = new DeploymentChecker({
    fetch: siteFetch(site.site, site.generated, overrides),
    userAgent: 'test',
    report: check => checks.push(check),
  });
  const ok = await checker.check(handle);
  expect(checker.checks).toEqual(checks);
  return { ok, checks, failed: checks.filter(check => !check.ok) };
}

describe('DeploymentChecker', () => {
  it('should accept the content types Mastodon accepts', () => {
    expect(DeploymentChecker.isActivityPubContentType('application/activity+json; charset=utf-8')).toBe(true);
    expect(DeploymentChecker.isActivityPubContentType('application/ld+json; profile="https://www.w3.org/ns/activitystreams"')).toBe(true);
    expect(DeploymentChecker.isActivityPubContentType('application/ld+json; profile="https://a.example https://www.w3.org/ns/activitystreams"')).toBe(true);
    expect(DeploymentChecker.isActivityPubContentType('application/ld+json')).toBe(false);
    expect(DeploymentChecker.isActivityPubContentType('application/json')).toBe(false);
    expect(DeploymentChecker.isActivityPubContentType(null)).toBe(false);
  });

  it('should pass a correct deployment', async() => {
    const { ok, checks } = await run();
    expect(ok).toBe(true);
    expect(checks.map(check => `${check.ok} ${check.name}`)).toEqual([
      'true WebFinger',
      'true Actor',
      'true Handle for older Mastodon versions',
      'true Browser clients',
      'true Profile page',
      'true Collection following',
      'true Collection followers',
      'true Collection featured',
      'true Outbox',
      'true Outbox page',
      'true Post',
      'true Avatar',
    ]);
    expect(checks[0].detail).toBe(`@alice@example.org is ${ACTOR}`);
    expect(checks[1].detail).toBe('Person Alice');
    expect(checks[5].detail).toBe('2 items');
    expect(checks[10].detail).toBe('https://www.example.org/ap/alice/posts/2027-01-03-reply is public');
  });

  it('should pass a deployment on the domain of its handles, without HTML or avatar', async() => {
    const site = generate(writeSite({
      ...MINIMAL_SITE,
      'config.yml': 'domain: social.example\nbaseUrl: https://social.example/\nhtml: false\n',
      'actors/alice/posts/p.md': '---\npublished: 2027-01-01\nvisibility: unlisted\n---\nHi\n',
    }));
    const { ok, checks } = await run({}, 'alice@social.example', site);
    expect(ok).toBe(true);
    expect(checks.map(check => check.name)).not.toContain('Handle for older Mastodon versions');
    expect(checks.map(check => check.name)).not.toContain('Profile page');
    expect(checks.map(check => check.name)).not.toContain('Avatar');
    expect(checks.find(check => check.name === 'Post')?.detail).toBe('https://social.example/alice/posts/p is public');
  });

  it('should follow redirects for WebFinger', async() => {
    const { ok, failed } = await run({
      [WEBFINGER]: () => new Response(null, {
        status: 301,
        headers: { location: 'https://www.example.org/.well-known/webfinger?resource=acct:alice@example.org', 'access-control-allow-origin': '*' },
      }),
    });
    expect(ok).toBe(true);
    expect(failed).toEqual([]);
  });

  it('should warn about WebFinger redirects that browsers cannot follow', async() => {
    const { ok, failed } = await run({
      [WEBFINGER]: () => new Response(null, {
        status: 301,
        headers: { location: 'https://www.example.org/.well-known/webfinger?resource=acct:alice@example.org' },
      }),
    });
    expect(ok).toBe(true);
    expect(failed).toEqual([{
      ok: false,
      warning: true,
      name: 'WebFinger for browsers',
      detail: `${WEBFINGER} redirects without Access-Control-Allow-Origin: *, which browsers do not follow`,
    }]);
  });

  describe('handles', () => {
    it('should reject invalid handles', async() => {
      expect((await run({}, 'alice')).failed).toEqual([
        { ok: false, name: 'Handle', detail: 'alice is not a handle such as @alice@example.org' },
      ]);
    });

    it('should reject a preferredUsername that differs from the handle on the same host', async() => {
      const site = generate(writeSite({ ...MINIMAL_SITE, 'config.yml': 'domain: social.example\nbaseUrl: https://social.example/\n' }));
      const { failed } = await run({
        'https://social.example/alice': get(() => activityPub({ ...site.generated.documents.get('https://social.example/alice'), preferredUsername: 'bob' })),
      }, '@alice@social.example', site);
      expect(failed).toEqual([{ ok: false, name: 'Handle', detail: 'https://social.example/alice has preferredUsername bob, expected alice' }]);
    });

    it('should reject a webfinger property that differs from the handle', async() => {
      const { failed } = await run({ [ACTOR]: get(() => document(ACTOR, { webfinger: 'acct:alice@other.example' })) });
      expect(failed).toEqual([{ ok: false, name: 'Handle', detail: `${ACTOR} has webfinger acct:alice@other.example, expected alice@example.org` }]);
    });

    it('should accept actors without webfinger property', async() => {
      const { ok } = await run({ [ACTOR]: get(() => document(ACTOR, { webfinger: undefined })) });
      expect(ok).toBe(true);
    });

    it('should reject handles that older Mastodon versions cannot verify', async() => {
      for (const jrd of [
        { subject: 'acct:alice@www.example.org', links: example.generated.webfinger.get('alice')!.links },
        { subject: 'acct:alice@example.org', links: []},
      ]) {
        const { failed } = await run({ [LEGACY_WEBFINGER]: () => jsonResponse(jrd) });
        expect(failed).toEqual([{
          ok: false,
          name: 'Handle for older Mastodon versions',
          detail: `${LEGACY_WEBFINGER} must have subject acct:alice@example.org and link to ${ACTOR}`,
        }]);
      }
    });
  });

  describe('WebFinger', () => {
    it.each([
      [ 'an error status', () => new Response('', { status: 404 }), `${WEBFINGER} returned HTTP 404` ],
      [ 'a redirect without location', () => new Response(null, { status: 302 }), `${WEBFINGER} returned HTTP 302` ],
      [ 'invalid JSON', () => new Response('{'), `${WEBFINGER} is not valid JSON` ],
      [ 'no subject', () => jsonResponse({ links: []}), `${WEBFINGER} has no subject` ],
      [ 'no self link', () => jsonResponse({ subject: 'acct:alice@example.org' }), `${WEBFINGER} has no self link of type application/activity+json` ],
      [ 'another subject', () => jsonResponse({ ...example.generated.webfinger.get('alice'), subject: 'acct:bob@example.org' }), `${WEBFINGER} has subject acct:bob@example.org, expected acct:alice@example.org` ],
    ])('should reject %s', async(_name, response, detail) => {
      expect((await run({ [WEBFINGER]: response })).failed).toEqual([{ ok: false, name: 'WebFinger', detail }]);
    });

    it('should warn about WebFinger without CORS', async() => {
      const { ok, failed } = await run({ [WEBFINGER]: () => jsonResponse(example.generated.webfinger.get('alice')) });
      expect(ok).toBe(true);
      expect(failed).toEqual([{ ok: false, warning: true, name: 'WebFinger for browsers', detail: `${WEBFINGER} has no Access-Control-Allow-Origin: *` }]);
    });

    it('should accept self links of type application/ld+json with the ActivityStreams profile', async() => {
      const { ok } = await run({
        [WEBFINGER]: () => jsonResponse({
          subject: 'acct:alice@example.org',
          links: [{ rel: 'self', type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"', href: ACTOR }],
        }, 200, { 'access-control-allow-origin': '*' }),
      });
      expect(ok).toBe(true);
    });
  });

  describe('actors', () => {
    it.each([
      [ 'a redirect', () => new Response(null, { status: 301, headers: { location: `${ACTOR}/` }}), `${ACTOR} redirects to ${ACTOR}/, but must serve the document itself` ],
      [ 'an error status', () => new Response('', { status: 500 }), `${ACTOR} returned HTTP 500` ],
      [ 'a wrong content type', () => jsonResponse({}), `${ACTOR} has content type application/json, but Mastodon only accepts application/activity+json` ],
      [ 'invalid JSON', () => new Response('{', { headers: { 'content-type': 'application/activity+json' }}), `${ACTOR} is not valid JSON` ],
      [ 'another id', () => document(ACTOR, { id: `${ACTOR}#me` }), `${ACTOR} has id ${ACTOR}#me, but it must equal its URL` ],
      [ 'no ActivityStreams context', () => document(ACTOR, { '@context': 'https://schema.org/' }), `${ACTOR} does not use the ActivityStreams context` ],
      [ 'an unsupported type', () => document(ACTOR, { type: 'Note' }), `${ACTOR} has type Note, expected one of Application, Group, Organization, Person, Service` ],
      [ 'no inbox', () => document(ACTOR, { inbox: undefined }), `${ACTOR} has no inbox, which Mastodon requires` ],
      [ 'an invalid username', () => document(ACTOR, { preferredUsername: 'alice smith' }), `${ACTOR} has no valid preferredUsername` ],
      [ 'no username', () => document(ACTOR, { preferredUsername: undefined }), `${ACTOR} has no valid preferredUsername` ],
    ])('should reject %s', async(_name, response, detail) => {
      expect((await run({ [ACTOR]: get(response) })).failed).toEqual([{ ok: false, name: 'Actor', detail }]);
    });

    it('should accept a single context and actors without name', async() => {
      const { ok, checks } = await run({
        [ACTOR]: get(() => document(ACTOR, { '@context': 'https://www.w3.org/ns/activitystreams', name: undefined })),
      });
      expect(ok).toBe(true);
      expect(checks[1].detail).toBe('Person alice');
    });
  });

  describe('browser clients', () => {
    it('should warn if preflight requests fail', async() => {
      for (const response of [
        () => new Response(null, { status: 405 }),
        () => new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' }}),
        () => new Response(null, { status: 204, headers: { 'access-control-allow-origin': 'https://other.example', 'access-control-allow-headers': '*' }}),
      ]) {
        const { ok, failed } = await run({ [ACTOR]: init => init.method === 'OPTIONS' ? response() : undefined });
        expect(ok).toBe(true);
        expect(failed).toEqual([ expect.objectContaining({ warning: true, name: 'Browser clients', detail: expect.stringContaining('does not allow cross-origin requests') }) ]);
      }
    });

    it('should accept preflight responses that list the Accept header for the origin', async() => {
      const { failed } = await run({
        [ACTOR]: init => init.method === 'OPTIONS' ?
          new Response(null, { status: 204, headers: { 'access-control-allow-origin': 'https://client.example', 'access-control-allow-headers': 'Content-Type, Accept' }}) :
          undefined,
      });
      expect(failed).toEqual([]);
    });

    it('should warn if Comunica requests get no JSON with CORS', async() => {
      for (const response of [
        () => new Response('<html>', { headers: { 'content-type': 'text/html', 'access-control-allow-origin': '*' }}),
        () => new Response(null, { headers: { 'access-control-allow-origin': '*' }}),
        () => jsonResponse({}),
      ]) {
        const { ok, failed } = await run({ [ACTOR]: init => init.headers.accept?.startsWith('application/n-quads') ? response() : undefined });
        expect(ok).toBe(true);
        expect(failed).toEqual([{ ok: false, warning: true, name: 'Browser clients', detail: `${ACTOR} did not return JSON with CORS headers to a Comunica request` }]);
      }
    });

    it('should warn if HTML and JSON share a URL without Vary', async() => {
      const { ok, failed } = await run({
        [ACTOR]: init => init.headers.accept?.startsWith('text/html') ? new Response('<html>', { headers: { 'content-type': 'text/html' }}) : undefined,
      });
      expect(ok).toBe(true);
      expect(failed).toEqual([ expect.objectContaining({ warning: true, name: 'Profile page' }) ]);
    });

    it('should not check the profile page without HTML', async() => {
      const { checks } = await run({
        [ACTOR]: init => init.headers.accept?.startsWith('text/html') ? new Response(null) : undefined,
      });
      expect(checks.map(check => check.name)).not.toContain('Profile page');
    });
  });

  describe('collections and posts', () => {
    const outbox = `${ACTOR}/outbox`;
    const page = `${ACTOR}/outbox/page/1`;
    const post = `${ACTOR}/posts/2027-01-03-reply`;

    it('should report unknown sizes, and skip collections that are not there', async() => {
      const { ok, checks } = await run({
        [ACTOR]: get(() => document(ACTOR, { featured: undefined })),
        [`${ACTOR}/following`]: get(() => document(`${ACTOR}/following`, { totalItems: undefined })),
        [outbox]: get(() => document(outbox, { totalItems: undefined })),
      });
      expect(ok).toBe(true);
      expect(checks.map(check => check.name)).not.toContain('Collection featured');
      expect(checks.find(check => check.name === 'Collection following')?.detail).toBe('unknown number of items');
      expect(checks.find(check => check.name === 'Outbox')?.detail).toBe('unknown number of posts');
    });

    it('should reject collections that cannot be fetched', async() => {
      const { failed } = await run({ [`${ACTOR}/followers`]: () => new Response('', { status: 404 }) });
      expect(failed).toEqual([{ ok: false, name: 'Collection followers', detail: `${ACTOR}/followers returned HTTP 404` }]);
    });

    it('should not fetch pages of outboxes without a first page URL', async() => {
      const { checks } = await run({ [outbox]: get(() => document(outbox, { first: { type: 'OrderedCollectionPage' }})) });
      expect(checks.map(check => check.name)).not.toContain('Outbox page');
    });

    it('should read pages with items, or without items', async() => {
      for (const [ changes, count ] of <[JsonObject, number][]> [
        [{ orderedItems: undefined, items: [{ object: post }, {}]}, 2 ],
        [{ orderedItems: undefined }, 0 ],
      ]) {
        const { checks } = await run({ [page]: get(() => document(page, changes)) });
        expect(checks.find(check => check.name === 'Outbox page')?.detail).toBe(`${count} items`);
        expect(checks.map(check => check.name)).not.toContain('Post');
      }
    });

    it('should report posts that are not public', async() => {
      const { ok, checks } = await run({ [post]: get(() => document(post, { to: [ `${ACTOR}/followers` ], cc: []})) });
      expect(ok).toBe(true);
      expect(checks.find(check => check.name === 'Post')?.detail).toBe(`${post} is not public`);
    });

    it('should reject posts attributed to others', async() => {
      const { failed } = await run({ [post]: get(() => document(post, { attributedTo: 'https://www.example.org/ap/bob' })) });
      expect(failed).toEqual([{ ok: false, name: 'Post', detail: `${post} is attributed to https://www.example.org/ap/bob, expected ${ACTOR}` }]);
    });

    it('should reject posts on another host', async() => {
      const other = 'https://cdn.example/alice/p';
      const changed = structuredClone(example.generated.documents.get(page)!);
      (<JsonObject> (<JsonObject[]> changed.orderedItems)[0].object).id = other;
      const { failed } = await run({
        [page]: get(() => activityPub(changed)),
        [other]: get(() => document(post, { id: other })),
      });
      expect(failed).toEqual([{ ok: false, name: 'Post', detail: `${other} is on another host than its actor, which Mastodon rejects` }]);
    });
  });

  describe('avatars', () => {
    const avatar = `${ACTOR}/media/avatar.png`;

    it('should warn about avatars that cannot be fetched', async() => {
      for (const response of [
        () => new Response(null, { status: 404 }),
        () => new Response(null, { headers: { 'content-type': 'text/html' }}),
        () => new Response(null),
      ]) {
        const { ok, failed } = await run({ [avatar]: response });
        expect(ok).toBe(true);
        expect(failed).toEqual([ expect.objectContaining({ warning: true, name: 'Avatar' }) ]);
      }
    });

    it('should skip icons without URL', async() => {
      const { checks } = await run({ [ACTOR]: get(() => document(ACTOR, { icon: { type: 'Image' }})) });
      expect(checks.map(check => check.name)).not.toContain('Avatar');
    });
  });

  describe('requests', () => {
    it('should report requests that fail', async() => {
      const { ok, failed } = await run({
        [WEBFINGER]: () => {
          throw new Error('getaddrinfo ENOTFOUND example.org');
        },
      });
      expect(ok).toBe(false);
      expect(failed).toEqual([{ ok: false, name: 'Request', detail: `${WEBFINGER} could not be fetched: getaddrinfo ENOTFOUND example.org` }]);
    });

    it('should not hide other errors', async() => {
      const checker = new DeploymentChecker({
        fetch: siteFetch(example.site, example.generated),
        userAgent: 'test',
        report: () => {
          throw new Error('report failed');
        },
      });
      await expect(checker.check('@alice@example.org')).rejects.toThrow('report failed');
    });

    it('should send its user agent, and use the global fetch by default', async() => {
      const spy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
      const checker = new DeploymentChecker({ userAgent: 'checker/1' });
      await expect(checker.check('@alice@example.org')).resolves.toBe(false);
      expect(spy).toHaveBeenCalledWith(WEBFINGER, {
        redirect: 'manual',
        headers: { 'user-agent': 'checker/1', accept: 'application/jrd+json, application/json' },
      });
      spy.mockRestore();
    });
  });
});
