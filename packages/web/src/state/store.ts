/**
 * The single zustand vanilla store (`subscribeWithSelector`), two slices:
 * `hub` (domain world + connection) and `ui`. React reads it through
 * `state/react.tsx`; `net` and the game bridge use the vanilla API.
 */
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';

import { createHubSlice, type HubSlice, type HubSliceOptions } from './slices/hub.js';
import { createUiSlice, type UiSlice, type UiSliceOptions } from './slices/ui.js';

export interface AppState {
  hub: HubSlice;
  ui: UiSlice;
}

export type CreateStoreOptions = HubSliceOptions & UiSliceOptions;

export function createAppStore(options: CreateStoreOptions = {}) {
  return createStore<AppState>()(
    subscribeWithSelector((set, get) => ({
      hub: createHubSlice(set, get, options),
      ui: createUiSlice(set, get, options),
    })),
  );
}

export type AppStore = ReturnType<typeof createAppStore>;
