import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import { createNet } from './net/index.js';
import {
  persistShowAllBubbles,
  readInitialSettings,
  watchReducedMotion,
} from './state/settings.js';
import { createAppStore, type AppStore } from './state/store.js';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('index.html is missing the #root element');
}

const store = createAppStore({
  settings: readInitialSettings({
    matchMedia: (query) => window.matchMedia(query),
    search: window.location.search,
    localStorage: window.localStorage,
  }),
});
watchReducedMotion(store);
persistShowAllBubbles(store);

const net = createNet(store);

interface WindowWithStore extends Window {
  __store?: AppStore;
}
if (store.getState().ui.settings.debug) (window as WindowWithStore).__store = store;

createRoot(rootEl).render(
  <StrictMode>
    <App store={store} net={net} />
  </StrictMode>,
);
