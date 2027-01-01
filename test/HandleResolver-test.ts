import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as Path from 'node:path';
import { ActorUrls } from '../lib/ActorUrls';
import { HandleResolver } from '../lib/HandleResolver';
import { SiteLoader } from '../lib/Site';
import { EXAMPLE, jsonResponse, tempDirectory } from './util';

describe('HandleResolver', () => {
  let cacheFile: string;
  let fetch: jest.Mock;

  beforeEach(() => {
    cacheFile = Path.join(tempDirectory(), 'handles.json');
    fetch = jest.fn(async(url: string) => {
      if (url.includes('acct%3Acarol%40social.example')) {
        return jsonResponse({
          subject: 'acct:carol@social.example',
          links: [
            { rel: 'self', type: 'text/html', href: 'https://social.example/@carol' },
            { rel: 'self', type: 'application/activity+json', href: 'https://social.example/users/carol' },
            { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: 'https://social.example/@carol' },
          ],
        });
      }
      if (url.includes('acct%3Adave%40social.example')) {
        return jsonResponse({ links: [{
          rel: 'self',
          type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
          href: 'https://social.example/users/dave',
        }]});
      }
      if (url.includes('acct%3Aerin%40social.example')) {
        return jsonResponse({ links: [{ rel: 'self', type: 'text/html', href: 'https://social.example/@erin' }]});
      }
      if (url.includes('acct%3Afrank%40social.example')) {
        return jsonResponse({});
      }
      return new Response('', { status: 404 });
    });
  });

  function resolver(offline = false): HandleResolver {
    return new HandleResolver({ cacheFile, fetch, offline, userAgent: 'test' });
  }

  it('should normalize handles', () => {
    expect(HandleResolver.normalize('alice@Example.org')).toBe('@alice@example.org');
    expect(HandleResolver.normalize(' @alice@example.org ')).toBe('@alice@example.org');
    expect(HandleResolver.normalize('https://example.org/users/alice')).toBeUndefined();
    expect(HandleResolver.isHandle('@alice@example.org')).toBe(true);
    expect(HandleResolver.isHandle('https://example.org/@alice@example.org')).toBe(false);
  });

  it('should resolve handles with WebFinger, preferring the profile page as URL', async() => {
    const instance = resolver();
    await expect(instance.resolveAll([ '@carol@social.example', 'dave@social.example' ])).resolves.toEqual({});
    expect(instance.get('@carol@Social.example')).toEqual({
      id: 'https://social.example/users/carol',
      url: 'https://social.example/@carol',
    });
    expect(instance.get('@dave@social.example')).toEqual({
      id: 'https://social.example/users/dave',
      url: 'https://social.example/users/dave',
    });
    expect(instance.get('not a handle')).toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      'https://social.example/.well-known/webfinger?resource=acct%3Acarol%40social.example',
      { headers: { accept: 'application/jrd+json, application/json', 'user-agent': 'test' }},
    );
  });

  it('should report handles that cannot be resolved', async() => {
    await expect(resolver().resolveAll([ '@erin@social.example', '@frank@social.example', '@gone@social.example', 'nope' ]))
      .resolves.toEqual({
        '@erin@social.example': 'WebFinger response of https://social.example/.well-known/webfinger?resource=acct%3Aerin%40social.example has no ActivityPub actor link',
        '@frank@social.example': 'WebFinger response of https://social.example/.well-known/webfinger?resource=acct%3Afrank%40social.example has no ActivityPub actor link',
        '@gone@social.example': 'WebFinger lookup at https://social.example/.well-known/webfinger?resource=acct%3Agone%40social.example failed with HTTP 404',
        nope: 'is not a handle such as @alice@example.org',
      });
  });

  it('should keep resolved handles in the cache file, sorted', async() => {
    const instance = resolver();
    await instance.resolveAll([ '@dave@social.example', '@carol@social.example' ]);
    instance.save();
    expect(Object.keys(JSON.parse(readFileSync(cacheFile, 'utf8')))).toEqual([ '@carol@social.example', '@dave@social.example' ]);

    fetch.mockClear();
    const next = resolver(true);
    await expect(next.resolveAll([ '@carol@social.example' ])).resolves.toEqual({});
    expect(next.get('@carol@social.example')?.id).toBe('https://social.example/users/carol');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should not write the cache file without changes', () => {
    resolver().save();
    expect(existsSync(cacheFile)).toBe(false);
    writeFileSync(cacheFile, '{}');
    resolver().save();
    expect(readFileSync(cacheFile, 'utf8')).toBe('{}');
  });

  it('should not look up handles offline', async() => {
    await expect(resolver(true).resolveAll([ '@carol@social.example' ]))
      .resolves.toEqual({ '@carol@social.example': 'not resolved yet, and running offline' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should know local actors without looking them up or remembering them', async() => {
    const instance = resolver();
    instance.addLocal('@Alice@example.org', { id: 'https://www.example.org/ap/alice', url: 'https://www.example.org/ap/alice' });
    await expect(instance.resolveAll([ '@Alice@example.org' ])).resolves.toEqual({});
    expect(instance.get('@Alice@example.org')?.id).toBe('https://www.example.org/ap/alice');
    instance.save();
    expect(existsSync(cacheFile)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should use the global fetch by default', async() => {
    const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 500 }));
    await expect(new HandleResolver({ cacheFile, userAgent: 'test' }).resolve('@a@b.example'))
      .rejects.toThrow('failed with HTTP 500');
    spy.mockRestore();
  });
});

describe('ActorUrls', () => {
  const site = SiteLoader.load(EXAMPLE);
  const urls = new ActorUrls(site, site.actors[0]);

  it('should put all documents under the actor', () => {
    expect(urls.actor).toBe('https://www.example.org/ap/alice');
    expect(urls.inbox).toBe('https://www.example.org/ap/alice/inbox');
    expect(urls.outboxPage(2)).toBe('https://www.example.org/ap/alice/outbox/page/2');
    expect(urls.activity('p')).toBe('https://www.example.org/ap/alice/posts/p/activity');
  });

  it('should normalize and encode tags', () => {
    expect(urls.tag('Café')).toBe('https://www.example.org/ap/alice/tags/caf%C3%A9');
  });

  it('should encode media files and keep external media', () => {
    expect(urls.media({ file: 'a b/c.png', mediaType: 'image/png' })).toBe('https://www.example.org/ap/alice/media/a%20b/c.png');
    expect(urls.media({ url: 'https://cdn.example/c.png', mediaType: 'image/png' })).toBe('https://cdn.example/c.png');
  });
});
