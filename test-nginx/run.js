/* eslint-disable */
// Serves the example site with a real nginx and the generated configuration, and checks what clients get.
// Run after `yarn run build`, with nginx on the PATH. Playwright is used for a browser check if installed.
const { spawn, execFileSync } = require('node:child_process');
const { chmodSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const Path = require('node:path');
const zlib = require('node:zlib');
const {
  SiteBuilder, SiteLoader, NginxConfig, DeploymentChecker, MASTODON_ACCEPT, BROWSER_ACCEPT, COMUNICA_ACCEPT,
} = require('..');

const PORT = Number(process.env.NGINX_PORT || 18088);
const EXAMPLE = Path.join(__dirname, '..', 'example');
const temp = mkdtempSync(Path.join(os.tmpdir(), 'activitypub-static-nginx-'));
// The nginx worker runs as another user when started as root.
chmodSync(temp, 0o755);
const root = Path.join(temp, 'root');
let failures = 0;

function assert(name, condition, detail) {
  console.log(`${condition ? '✓' : '✗'} ${name}${condition || detail === undefined ? '' : `: ${detail}`}`);
  if (!condition) {
    failures++;
  }
}

// Requests https://<host>/... from the local nginx, with the host in the Host header.
function request(url, { method = 'GET', headers = {}, body } = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      method,
      path: target.pathname + target.search,
      headers: { host: target.host, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function fetchShim(url, init = {}) {
  const res = await request(url, { method: init.method, headers: init.headers });
  const headers = new Headers();
  for (const [ key, value ] of Object.entries(res.headers)) {
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  const noBody = res.status === 204 || res.status === 304 || init.method === 'HEAD';
  return new Response(noBody ? null : res.body, { status: res.status, headers });
}

async function waitForPort() {
  for (let i = 0; i < 50; i++) {
    const open = await new Promise(resolve => {
      const socket = net.connect(PORT, '127.0.0.1', () => { socket.end(); resolve(true); });
      socket.on('error', () => resolve(false));
    });
    if (open) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('nginx did not start');
}

async function checkResponses() {
  const json = async (url, accept = MASTODON_ACCEPT) => {
    const res = await request(url, { headers: { accept } });
    return { ...res, json: res.status === 200 && /json/.test(res.headers['content-type']) ? JSON.parse(res.body) : undefined };
  };

  const actor = await json('https://www.example.org/ap/alice');
  assert('actor is served as application/activity+json', actor.status === 200 && actor.headers['content-type'] === 'application/activity+json', `${actor.status} ${actor.headers['content-type']}`);
  assert('actor id equals its URL', actor.json?.id === 'https://www.example.org/ap/alice');
  assert('actor allows cross-origin reads', actor.headers['access-control-allow-origin'] === '*');
  assert('actor varies by Accept', actor.headers.vary === 'Accept', actor.headers.vary);
  assert('actor may be cached briefly', actor.headers['cache-control'] === 'public, max-age=60', actor.headers['cache-control']);

  for (const accept of [ 'application/ld+json', COMUNICA_ACCEPT, 'application/json' ]) {
    const res = await json('https://www.example.org/ap/alice', accept);
    assert(`JSON for Accept ${accept.slice(0, 30)}`, res.json?.id === 'https://www.example.org/ap/alice', res.headers['content-type']);
  }
  for (const accept of [ BROWSER_ACCEPT, '*/*' ]) {
    const res = await request('https://www.example.org/ap/alice', { headers: { accept } });
    assert(`HTML for Accept ${accept.slice(0, 30)}`, res.status === 200 && res.headers['content-type'] === 'text/html; charset=utf-8' && res.body.includes('<title>Alice (@alice@example.org)</title>'), `${res.status} ${res.headers['content-type']}`);
  }
  const post = await request('https://www.example.org/ap/alice/posts/2027-01-01-hello', { headers: { accept: BROWSER_ACCEPT } });
  assert('post page for browsers', post.status === 200 && post.body.includes('Hello'), post.status);

  const outbox = await request('https://www.example.org/ap/alice/outbox', { headers: { accept: BROWSER_ACCEPT } });
  assert('documents without a page fall back to JSON', outbox.status === 200 && outbox.headers['content-type'] === 'application/activity+json', `${outbox.status} ${outbox.headers['content-type']}`);
  const page = await json('https://www.example.org/ap/alice/outbox/page/1');
  assert('outbox page', page.json?.orderedItems?.length === 3);
  const tag = await json('https://www.example.org/ap/bob/tags/caf%C3%A9');
  assert('hashtag with non-ASCII characters', tag.json?.id === 'https://www.example.org/ap/bob/tags/caf%C3%A9', tag.status);

  const avatar = await request('https://www.example.org/ap/alice/media/avatar.png');
  assert('media keep their content type', avatar.status === 200 && avatar.headers['content-type'] === 'image/png', `${avatar.status} ${avatar.headers['content-type']}`);
  assert('media allow cross-origin reads', avatar.headers['access-control-allow-origin'] === '*');

  const gzipped = await request('https://www.example.org/ap/alice', { headers: { accept: MASTODON_ACCEPT, 'accept-encoding': 'gzip' } });
  assert('JSON is compressed', gzipped.headers['content-encoding'] === 'gzip' && zlib.gunzipSync(gzipped.body).includes('"id": "https://www.example.org/ap/alice"'), gzipped.headers['content-encoding']);

  const preflight = await request('https://www.example.org/ap/alice', {
    method: 'OPTIONS',
    headers: { origin: 'https://client.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'accept' },
  });
  assert('CORS preflight', preflight.status === 204 && preflight.headers['access-control-allow-origin'] === '*' && preflight.headers['access-control-allow-headers'] === '*', preflight.status);

  const inbox = await request('https://www.example.org/ap/alice/inbox', { method: 'POST', headers: { 'content-type': 'application/activity+json' }, body: '{}' });
  assert('inbox deliveries get a 4xx status', inbox.status === 405, inbox.status);
  const missing = await request('https://www.example.org/ap/alice/posts/missing', { headers: { accept: MASTODON_ACCEPT } });
  assert('missing documents are 404', missing.status === 404, missing.status);
  const directory = await request('https://www.example.org/ap/alice/', { headers: { accept: MASTODON_ACCEPT } });
  assert('directories are not listed', directory.status === 404, directory.status);

  const webfinger = async resource => json(`https://www.example.org/.well-known/webfinger?resource=${resource}`, 'application/jrd+json');
  for (const resource of [ 'acct:alice@example.org', 'acct%3Aalice%40example.org', 'acct:alice@www.example.org', 'acct:ALICE@Example.org' ]) {
    const res = await webfinger(resource);
    assert(`WebFinger for ${resource}`, res.status === 200 && res.headers['content-type'] === 'application/jrd+json' && res.json?.subject === 'acct:alice@example.org' && res.headers['access-control-allow-origin'] === '*', `${res.status} ${res.headers['content-type']}`);
  }
  for (const resource of [ 'acct:mallory@example.org', 'acct:alice@other.example', 'acct:../../etc/passwd@example.org', '' ]) {
    const res = await webfinger(resource);
    assert(`no WebFinger for ${resource || 'no resource'}`, res.status === 404, res.status);
  }
  const bobFinger = await webfinger('acct:bob@example.org');
  assert('WebFinger per actor', bobFinger.json?.links?.[0]?.href === 'https://www.example.org/ap/bob');
  const redirect = await request('https://example.org/.well-known/webfinger?resource=acct:alice@example.org');
  assert('the bare domain redirects with the query', redirect.status === 301 && redirect.headers.location === 'https://www.example.org/.well-known/webfinger?resource=acct:alice@example.org', redirect.headers.location);
  assert('the redirect allows browsers to follow it', redirect.headers['access-control-allow-origin'] === '*');
}

async function checkDeployment() {
  for (const handle of [ '@alice@example.org', '@bob@example.org' ]) {
    const lines = [];
    const checker = new DeploymentChecker({ fetch: fetchShim, userAgent: 'test', report: check => lines.push(check) });
    const ok = await checker.check(handle);
    const problems = lines.filter(check => !check.ok);
    assert(`deployment check of ${handle} (${lines.length} checks)`, ok && problems.length === 0, JSON.stringify(problems));
  }
}

async function checkBrowser() {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    console.log('- skipping the browser check, as Playwright is not installed');
    return;
  }
  const app = http.createServer((req, res) => res.end('<!DOCTYPE html><title>client</title>'));
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ args: [ `--host-resolver-rules=MAP *.example.org 127.0.0.1` ] });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${app.address().port}/`);
    const result = await page.evaluate(async ({ port, accept }) => {
      const base = `http://www.example.org:${port}`;
      const actor = await fetch(`${base}/ap/alice`, { headers: { accept } });
      const webfinger = await fetch(`${base}/.well-known/webfinger?resource=acct:alice@example.org`);
      const avatar = await fetch(`${base}/ap/alice/media/avatar.png`);
      const lookup = async host => fetch(`http://${host}:${port}/.well-known/webfinger?resource=acct:alice@example.org`)
        .then(async response => (await response.json()).subject, error => error.name);
      return {
        redirected: await lookup('redirect.example.org'),
        blocked: await lookup('nocors.example.org'),
        actor: (await actor.json()).id,
        contentType: actor.headers.get('content-type'),
        webfinger: (await webfinger.json()).subject,
        avatar: (await avatar.blob()).type,
      };
    }, { port: PORT, accept: COMUNICA_ACCEPT });
    assert('browser reads the actor cross-origin with a long Accept header', result.actor === 'https://www.example.org/ap/alice' && result.contentType === 'application/activity+json', JSON.stringify(result));
    assert('browser reads WebFinger and media cross-origin', result.webfinger === 'acct:alice@example.org' && result.avatar === 'image/png', JSON.stringify(result));
    assert('browser follows a WebFinger redirect only with CORS headers', result.redirected === 'acct:alice@example.org' && result.blocked === 'TypeError', JSON.stringify(result));
  } catch (error) {
    assert('browser reads the site cross-origin', false, error.message);
  } finally {
    await browser.close();
    app.close();
  }
}

