import { defineConfig } from 'vitest/config';

/**
 * Standalone vitest config for the sprite generator (Node, no jsdom).
 * Run from packages/web: `vitest run --config tools/sprites/vitest.config.ts`.
 */
export default defineConfig({
  test: {
    root: import.meta.dirname,
    environment: 'node',
    include: ['**/*.test.ts'],
  },
});
