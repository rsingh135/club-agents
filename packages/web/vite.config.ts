import react from '@vitejs/plugin-react';
import { defineConfig, mergeConfig } from 'vite';

import { workspaceSourceResolution } from '../../vite.shared.js';

import { thirdPartyLicenses } from './thirdPartyLicenses.js';

/** Origin the hub listens on during development (`pnpm dev`). */
export const HUB_DEV_ORIGIN = 'http://127.0.0.1:4400';
const HUB_HEADERS = { origin: HUB_DEV_ORIGIN };

export default mergeConfig(
  workspaceSourceResolution,
  defineConfig({
    plugins: [react(), thirdPartyLicenses()],
    server: {
      host: '127.0.0.1',
      proxy: {
        // The hub checks `Host` (DNS rebinding) and `Origin` against its own
        // port, so the dev proxy must present itself as the hub origin.
        '/ws': { target: HUB_DEV_ORIGIN, ws: true, changeOrigin: true, headers: HUB_HEADERS },
        '/api': { target: HUB_DEV_ORIGIN, changeOrigin: true, headers: HUB_HEADERS },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: true,
      target: 'es2022',
      // pixi's own chunk is ~590 kB minified and cannot be split further.
      chunkSizeWarningLimit: 700,
      rolldownOptions: {
        // pixi.js is ~500 kB on its own; keep it in a separate cacheable chunk.
        output: {
          codeSplitting: { groups: [{ name: 'pixi', test: /node_modules[\\/]pixi\.js[\\/]/ }] },
        },
      },
    },
  }),
);
