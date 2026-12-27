#!/usr/bin/env node
// Local CORS proxy for ActivityPub GETs, and a static server for dist/.
// Browsers can't read Mastodon's ActivityPub documents cross-origin, so live mode needs this.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 8787);
const USER_AGENT = process.env.XRAY_USER_AGENT ?? 'comunica-mastodon-prototype/0.1 (local proxy)';
const ALLOWED_ORIGINS = new Set([
  'https://rubensworks.github.io',
  `http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`,
  'http://localhost:5173', 'http://localhost:4173',
  ...(process.env.XRAY_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
]);
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const ALLOW_LOCAL = process.env.XRAY_PROXY_ALLOW_LOCAL === '1';
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|0\.)/;

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-headers', 'accept, content-type');
    res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
    res.setHeader('access-control-allow-private-network', 'true');
  }
}

async function proxy(req, res, target) {
  let url;
  try {
    url = new URL(target);
  } catch {
    return send(res, 400, 'Bad url');
  }
  if (!ALLOW_LOCAL && (url.protocol !== 'https:' || PRIVATE_HOST.test(url.hostname))) return send(res, 400, 'Only public https URLs');
  try {
    const upstream = await fetch(url, {
      headers: { accept: req.headers.accept ?? 'application/activity+json', 'user-agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    res.statusCode = upstream.status;
    for (const h of ['content-type', 'link', 'cache-control']) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (e) {
    send(res, 504, `Upstream failed: ${e.name}`);
  }
}

async function serveStatic(res, path) {
  const file = normalize(join(DIST, path === '/' ? 'index.html' : decodeURIComponent(path)));
  if (!file.startsWith(DIST)) return send(res, 403, 'Forbidden');
  try {
    const body = await readFile(file);
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
    res.end(body);
  } catch {
    send(res, 404, 'Not found (run npm run build first to serve the app)');
  }
}

function send(res, status, text) {
  res.statusCode = status;
  res.setHeader('content-type', 'text/plain');
  res.end(text);
}

createServer((req, res) => {
  cors(req, res);
  const { pathname, searchParams } = new URL(req.url, `http://localhost:${PORT}`);
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (req.method !== 'GET') return send(res, 405, 'Only GET');
  if (pathname === '/proxy/health') return send(res, 200, 'ok');
  if (pathname === '/proxy') return proxy(req, res, searchParams.get('url'));
  return serveStatic(res, pathname);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Thread X-ray proxy on http://localhost:${PORT}/proxy?url=`);
  console.log(`App (after npm run build): http://localhost:${PORT}/`);
});
