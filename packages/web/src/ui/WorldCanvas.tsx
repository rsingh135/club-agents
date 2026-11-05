/**
 * The ONE React component that touches the game. Mounts `createGame` into a
 * host div with a StrictMode-safe cancelled guard and builds the `GameBridge`
 * from the store (coarse, identity-stable selectors; bubble text throttled).
 */
import { useEffect, useRef, type JSX } from 'react';

import type { AgentFacts, GameApi, GameBridge } from '../game/bridge.js';
import { createGame } from '../game/Game.js';
import { MountCancelledError } from '../game/mountGuard.js';
import { setDevHookGame } from '../state/devHooks.js';
import { useAppStoreApi } from '../state/react.js';
import { createAgentFactsSelector, createBubbleTextAccessor } from '../state/selectors.js';
import type { AppStore } from '../state/store.js';
import { useSetWorldApi, type WorldApi } from './WorldApiContext.js';
import './WorldCanvas.css';

export function createGameBridge(store: AppStore): GameBridge {
  const facts = createAgentFactsSelector();
  const bubble = createBubbleTextAccessor(() => store.getState().hub.world);
  const selectFacts = (state: ReturnType<AppStore['getState']>): readonly AgentFacts[] =>
    facts(state.hub.world);
  return {
    getAgentFacts: () => selectFacts(store.getState()),
    subscribeAgentFacts: (cb) => store.subscribe(selectFacts, cb),
    getSelectedAgentId: () => store.getState().ui.selectedAgentId,
    subscribeSelection: (cb) => store.subscribe((state) => state.ui.selectedAgentId, cb),
    getSettings: () => store.getState().ui.settings,
    subscribeSettings: (cb) => store.subscribe((state) => state.ui.settings, cb),
    getBubbleText: (agentId) => bubble(agentId),
    select: (agentId) => {
      store.getState().ui.select(agentId);
    },
    openChat: (agentId) => {
      store.getState().ui.openChat(agentId);
    },
    setPlayerPos: (p) => {
      store.getState().ui.setPlayerPos(p);
    },
  };
}

export interface GameMountOptions {
  fast?: boolean;
  freeze?: boolean;
  seed?: number;
}

export function gameOptionsFromSearch(search: string): GameMountOptions {
  const params = new URLSearchParams(search);
  const options: GameMountOptions = {};
  if (params.get('fast') === '1') options.fast = true;
  if (params.get('freeze') === '1') options.freeze = true;
  const seed = params.get('seed');
  if (seed !== null && /^\d+$/.test(seed)) options.seed = Number(seed);
  return options;
}

function toWorldApi(api: GameApi): WorldApi {
  return {
    focusAgent: (agentId) => {
      api.focusAgent(agentId);
    },
    debugEntities: () => api.debug.entities(),
  };
}

export function WorldCanvas(): JSX.Element {
  const store = useAppStoreApi();
  const setWorldApi = useSetWorldApi();
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let cancelled = false;
    let api: GameApi | null = null;
    const abort = new AbortController();
    const options = gameOptionsFromSearch(window.location.search);

    createGame(host, createGameBridge(store), { ...options, signal: abort.signal })
      .then((created) => {
        if (cancelled) {
          created.destroy();
          return;
        }
        api = created;
        setWorldApi(toWorldApi(created));
        setDevHookGame(created);
      })
      .catch((error: unknown) => {
        // A cancelled mount (unmount / StrictMode) already cleaned up after itself.
        if (cancelled || error instanceof MountCancelledError) return;
        console.error('[world] failed to start', error);
        store.getState().ui.pushToast({
          level: 'error',
          title: 'World failed to start',
          detail: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      cancelled = true;
      abort.abort();
      api?.destroy();
      api = null;
      setWorldApi(null);
      setDevHookGame(null);
    };
  }, [store, setWorldApi]);

  return (
    <div ref={hostRef} className="world-canvas" aria-hidden="true" data-testid="world-canvas" />
  );
}
