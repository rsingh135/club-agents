/**
 * `window.__clubAgents`: the store and the running game, exposed for the
 * Playwright specs and for poking at the app from the console. Installed in
 * dev builds, `vite build --mode e2e` builds and whenever `?debug=1` is set;
 * a production build with debug off never touches `window`.
 */
import type { Settings } from './slices/ui.js';
import type { AppStore } from './store.js';

export interface DebugEntity {
  agentId: string;
  x: number;
  y: number;
  zone: string;
  anim: string;
}

/** Structural view of `GameApi` (state may not import game/). */
export interface DebugGameHook {
  focusAgent(agentId: string): void;
  debug: { entities(): DebugEntity[] };
}

export interface ClubAgentsHooks {
  store: AppStore;
  /** Set by WorldCanvas once the Pixi world is mounted; null before and after. */
  game: DebugGameHook | null;
}

export const DEV_HOOKS_KEY = '__clubAgents';

interface WindowWithHooks extends Window {
  [DEV_HOOKS_KEY]?: ClubAgentsHooks;
}

export const devHooksEnabled = (settings: Pick<Settings, 'debug'>): boolean =>
  import.meta.env.DEV || import.meta.env.MODE === 'e2e' || settings.debug;

/** Idempotent: a second call replaces the store and clears any stale game. */
export function installDevHooks(store: AppStore, target: Window = window): ClubAgentsHooks | null {
  if (!devHooksEnabled(store.getState().ui.settings)) return null;
  const hooks: ClubAgentsHooks = { store, game: null };
  (target as WindowWithHooks)[DEV_HOOKS_KEY] = hooks;
  return hooks;
}

/** No-op when the hooks are not installed (production). */
export function setDevHookGame(game: DebugGameHook | null, target: Window = window): void {
  const hooks = (target as WindowWithHooks)[DEV_HOOKS_KEY];
  if (hooks) hooks.game = game;
}

export function readDevHooks(target: Window = window): ClubAgentsHooks | null {
  return (target as WindowWithHooks)[DEV_HOOKS_KEY] ?? null;
}
