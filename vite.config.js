import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { APP_URL, CLIENT_ID, REDIRECT_URIS } from './src/config.js';
import { SCOPES } from './src/core/c2s.js';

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

// The OAuth client id for posting: a client ID metadata document (draft-ietf-oauth-client-id-metadata-document) that
// is also an ActivityStreams Application (FEP-d8c2). Its id must be the address it is served at.
export function clientDocument() {
  const icon = `${APP_URL}icons/icon-192.png`;
  const doc = {
    '@context': ['https://www.w3.org/ns/activitystreams', 'https://purl.archive.org/socialweb/oauth/2.0'],
    type: 'Application',
    id: CLIENT_ID,
    client_id: CLIENT_ID,
    name: 'Traversodon',
    client_name: 'Traversodon',
    summary: 'Client-driven reading of the fediverse, with Comunica. Posts, edits and deletes posts of the account that signs in.',
    url: APP_URL,
    client_uri: APP_URL,
    icon: { type: 'Image', mediaType: 'image/png', url: icon },
    logo_uri: icon,
    redirectURI: REDIRECT_URIS,
    redirect_uris: REDIRECT_URIS,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: SCOPES.join(' '),
  };
  return {
    name: 'traversodon-client-document',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'client.json', source: `${JSON.stringify(doc, null, 2)}\n` });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    nodePolyfills({ include: ['buffer', 'process', 'stream', 'events', 'util'], globals: { Buffer: true, process: true } }),
    clientDocument(),
    serviceWorker(),
  ],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { index: 'index.html', findings: 'findings.html' } },
  },
});
