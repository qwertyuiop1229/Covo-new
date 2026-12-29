import { sharedSources } from './shared-sources.mjs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import firebaseConfig from './firebase-applet-config.json';
import {pwaSecurity} from './config/pwaSecurity';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  const { projectId, appId, apiKey, authDomain } = firebaseConfig;
  return {
    build: { manifest: true },
    define: { __COVO_DB_SCOPE__: JSON.stringify([projectId,firebaseConfig.firestoreDatabaseId??'(default)']), __COVO_NAMESPACE__: JSON.stringify(projectId+'-'+(firebaseConfig.firestoreDatabaseId??'(default)')), __COVO_AUTH__: JSON.stringify({projectId, appId, apiKey, authDomain}) },
    optimizeDeps: { exclude: ['@kinsh/vodozemac-wasm'] },
    plugins: [
      sharedSources(),
      {
        name: 'zip-runner-compat',
        enforce: 'pre',
        load(id) {
          const cleanId = id.split('?')[0].replace(/\\/g, '/');
          const targetCss = path.resolve(__dirname, '../../src/index.css').replace(/\\/g, '/');
          if (cleanId === targetCss) {
            const raw = fs.readFileSync(cleanId, 'utf8');
            if (!raw.includes('@import "tailwindcss"')) {
              return `@import "tailwindcss";\n${raw}`;
            }
          }
          return null;
        },
        transformIndexHtml(html) {
          return html.replace(
            /<!-- ZIP_RUNNER_ONLY_START -->[\s\S]*?<!-- ZIP_RUNNER_ONLY_END -->/g,
            '',
          );
        },
      },
      pwaSecurity(firebaseConfig.authDomain, env.VITE_COVO_SECURITY_API_URL, env.VITE_PUSH_WORKER_URL, env.VITE_COVO_PRESENCE_DATABASE_URL),
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'icon.svg',
          'favicon.ico',
          'favicon-32x32.png',
          'favicon-48x48.png',
          'notification-badge.png',
          'covo-splash-mark.png',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'push-sw.js',
        ],
        manifest: {
          id: '/',
          name: 'Covo',
          short_name: 'Covo',
          description: 'Covo',
          lang: 'ja',
          theme_color: '#19293b',
          background_color: '#19293b',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          clientsClaim: true,
          globPatterns: ['index.html','assets/index-*.js','assets/index-*.css','assets/workbox-window*.js'],
          navigateFallbackDenylist: [/^\/(?:assets|src|sealed|_session)\//, /[?&]covo-retry=1(?:&|$)/],
          importScripts: ['/push-sw.js'],
          globIgnores: ['**/ios-startup/**', '**/PlatformConsole-*.js'],
          navigateFallback: '/index.html',
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Keep root-relative assets from the original export in every build output.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        generateBundle() {
          const assets = path.resolve(__dirname, '../../src/assets');
          for (const file of fs.readdirSync(assets, { recursive: true, withFileTypes: true })) {
            if (!file.isFile()) continue;
            const absolute = path.join(file.parentPath, file.name);
            this.emitFile({
              type: 'asset',
              fileName: 'src/assets/' + path.relative(assets, absolute).split(path.sep).join('/'),
              source: fs.readFileSync(absolute),
            });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '../..'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
