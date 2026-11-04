import react from '@vitejs/plugin-react';
import { defineConfig, mergeConfig } from 'vite';

import { workspaceSourceResolution } from '../../vite.shared.js';

/** Origin the hub listens on during development (`pnpm dev`). */
export const HUB_DEV_ORIGIN = 'http://127.0.0.1:4400';

export default mergeConfig(
  workspaceSourceResolution,
  defineConfig({
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      proxy: {
        '/ws': { target: HUB_DEV_ORIGIN, ws: true },
        '/api': { target: HUB_DEV_ORIGIN },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: true,
      target: 'es2022',
    },
  }),
);
