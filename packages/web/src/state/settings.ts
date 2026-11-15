/**
 * Initial UI settings from the environment (media query, URL, localStorage)
 * and a watcher that keeps `reducedMotion` in sync with the OS setting.
 */
import type { Settings } from './slices/ui.js';
import type { AppStore } from './store.js';

export const SHOW_ALL_BUBBLES_KEY = 'club-agents.showAllBubbles';
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export interface SettingsEnv {
  readonly matchMedia?: (query: string) => Pick<MediaQueryList, 'matches'>;
  readonly search?: string;
  readonly localStorage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export function readInitialSettings(env: SettingsEnv = {}): Settings {
  const params = new URLSearchParams(env.search ?? '');
  let showAllBubbles = false;
  try {
    showAllBubbles = env.localStorage?.getItem(SHOW_ALL_BUBBLES_KEY) === '1';
  } catch {
    /* storage blocked */
  }
  return {
    reducedMotion: env.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false,
    showAllBubbles,
    debug: params.has('debug') && params.get('debug') !== '0',
  };
}

/** Mirror the OS reduced-motion preference into the store. Returns a disposer. */
export function watchReducedMotion(
  store: AppStore,
  matchMedia: (query: string) => MediaQueryList = (query) => window.matchMedia(query),
): () => void {
  const query = matchMedia(REDUCED_MOTION_QUERY);
  const apply = (): void => {
    store.getState().ui.updateSettings({ reducedMotion: query.matches });
  };
  apply();
  query.addEventListener('change', apply);
  return () => {
    query.removeEventListener('change', apply);
  };
}

/** Persist the user's bubble preference whenever it changes. Returns a disposer. */
export function persistShowAllBubbles(
  store: AppStore,
  storage: Pick<Storage, 'setItem'> | null = localStorage,
): () => void {
  return store.subscribe(
    (state) => state.ui.settings.showAllBubbles,
    (value) => {
      try {
        storage?.setItem(SHOW_ALL_BUBBLES_KEY, value ? '1' : '0');
      } catch {
        /* storage blocked */
      }
    },
  );
}
