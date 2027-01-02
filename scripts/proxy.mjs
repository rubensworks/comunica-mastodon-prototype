#!/usr/bin/env node
// Local CORS proxy (the same handler as the hosted Worker) plus a static server for dist/.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createProxy } from '../proxy/handler.js';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

const handle = createProxy({
  allowedOrigins: [
    'https://traversodon.rubensworks.net', 'https://rubensworks.github.io',
    `http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`,
    'http://localhost:5173', 'http://localhost:4173',
    ...(process.env.XRAY_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
  ],
  allowLocal: process.env.XRAY_PROXY_ALLOW_LOCAL === '1',
  userAgent: process.env.XRAY_USER_AGENT ?? 'comunica-mastodon-prototype/0.1 (local proxy)',
});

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

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://localhost:${PORT}`);
  if (!pathname.startsWith('/proxy')) return serveStatic(res, pathname);
  const response = await handle(new Request(`http://localhost:${PORT}${req.url}`, { method: req.method, headers: req.headers }))
    .catch(error => new Response(`Proxy error: ${error.message}`, { status: 502 }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return res.end();
  // An upstream that stalls mid-body must only end this response, not the whole proxy.
  Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Traversodon proxy on http://localhost:${PORT}/proxy?url=`);
  console.log(`App (after npm run build): http://localhost:${PORT}/`);
});
