import { NginxConfig } from '../lib/NginxConfig';
import { SiteLoader } from '../lib/Site';
import { EXAMPLE, MINIMAL_SITE, writeSite } from './util';

describe('NginxConfig', () => {
  const site = SiteLoader.load(EXAMPLE);

  it('should escape regexes', () => {
    expect(NginxConfig.escapeRegex('www.example.org:8080')).toBe('www\\.example\\.org:8080');
  });

  it('should match WebFinger resources of each actor on both hosts', () => {
    const { http } = NginxConfig.parts(site, { root: '/var/www/ap' });
    expect(http).toContain('"~*^acct(:|%3A)alice(@|%40)(example\\.org|www\\.example\\.org)$" alice;');
    expect(http).toContain('"~*^acct(:|%3A)bob(@|%40)(example\\.org|www\\.example\\.org)$" bob;');
    expect(http).toContain('    default .html;');
  });

  it('should serve files from the root with the given cache duration', () => {
    const { webfinger, files } = NginxConfig.parts(site, { root: '/var/www/ap/', maxAge: 300 });
    expect(webfinger).toContain('    root /var/www/ap;');
    expect(webfinger).toContain('try_files /.well-known/webfinger/$activitypub_static_webfinger.json =404;');
    expect(files).toMatch(/^location \^~ \/ap\/ \{/u);
    expect(files).toContain('    root /var/www/ap;');
    expect(files).toContain('        image/jpeg jpeg jpg;');
    expect(files).toContain('add_header Cache-Control "public, max-age=300" always;');
    expect(files).toContain('try_files $uri$activitypub_static_variant $uri.json $uri =404;');
  });

  it('should combine the parts with instructions', () => {
    const config = NginxConfig.generate(site, { root: '/var/www/ap' });
    expect(config).toContain('# and @alice@example.org, @bob@example.org.');
    expect(config).toContain(`# 2. In the server block of www.example.org.
# If example.org redirects to www.example.org, browsers only follow that redirect if it allows them,
# so add this to the server block of example.org, next to its return or rewrite:
#     add_header Access-Control-Allow-Origin "*" always;
# If example.org does not redirect, add this location to its server block as well.
`);
    expect(config).toContain('add_header Cache-Control "public, max-age=60" always;');
  });

  it('should handle sites on their own host without HTML', () => {
    const own = SiteLoader.load(writeSite({
      ...MINIMAL_SITE,
      'config.yml': 'domain: social.example\nbaseUrl: https://social.example/\nhtml: false\n',
    }));
    const config = NginxConfig.generate(own, { root: '/srv' });
    expect(config).toContain('# 2. In the server block of social.example.\n');
    expect(config).toContain('"~*^acct(:|%3A)alice(@|%40)(social\\.example)$" alice;');
    expect(config).toContain('    default .json;');
    expect(config).toContain('\nlocation / {');
  });
});
