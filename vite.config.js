import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

// Writes sw.js with the app shell to keep: the built pages and files, the manifest and the icons. Its version changes
// with any of them, so browsers install the new shell after each deploy.
export function serviceWorker({ publicDir = 'public' } = {}) {
  return {
    name: 'traversodon-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const built = Object.values(bundle).filter(f => !f.fileName.endsWith('.map'));
      const own = ['manifest.webmanifest', ...readdirSync(`${publicDir}/icons`).map(f => `icons/${f}`)];
      const files = [...built.map(f => (f.fileName === 'index.html' ? './' : f.fileName)), ...own].sort();
      const hash = createHash('sha256');
      for (const f of built) hash.update(f.fileName).update(f.type === 'chunk' ? f.code : f.source);
      for (const f of own) hash.update(f).update(readFileSync(`${publicDir}/${f}`));
      const source = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8')
        .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('__FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    nodePolyfills({ include: ['buffer', 'process', 'stream', 'events', 'util'], globals: { Buffer: true, process: true } }),
    serviceWorker(),
  ],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { index: 'index.html', findings: 'findings.html' } },
  },
});
