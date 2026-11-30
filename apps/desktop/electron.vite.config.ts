import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

/**
 * The renderer's Content Security Policy. Production is strict: scripts only from the app bundle,
 * media only through the authenticated `las-media:` protocol, no network access of its own
 * (every API call goes through the main process). Development adds what Vite's dev server needs:
 * the React refresh preamble (inline script) and the HMR WebSocket.
 */
export const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' las-media: data: blob:",
  "media-src 'self' las-media: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const DEV_CSP = PROD_CSP
  .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*");

function csp(): Plugin {
  return {
    name: 'las-csp',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => html.replace('%LAS_CSP%', ctx.server ? DEV_CSP : PROD_CSP),
    },
  };
}

export default defineConfig({
  main: {
    build: { outDir: 'out/main' },
  },
  preload: {
    // Sandboxed preloads must be a single CommonJS file with no external imports.
    build: { outDir: 'out/preload', externalizeDeps: false, rollupOptions: { output: { format: 'cjs' } } },
  },
  renderer: {
    root: 'src/renderer',
    build: { outDir: resolve(__dirname, 'out/renderer'), emptyOutDir: true, rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    plugins: [react(), csp()],
  },
});