async function main() {
  await SiteBuilder.build({ siteDirectory: EXAMPLE, outputDirectory: root, offline: true, warn: console.warn });
  const parts = NginxConfig.parts(SiteLoader.load(EXAMPLE), { root });
  const config = Path.join(temp, 'nginx.conf');
  writeFileSync(config, `worker_processes 1;
error_log ${temp}/error.log;
pid ${temp}/nginx.pid;
events {}
http {
  access_log ${temp}/access.log;
  client_body_temp_path ${temp}/body;
  proxy_temp_path ${temp}/proxy;
  fastcgi_temp_path ${temp}/fastcgi;
  uwsgi_temp_path ${temp}/uwsgi;
  scgi_temp_path ${temp}/scgi;
${parts.http}
  server {
    listen 127.0.0.1:${PORT};
    server_name www.example.org;
${parts.webfinger}
${parts.files}
    location / {
      return 404;
    }
  }
  server {
    listen 127.0.0.1:${PORT};
    server_name example.org;
    add_header Access-Control-Allow-Origin "*" always;
    return 301 https://www.example.org$request_uri;
  }
  # Chromium cannot reach https://www.example.org here, so these redirect to this port, with and without the header.
  server {
    listen 127.0.0.1:${PORT};
    server_name redirect.example.org;
    add_header Access-Control-Allow-Origin "*" always;
    return 301 http://www.example.org:${PORT}$request_uri;
  }
  server {
    listen 127.0.0.1:${PORT};
    server_name nocors.example.org;
    return 301 http://www.example.org:${PORT}$request_uri;
  }
}
`);
  execFileSync('nginx', [ '-t', '-q', '-e', `${temp}/error.log`, '-p', temp, '-c', config ], { stdio: 'inherit' });
  const nginx = spawn('nginx', [ '-e', `${temp}/error.log`, '-p', temp, '-c', config, '-g', 'daemon off;' ], { stdio: 'inherit' });
  try {
    await waitForPort();
    await checkResponses();
    await checkDeployment();
    await checkBrowser();
  } finally {
    nginx.kill();
  }
  rmSync(temp, { recursive: true, force: true });
  console.log(failures === 0 ? 'All nginx checks passed' : `${failures} nginx check(s) failed`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
