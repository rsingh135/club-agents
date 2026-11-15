import { describe, expect, it } from 'vitest';

import {
  DEV_HOOKS_KEY,
  devHooksEnabled,
  installDevHooks,
  readDevHooks,
  setDevHookGame,
} from './devHooks.js';
import { createAppStore } from './store.js';

const fakeWindow = (): Window => ({}) as Window;

describe('devHooks', () => {
  it('is enabled in vitest (a dev build) regardless of the debug setting', () => {
    expect(devHooksEnabled({ debug: false })).toBe(true);
    expect(devHooksEnabled({ debug: true })).toBe(true);
  });

  it('installs the store and lets the world register its game later', () => {
    const store = createAppStore();
    const target = fakeWindow();
    const hooks = installDevHooks(store, target);
    expect(hooks).not.toBeNull();
    expect(readDevHooks(target)?.store).toBe(store);
    expect(readDevHooks(target)?.game).toBeNull();

    const game = { focusAgent: () => undefined, debug: { entities: () => [] } };
    setDevHookGame(game, target);
    expect(readDevHooks(target)?.game).toBe(game);
    setDevHookGame(null, target);
    expect(readDevHooks(target)?.game).toBeNull();
  });

  it('ignores a game registration when nothing is installed', () => {
    const target = fakeWindow();
    setDevHookGame({ focusAgent: () => undefined, debug: { entities: () => [] } }, target);
    expect(readDevHooks(target)).toBeNull();
    expect(Object.hasOwn(target, DEV_HOOKS_KEY)).toBe(false);
  });
});
