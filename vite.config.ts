/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: [
      // Monaco bundles its own DOMPurify; use the npm one, which
      // package.json's overrides keep patched.
      { find: './dompurify/dompurify.js', replacement: 'dompurify' },
    ],
  },
  server: {
    port: 3000,
    proxy: {
      '/api/v2': {
        target: 'http://host.docker.internal:5000',
        changeOrigin: true,
      },
      '/api': {
        target: 'http://host.docker.internal:80',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'build',
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './vitest.setup.mjs',
  },
});
