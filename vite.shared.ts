import { defaultClientConditions, defaultServerConditions, type UserConfig } from 'vite';

/**
 * Export condition that maps `@club-agents/*` to `src/` instead of `dist/`.
 * Mirrors `customConditions` in tsconfig.base.json so Vite, Vitest and tsc all
 * see the same files; Node at runtime ignores it and uses `dist/`.
 */
export const SOURCE_CONDITION = '@club-agents/source';

/** Spread into every package's Vite/Vitest config (client + SSR/node environments). */
export const workspaceSourceResolution: UserConfig = {
  resolve: { conditions: [SOURCE_CONDITION, ...defaultClientConditions] },
  ssr: {
    resolve: {
      conditions: [SOURCE_CONDITION, ...defaultServerConditions],
      externalConditions: [SOURCE_CONDITION, ...defaultServerConditions],
    },
  },
};
