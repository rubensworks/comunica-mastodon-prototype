import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  base: './',
  plugins: [nodePolyfills({ include: ['buffer', 'process', 'stream', 'events', 'util'], globals: { Buffer: true, process: true } })],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { index: 'index.html', findings: 'findings.html' } },
  },
});
