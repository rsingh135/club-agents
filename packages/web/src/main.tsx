import '@fontsource-variable/fredoka';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';

import { App } from './App.js';
import { createNet } from './net/index.js';
import { installDevHooks } from './state/devHooks.js';
import {
  persistShowAllBubbles,
  readInitialSettings,
  watchReducedMotion,
} from './state/settings.js';
import { createAppStore } from './state/store.js';

// The hub serves this app under a CSP without 'unsafe-eval'; zod's JIT fast
// path probes `new Function` and the browser reports that as a violation.
z.config({ jitless: true });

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
installDevHooks(store);

createRoot(rootEl).render(
  <StrictMode>
    <App store={store} net={net} />
  </StrictMode>,
);
