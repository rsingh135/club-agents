import type { CreateGame } from './bridge.js';

/**
 * Scaffold stub so the HUD can mount a `WorldCanvas` today.
 * The web-game agent replaces this with the real PixiJS `Game`.
 */
export const createGame: CreateGame = (_host, _bridge) =>
  Promise.resolve({
    destroy() {
      /* no-op */
    },
    focusAgent() {
      /* no-op */
    },
    worldToScreen(p) {
      return p;
    },
    debug: { entities: () => [] },
  });
