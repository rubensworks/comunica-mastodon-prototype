import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { routeOf } from '../src/app/cards.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGES = 'https://rubensworks.github.io/comunica-mastodon-prototype/';
const manifest = JSON.parse(readFileSync(join(ROOT, 'public/manifest.webmanifest'), 'utf8'));
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const pngSize = file => {
  const b = readFileSync(join(ROOT, 'public', file));
  assert.equal(b.toString('latin1', 1, 4), 'PNG', file);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

test('the manifest opens the app full screen, within the Pages folder and wherever else it is served', () => {
  const base = new URL('manifest.webmanifest', PAGES);
  assert.equal(manifest.display, 'standalone');
  assert.equal(new URL(manifest.scope, base).href, PAGES);
  assert.equal(new URL(manifest.id, base).href, PAGES);
  const start = new URL(manifest.start_url, base);
  assert.ok(start.href.startsWith(PAGES));
  assert.ok(start.searchParams.has('launch'), 'a launch is told apart from a visit');
  assert.equal(routeOf(start.searchParams), null, 'and opens no view by itself');
  assert.deepEqual(routeOf(new URL(manifest.shortcuts[0].url, base).searchParams), { kind: 'home', url: 'local', extra: {} });
});

test('the icons exist at the sizes they claim, one of them maskable', () => {
  for (const icon of manifest.icons) {
    if (icon.type === 'image/png') assert.equal(pngSize(icon.src), icon.sizes, icon.src);
    else assert.match(readFileSync(join(ROOT, 'public', icon.src), 'utf8'), /^<svg /);
  }
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable' && i.sizes === '512x512'));
  assert.equal(pngSize('icons/apple-touch-icon.png'), '180x180');
});

test('the page names the manifest and the iOS home screen details', () => {
  const tag = (name, attr, value) => new RegExp(`<${name} [^>]*${attr}="${value}"[^>]*>`).test(html);
  assert.ok(tag('link', 'rel', 'manifest') && html.includes('href="/manifest.webmanifest"'));
  assert.ok(tag('link', 'rel', 'apple-touch-icon') && html.includes('href="/icons/apple-touch-icon.png"'));
  assert.match(html, /name="viewport" content="[^"]*viewport-fit=cover/, 'the safe-area insets apply');
  assert.ok(tag('meta', 'name', 'apple-mobile-web-app-title'));
  assert.match(html, /name="apple-mobile-web-app-status-bar-style" content="black-translucent"/);
});

test('the build keeps every built file in the service worker shell, except data', async () => {
  const out = mkdtempSync(join(tmpdir(), 'traversodon-build-'));
  try {
    await build({ root: ROOT, logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
    const sw = readFileSync(join(out, 'sw.js'), 'utf8');
    const files = new Set(JSON.parse(sw.match(/const FILES = (\[.*\]);/)[1]));
    const built = readdirSync(out, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
      .map(e => join(e.parentPath, e.name).slice(out.length + 1).replaceAll('\\', '/'))
      .filter(f => f !== 'sw.js' && !f.startsWith('data/') && !f.endsWith('.map'))
      .map(f => (f === 'index.html' ? './' : f));
    assert.deepEqual([...files].sort(), built.sort());
    const index = readFileSync(join(out, 'index.html'), 'utf8');
    assert.ok(index.includes('href="./manifest.webmanifest"'), 'relative to the page, as the Pages folder needs');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
