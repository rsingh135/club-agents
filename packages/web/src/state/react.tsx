/**
 * React binding for the vanilla store: a context so tests can inject a store,
 * and `useAppStore(selector, equality?)`. The optional equality keeps the
 * previous result when equal (what `useShallow` does), so components can
 * select small derived objects without re-rendering on every world change.
 */
import { createContext, useContext, useRef, type JSX, type ReactNode } from 'react';
import { useStore } from 'zustand';

import type { AppState, AppStore } from './store.js';

const StoreContext = createContext<AppStore | null>(null);

export function StoreProvider({
  store,
  children,
}: {
  store: AppStore;
  children: ReactNode;
}): JSX.Element {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useAppStoreApi(): AppStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useAppStoreApi: no <StoreProvider> above this component');
  return store;
}

export function useAppStore<T>(
  selector: (state: AppState) => T,
  equality?: (a: T, b: T) => boolean,
): T {
  const store = useAppStoreApi();
  const previous = useRef<{ value: T } | null>(null);
  const stable = (state: AppState): T => {
    const next = selector(state);
    const last = previous.current;
    if (equality && last && equality(last.value, next)) return last.value;
    previous.current = { value: next };
    return next;
  };
  return useStore(store, equality ? stable : selector);
}
