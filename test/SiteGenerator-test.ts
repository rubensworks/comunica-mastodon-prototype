import { readFileSync } from 'node:fs';
import * as Path from 'node:path';
import * as jsonld from 'jsonld';
import type { JsonObject } from '../lib/SiteGenerator';
import { PUBLIC, SiteGenerator } from '../lib/SiteGenerator';
import { EXAMPLE, generate, MINIMAL_SITE, writeSite } from './util';

const AS_CONTEXT = JSON.parse(readFileSync(Path.join(__dirname, 'fixtures', 'activitystreams.jsonld'), 'utf8'));
const BASE = 'https://www.example.org/ap';

function properties(value: unknown, found: Set<string>): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) {
      properties(entry, found);
    }
  } else if (value && typeof value === 'object') {
    for (const [ key, entry ] of Object.entries(value)) {
      found.add(key);
      if (key === '@type') {
        for (const type of (<string[]> [ entry ].flat())) {
          found.add(type);
        }
      }
      properties(entry, found);
    }
  }
  return found;
}

describe('SiteGenerator', () => {
  const { generated, resolver } = generate(EXAMPLE);
  const document = (path: string): JsonObject => generated.documents.get(`${BASE}/${path}`)!;

  it('should only use properties that the JSON-LD context defines', async() => {
    const documentLoader = async(url: string): Promise<any> => {
      if (url !== 'https://www.w3.org/ns/activitystreams') {
        throw new Error(`Unexpected context ${url}`);
      }
      return { contextUrl: null, documentUrl: url, document: AS_CONTEXT };
    };
    for (const [ url, entry ] of generated.documents) {
      const expanded = await jsonld.expand(<any> entry, { documentLoader });
      const undefinedTerms = [ ...properties(expanded, new Set()) ].filter(key => key.startsWith('_:'));
      expect({ url, undefinedTerms }).toEqual({ url, undefinedTerms: []});
    }
  });

  it('should generate actors', () => {
    expect(document('alice')).toMatchObject({
      id: `${BASE}/alice`,
      type: 'Person',
      preferredUsername: 'alice',
      name: 'Alice',
      url: `${BASE}/alice`,
      inbox: `${BASE}/alice/inbox`,
      outbox: `${BASE}/alice/outbox`,
      following: `${BASE}/alice/following`,
      followers: `${BASE}/alice/followers`,
      featured: `${BASE}/alice/featured`,
      manuallyApprovesFollowers: true,
      discoverable: true,
      indexable: true,
      webfinger: 'alice@example.org',
      published: '2027-01-01T00:00:00Z',
      icon: { type: 'Image', mediaType: 'image/png', url: `${BASE}/alice/media/avatar.png` },
      attachment: [
        { type: 'PropertyValue', name: 'Website', value: '<a href="https://www.example.org/" rel="me nofollow noopener" target="_blank">www.example.org</a>' },
        { type: 'PropertyValue', name: 'Pronouns', value: 'she/her' },
      ],
      tag: [{ type: 'Hashtag', href: `${BASE}/alice/tags/linkeddata`, name: '#LinkedData' }],
    });
    expect(document('alice').summary).toContain('#<span>LinkedData</span>');
    expect(document('alice')).not.toHaveProperty('image');
    expect(document('alice')).not.toHaveProperty('alsoKnownAs');
    expect(document('bob')).not.toHaveProperty('published');
    expect(document('bob')).not.toHaveProperty('icon');
  });

  it('should generate public posts', () => {
    expect(document('alice/posts/2027-01-01-hello')).toMatchObject({
      id: `${BASE}/alice/posts/2027-01-01-hello`,
      type: 'Note',
      summary: null,
      inReplyTo: null,
      published: '2027-01-01T12:00:00Z',
      url: `${BASE}/alice/posts/2027-01-01-hello`,
      attributedTo: `${BASE}/alice`,
      to: [ PUBLIC ],
      cc: [ `${BASE}/alice/followers`, `${BASE}/bob` ],
      sensitive: false,
      attachment: [],
      tag: [
        { type: 'Mention', href: `${BASE}/bob`, name: '@bob@example.org' },
        { type: 'Hashtag', href: `${BASE}/alice/tags/fediverse`, name: '#fediverse' },
      ],
    });
    const hello = document('alice/posts/2027-01-01-hello');
    expect(hello.contentMap).toEqual({ en: hello.content });
    expect(hello).not.toHaveProperty('updated');
  });

  it('should mark posts with a content warning as sensitive, and describe attachments', () => {
    expect(document('alice/posts/2027-01-02-avatar')).toMatchObject({
      summary: 'A picture of a square',
      sensitive: true,
      attachment: [{
        type: 'Document',
        mediaType: 'image/png',
        url: `${BASE}/alice/media/avatar.png`,
        name: 'A blue square with rounded corners.',
      }],
    });
  });

  it('should address mentioned remote actors in replies', () => {
    expect(document('alice/posts/2027-01-03-reply')).toMatchObject({
      inReplyTo: 'https://social.example/users/carol/statuses/1',
      cc: [ `${BASE}/alice/followers`, 'https://social.example/users/carol' ],
      tag: [{ type: 'Mention', href: 'https://social.example/users/carol', name: '@carol@social.example' }],
    });
  });

  it('should keep unlisted posts out of public timelines', () => {
    expect(document('bob/posts/2027-01-02-first')).toMatchObject({
      to: [ `${BASE}/bob/followers` ],
      cc: [ PUBLIC ],
    });
  });

  it('should generate create activities', () => {
    expect(document('alice/posts/2027-01-01-hello/activity')).toMatchObject({
      id: `${BASE}/alice/posts/2027-01-01-hello/activity`,
      type: 'Create',
      actor: `${BASE}/alice`,
      published: '2027-01-01T12:00:00Z',
      to: [ PUBLIC ],
      object: { id: `${BASE}/alice/posts/2027-01-01-hello` },
    });
    expect((<JsonObject> document('alice/posts/2027-01-01-hello/activity').object)['@context']).toBeUndefined();
  });

  it('should generate the outbox newest first', () => {
    expect(document('alice/outbox')).toMatchObject({
      type: 'OrderedCollection',
      totalItems: 3,
      first: `${BASE}/alice/outbox/page/1`,
      last: `${BASE}/alice/outbox/page/1`,
    });
    const page = document('alice/outbox/page/1');
    expect(page).toMatchObject({ type: 'OrderedCollectionPage', partOf: `${BASE}/alice/outbox` });
    expect(page).not.toHaveProperty('next');
    expect((<JsonObject[]> page.orderedItems).map(item => (<JsonObject> item.object).id)).toEqual([
      `${BASE}/alice/posts/2027-01-03-reply`,
      `${BASE}/alice/posts/2027-01-02-avatar`,
      `${BASE}/alice/posts/2027-01-01-hello`,
    ]);
  });

  it('should page the outbox', () => {
    const files: Record<string, string> = { ...MINIMAL_SITE, 'config.yml': `${MINIMAL_SITE['config.yml']}pageSize: 2\n` };
    for (const day of [ 1, 2, 3 ]) {
      files[`actors/alice/posts/p${day}.md`] = `---\npublished: 2027-01-0${day}T00:00:00Z\n---\nPost ${day}\n`;
    }
    files['actors/alice/posts/p0.md'] = '---\npublished: 2027-01-03T00:00:00Z\n---\nSame time\n';
    const pages = generate(writeSite(files)).generated.documents;
    expect(pages.get(`${BASE}/alice/outbox`)).toMatchObject({ totalItems: 4, last: `${BASE}/alice/outbox/page/2` });
    expect(pages.get(`${BASE}/alice/outbox/page/1`)).toMatchObject({ next: `${BASE}/alice/outbox/page/2` });
    expect(pages.get(`${BASE}/alice/outbox/page/2`)).toMatchObject({ prev: `${BASE}/alice/outbox/page/1` });
    const ids = [ 1, 2 ].flatMap(page => (<JsonObject[]> pages.get(`${BASE}/alice/outbox/page/${page}`)!.orderedItems)
      .map(item => (<JsonObject> item.object).id));
    expect(ids).toEqual([ 'p0', 'p3', 'p2', 'p1' ].map(slug => `${BASE}/alice/posts/${slug}`));
  });

  it('should generate an empty outbox page without posts', () => {
    const { generated: empty } = generate(writeSite(MINIMAL_SITE));
    expect(empty.documents.get(`${BASE}/alice/outbox/page/1`)).toMatchObject({ orderedItems: []});
    expect(empty.documents.get(`${BASE}/alice`)).toMatchObject({ summary: '', attachment: [], tag: []});
  });

  it('should generate collections', () => {
    expect(document('alice/following')).toMatchObject({
      type: 'OrderedCollection',
      totalItems: 2,
      orderedItems: [ `${BASE}/bob`, 'https://social.example/users/carol' ],
    });
    expect(document('alice/followers')).toMatchObject({ totalItems: 0, orderedItems: []});
    expect(document('alice/featured')).toMatchObject({
      totalItems: 1,
      orderedItems: [ expect.objectContaining({ id: `${BASE}/alice/posts/2027-01-01-hello`, type: 'Note' }) ],
    });
    expect(document('bob/tags/caf%C3%A9')).toMatchObject({
      name: '#Café',
      orderedItems: [ `${BASE}/bob/posts/2027-01-02-first` ],
    });
  });

  it('should generate WebFinger responses', () => {
    expect(generated.webfinger.get('alice')).toEqual({
      subject: 'acct:alice@example.org',
      aliases: [ `${BASE}/alice` ],
      links: [
        { rel: 'self', type: 'application/activity+json', href: `${BASE}/alice` },
        { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: `${BASE}/alice` },
      ],
    });
  });

  it('should collect media files', () => {
    expect([ ...generated.media ]).toEqual([
      [ `${BASE}/alice/media/avatar.png`, Path.join(EXAMPLE, 'actors', 'alice', 'media', 'avatar.png') ],
    ]);
  });

  it('should generate HTML pages', () => {
    expect([ ...generated.pages.keys() ].sort()).toEqual([
      `${BASE}/alice`,
      `${BASE}/alice/posts/2027-01-01-hello`,
      `${BASE}/alice/posts/2027-01-02-avatar`,
      `${BASE}/alice/posts/2027-01-03-reply`,
      `${BASE}/alice/tags/fediverse`,
      `${BASE}/bob`,
      `${BASE}/bob/posts/2027-01-02-first`,
      `${BASE}/bob/tags/caf%C3%A9`,
    ]);
    expect(generated.pages.get(`${BASE}/alice/posts/2027-01-01-hello`)).toContain('<article lang="en">');
  });

  it('should generate no HTML pages if disabled', () => {
    const files = { ...MINIMAL_SITE, 'config.yml': `${MINIMAL_SITE['config.yml']}html: false\n` };
    const result = generate(writeSite(files)).generated;
    expect(result.pages.size).toBe(0);
    expect(result.webfinger.get('alice')).toMatchObject({ links: [ expect.objectContaining({ rel: 'self' }) ]});
    expect((<unknown[]> result.webfinger.get('alice')!.links)).toHaveLength(1);
  });

  it('should use other profile and post fields', () => {
    const { generated: other } = generate(writeSite({
      ...MINIMAL_SITE,
      'actors/alice/profile.yml': 'image: https://cdn.example/h.png\nalsoKnownAs: [ "https://old.example/users/alice", "@alice@example.org" ]\nlanguage: nl\n',
      'actors/alice/posts/p.md': '---\npublished: 2027-01-01T00:00:00.123Z\nupdated: 2027-01-02T00:00:00Z\nlanguage: de\nattachments:\n  - file: https://cdn.example/a.mp3\n---\nHallo\n',
    }));
    expect(other.documents.get(`${BASE}/alice`)).toMatchObject({
      image: { type: 'Image', mediaType: 'image/png', url: 'https://cdn.example/h.png' },
      alsoKnownAs: [ 'https://old.example/users/alice', `${BASE}/alice` ],
    });
    expect(other.documents.get(`${BASE}/alice/posts/p`)).toMatchObject({
      published: '2027-01-01T00:00:00.123Z',
      updated: '2027-01-02T00:00:00Z',
      contentMap: { de: '<p>Hallo</p>' },
      attachment: [{ type: 'Document', mediaType: 'audio/mpeg', url: 'https://cdn.example/a.mp3', name: null }],
    });
    expect(other.media.size).toBe(0);
  });

  it('should leave out the language without one', () => {
    const files = { ...MINIMAL_SITE, 'actors/alice/posts/p.md': '---\npublished: 2027-01-01\n---\nHi\n' };
    expect(generate(writeSite(files)).generated.documents.get(`${BASE}/alice/posts/p`)).not.toHaveProperty('contentMap');
  });

  it('should refuse handles that are not resolved', () => {
    const directory = writeSite({ ...MINIMAL_SITE, 'actors/alice/profile.yml': 'following: [ "@carol@social.example" ]\n' });
    expect(() => generate(directory)).toThrow('The handle @carol@social.example is not resolved');
  });

  it('should collect the handles to resolve', () => {
    expect(SiteGenerator.collectHandles(generate(EXAMPLE).site)).toEqual({
      following: [ '@bob@example.org', '@carol@social.example', '@alice@example.org' ],
      mentions: [ '@bob@example.org', '@carol@social.example' ],
    });
    expect(resolver.get('@carol@social.example')).toBeDefined();
  });

  it('should render profile field values', () => {
    expect(SiteGenerator.fieldValue('http://example.org/a')).toBe('<a href="http://example.org/a" rel="me nofollow noopener" target="_blank">example.org/a</a>');
    expect(SiteGenerator.fieldValue('<b> & more')).toBe('&lt;b&gt; &amp; more');
  });
});
