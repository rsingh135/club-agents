import { defineConfig, mergeConfig } from 'vitest/config';

import { workspaceSourceResolution } from '../../vite.shared.js';

export default mergeConfig(
  workspaceSourceResolution,
  defineConfig({
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      passWithNoTests: true,
      testTimeout: 15_000,
    },
  }),
);
