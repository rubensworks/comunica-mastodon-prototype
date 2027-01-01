import * as Path from 'node:path';
import { MediaTypes } from '../lib/MediaTypes';
import { SiteLoader } from '../lib/Site';
import { EXAMPLE, MINIMAL_SITE, writeSite } from './util';

function post(frontMatter: string, body = 'Text'): Record<string, string> {
  return { ...MINIMAL_SITE, 'actors/alice/posts/p.md': `---\n${frontMatter}\n---\n${body}\n` };
}

describe('SiteLoader', () => {
  it('should load the example site', () => {
    const site = SiteLoader.load(EXAMPLE);
    expect(site.domain).toBe('example.org');
    expect(site.baseUrl).toBe('https://www.example.org/ap/');
    expect(site.language).toBe('en');
    expect(site.html).toBe(true);
    expect(site.pageSize).toBe(20);
    expect(site.actors.map(actor => actor.username)).toEqual([ 'alice', 'bob' ]);

    const [ alice, bob ] = site.actors;
    expect(alice).toMatchObject({
      name: 'Alice',
      icon: { file: 'avatar.png', mediaType: 'image/png' },
      joined: new Date('2027-01-01T00:00:00Z'),
      fields: [{ name: 'Website', value: 'https://www.example.org/' }, { name: 'Pronouns', value: 'she/her' }],
      following: [ '@bob@example.org', '@carol@social.example' ],
      alsoKnownAs: [],
      discoverable: true,
      indexable: true,
      manuallyApprovesFollowers: true,
    });
    expect(alice.posts.map(entry => entry.slug)).toEqual([ '2027-01-01-hello', '2027-01-02-avatar', '2027-01-03-reply' ]);
    expect(alice.posts[0]).toMatchObject({
      published: new Date('2027-01-01T12:00:00Z'),
      pinned: true,
      visibility: 'public',
      sensitive: false,
      content: 'Hello #fediverse! This profile is a folder of static files, served by nginx.\n\nFollow along with @bob@example.org.',
    });
    expect(alice.posts[1]).toMatchObject({
      summary: 'A picture of a square',
      attachments: [{ file: 'avatar.png', mediaType: 'image/png', alt: 'A blue square with rounded corners.' }],
    });
    expect(alice.posts[2].inReplyTo).toBe('https://social.example/users/carol/statuses/1');
    expect(bob).toMatchObject({ name: 'Bob', icon: undefined, posts: [{ visibility: 'unlisted' }]});
  });

  it('should apply defaults', () => {
    const site = SiteLoader.load(writeSite({
      'config.yml': 'domain: Example.org\nbaseUrl: https://www.example.org/ap\nhtml: false\npageSize: 5\n',
      'actors/alice/profile.yml': '',
      'actors/readme.txt': 'not an actor',
    }));
    expect(site).toMatchObject({ domain: 'example.org', baseUrl: 'https://www.example.org/ap/', html: false, pageSize: 5 });
    expect(site.actors).toEqual([ expect.objectContaining({ username: 'alice', name: 'alice', summary: '', posts: []}) ]);
  });

  it('should read all optional profile fields', () => {
    const [ actor ] = SiteLoader.load(writeSite({
      ...MINIMAL_SITE,
      'actors/alice/profile.yml': 'image: https://cdn.example/header.jpg\nalsoKnownAs: [ "@alice@old.example" ]\n' +
        'discoverable: false\nindexable: false\nmanuallyApprovesFollowers: false\nlanguage: nl\n',
    })).actors;
    expect(actor).toMatchObject({
      image: { url: 'https://cdn.example/header.jpg', mediaType: 'image/jpeg' },
      alsoKnownAs: [ '@alice@old.example' ],
      discoverable: false,
      indexable: false,
      manuallyApprovesFollowers: false,
      language: 'nl',
    });
  });

  it('should read all optional post fields', () => {
    const [ entry ] = SiteLoader.load(writeSite(post(
      'published: 2027-01-01T12:00:00Z\nupdated: 2027-01-02T12:00:00Z\nsensitive: true\nlanguage: nl\n' +
      'attachments:\n  - file: https://cdn.example/a.mp4',
      '',
    ))).actors[0].posts;
    expect(entry).toMatchObject({
      updated: new Date('2027-01-02T12:00:00Z'),
      sensitive: true,
      language: 'nl',
      content: '',
      attachments: [{ url: 'https://cdn.example/a.mp4', mediaType: 'video/mp4', alt: undefined }],
    });
  });

  it('should accept front matter with Windows line endings and without a body', () => {
    expect(SiteLoader.splitFrontMatter('---\r\na: b\r\n---', 'f')).toEqual({ frontMatter: { a: 'b' }, body: '' });
  });

  describe('errors', () => {
    it.each([
      [ 'no config', {}, 'No config.yml found' ],
      [ 'no actors', { 'config.yml': MINIMAL_SITE['config.yml'] }, 'No actors found' ],
      [ 'an invalid domain', { ...MINIMAL_SITE, 'config.yml': 'domain: https://example.org\nbaseUrl: https://www.example.org/' }, 'domain must be a host name' ],
      [ 'an invalid base URL', { ...MINIMAL_SITE, 'config.yml': 'domain: example.org\nbaseUrl: www.example.org' }, 'baseUrl must be a URL' ],
      [ 'a base URL of another scheme', { ...MINIMAL_SITE, 'config.yml': 'domain: example.org\nbaseUrl: ftp://www.example.org/' }, 'baseUrl must be an https URL' ],
      [ 'a base URL with a query', { ...MINIMAL_SITE, 'config.yml': 'domain: example.org\nbaseUrl: https://www.example.org/?a' }, 'baseUrl must not have a query' ],
      [ 'an unknown config field', { ...MINIMAL_SITE, 'config.yml': `${MINIMAL_SITE['config.yml']}langauge: en\n` }, 'unknown field langauge' ],
      [ 'an invalid username', { 'config.yml': MINIMAL_SITE['config.yml'], 'actors/Alice/profile.yml': '' }, 'the directory name is the username' ],
      [ 'no profile', { 'config.yml': MINIMAL_SITE['config.yml'], 'actors/alice/posts/p.md': '' }, 'No profile.yml found' ],
      [ 'an unknown profile field', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'nmae: Alice' }, 'unknown field nmae' ],
      [ 'an unknown profile field field', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'fields: [{ name: a, value: b, c: d }]' }, 'fields[0]: unknown field c' ],
      [ 'a missing icon', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'icon: a.png' }, 'icon refers to a missing file' ],
      [ 'an icon outside the media directory', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'icon: ../profile.png' }, 'icon must be a file in the media directory' ],
      [ 'an absolute icon path', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'icon: /etc/a.png' }, 'icon must be a file in the media directory' ],
      [ 'an icon that is no image', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'icon: https://cdn.example/a.mp3' }, 'icon must be an image' ],
      [ 'an unsupported media type', { ...MINIMAL_SITE, 'actors/alice/profile.yml': 'icon: a.svg' }, 'icon has an unsupported file extension' ],
      [ 'an invalid post file name', { ...MINIMAL_SITE, 'actors/alice/posts/My Post.md': '' }, 'the file name becomes part of the URL' ],
      [ 'a post without front matter', { ...MINIMAL_SITE, 'actors/alice/posts/p.md': 'Text' }, 'must start with front matter' ],
      [ 'a post without date', post('pinned: true'), 'published is required' ],
      [ 'a post with an invalid visibility', post('published: 2027-01-01\nvisibility: private'), 'visibility must be public or unlisted' ],
      [ 'a post with an invalid reply', post('published: 2027-01-01\ninReplyTo: yesterday'), 'inReplyTo must be the URL' ],
      [ 'a post with an unknown field', post('published: 2027-01-01\npined: true'), 'unknown field pined' ],
      [ 'a post with an unknown attachment field', post('published: 2027-01-01\nattachments: [{ file: https://cdn.example/a.png, description: a }]'), 'attachments[0]: unknown field description' ],
      [ 'an empty post', post('published: 2027-01-01', ''), 'has no text and no attachments' ],
    ])('should reject %s', (_name, files, message) => {
      expect(() => SiteLoader.load(writeSite(files))).toThrow(message);
    });

    it('should name the file of an error', () => {
      const directory = writeSite(post('published: soon'));
      expect(() => SiteLoader.load(directory))
        .toThrow(`${Path.join(directory, 'actors', 'alice', 'posts', 'p.md')}: published must be a date`);
    });
  });
});

describe('MediaTypes', () => {
  it('should find media types by extension', () => {
    expect(MediaTypes.fromPath('a/b.JPG')).toBe('image/jpeg');
    expect(MediaTypes.fromPath('https://cdn.example/b.webp?size=2#x')).toBe('image/webp');
    expect(MediaTypes.fromPath('b.svg')).toBeUndefined();
    expect(MediaTypes.fromPath('b')).toBeUndefined();
  });

  it('should list the extensions', () => {
    expect(MediaTypes.extensions()).toContain('png');
  });
});
