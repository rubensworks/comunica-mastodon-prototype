import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as Path from 'node:path';
import { SiteBuilder } from '../lib/SiteBuilder';
import { EXAMPLE, jsonResponse, MINIMAL_SITE, tempDirectory, writeSite } from './util';

describe('SiteBuilder', () => {
  it('should build the example site', async() => {
    const out = Path.join(tempDirectory(), 'dist');
    const warn = jest.fn();
    const result = await SiteBuilder.build({ siteDirectory: EXAMPLE, outputDirectory: out, offline: true, warn });
    expect(warn).not.toHaveBeenCalled();
    expect(result.files).toBe(34);
    expect(result.site.actors).toHaveLength(2);
    expect(JSON.parse(readFileSync(Path.join(out, 'ap', 'alice.json'), 'utf8')).id).toBe('https://www.example.org/ap/alice');
    expect(readFileSync(Path.join(out, 'ap', 'alice.html'), 'utf8')).toContain('<!DOCTYPE html>');
    expect(JSON.parse(readFileSync(Path.join(out, '.well-known', 'webfinger', 'bob.json'), 'utf8')).subject)
      .toBe('acct:bob@example.org');
    expect(readFileSync(Path.join(out, 'ap', 'alice', 'media', 'avatar.png')))
      .toEqual(readFileSync(Path.join(EXAMPLE, 'actors', 'alice', 'media', 'avatar.png')));
    expect(existsSync(Path.join(out, 'ap', 'bob', 'tags', 'café.json'))).toBe(true);
    expect(existsSync(Path.join(out, '.activitypub-static'))).toBe(true);
  });

  it('should replace an earlier build', async() => {
    const out = Path.join(tempDirectory(), 'dist');
    await SiteBuilder.build({ siteDirectory: EXAMPLE, outputDirectory: out, offline: true, warn: jest.fn() });
    writeFileSync(Path.join(out, 'stale.json'), '{}');
    await SiteBuilder.build({ siteDirectory: EXAMPLE, outputDirectory: out, offline: true, warn: jest.fn() });
    expect(existsSync(Path.join(out, 'stale.json'))).toBe(false);
  });

  it('should build into an empty directory', async() => {
    const out = tempDirectory();
    await SiteBuilder.build({ siteDirectory: writeSite(MINIMAL_SITE), outputDirectory: out, offline: true, warn: jest.fn() });
    expect(existsSync(Path.join(out, 'ap', 'alice.json'))).toBe(true);
  });

  it('should refuse to replace other directories', async() => {
    const out = writeSite({ 'index.html': 'My website' });
    await expect(SiteBuilder.build({ siteDirectory: EXAMPLE, outputDirectory: out, offline: true, warn: jest.fn() }))
      .rejects.toThrow(`Refusing to replace ${out}: it is not empty and was not built by activitypub-static`);
    expect(readFileSync(Path.join(out, 'index.html'), 'utf8')).toBe('My website');
  });

  it('should resolve handles, remember them, and warn about mentions that cannot be resolved', async() => {
    const site = writeSite({
      ...MINIMAL_SITE,
      'actors/alice/profile.yml': 'following: [ "@carol@social.example" ]\n',
      'actors/alice/posts/p.md': '---\npublished: 2027-01-01\n---\nHi @nobody@social.example\n',
    });
    const fetch = jest.fn(async(url: string) => url.includes('carol') ?
      jsonResponse({ links: [{ rel: 'self', type: 'application/activity+json', href: 'https://social.example/users/carol' }]}) :
      new Response('', { status: 404 }));
    const warn = jest.fn();
    await SiteBuilder.build({ siteDirectory: site, outputDirectory: Path.join(site, 'dist'), fetch: <typeof globalThis.fetch> <unknown> fetch, warn });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^The mention @nobody@social\.example stays plain text: WebFinger lookup at .* failed with HTTP 404$/u));
    expect(JSON.parse(readFileSync(Path.join(site, 'handles.json'), 'utf8'))).toEqual({
      '@carol@social.example': { id: 'https://social.example/users/carol', url: 'https://social.example/users/carol' },
    });
    expect(JSON.parse(readFileSync(Path.join(site, 'dist', 'ap', 'alice', 'following.json'), 'utf8')).orderedItems)
      .toEqual([ 'https://social.example/users/carol' ]);
  });

  it('should fail if followed handles cannot be resolved', async() => {
    const site = tempDirectory();
    cpSync(EXAMPLE, site, { recursive: true });
    writeFileSync(Path.join(site, 'handles.json'), '{}');
    await expect(SiteBuilder.build({ siteDirectory: site, outputDirectory: Path.join(site, 'dist'), offline: true, warn: jest.fn() }))
      .rejects.toThrow('Could not resolve @carol@social.example (not resolved yet, and running offline)');
  });

  it('should map URLs to files', () => {
    expect(SiteBuilder.pathOf('https://www.example.org/ap/alice/tags/caf%C3%A9')).toBe('ap/alice/tags/café');
  });
});
