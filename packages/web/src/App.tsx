/**
 * HUD shell: top bar, roster, world viewport with overlays, side panel.
 * Everything reads the store; `net` is only handed down as the command sender.
 */
import { useEffect, type JSX } from 'react';

import type { Net } from './net/index.js';
import { StoreProvider, useAppStore, useAppStoreApi } from './state/react.js';
import { selectPendingPermissions } from './state/selectors.js';
import type { AppStore } from './state/store.js';
import { ChatPanel } from './ui/ChatPanel/ChatPanel.js';
import { ConnectionStatus } from './ui/ConnectionStatus/ConnectionStatus.js';
import { Inspector } from './ui/Inspector/Inspector.js';
import { NetProvider } from './ui/NetContext.js';
import { PermissionBadge, PermissionStack } from './ui/PermissionCard/PermissionStack.js';
import { Roster } from './ui/Roster/Roster.js';
import { PenguinAvatar } from './ui/shared/PenguinAvatar.js';
import { SpawnDialog } from './ui/SpawnDialog/SpawnDialog.js';
import { Toasts } from './ui/Toasts/Toasts.js';
import { WorldApiProvider } from './ui/WorldApiContext.js';
import { WorldCanvas } from './ui/WorldCanvas.js';
import './styles/theme.css';
import './styles/app.css';

/** Toast every new pending permission (click jumps to the agent's chat). */
function usePermissionToasts(): void {
  const store = useAppStoreApi();
  useEffect(() => {
    let known = new Set<string>(selectPendingPermissions(store.getState()).map((p) => p.id));
    return store.subscribe(selectPendingPermissions, (pending) => {
      const next = new Set<string>();
      for (const permission of pending) {
        next.add(permission.id);
        if (known.has(permission.id)) continue;
        const state = store.getState();
        const agent = state.hub.world.agents[permission.agentId];
        const toolCall = state.hub.world.toolCalls[permission.toolCallId];
        state.ui.pushToast({
          level: 'warning',
          title: `${agent?.displayName ?? 'An agent'} asks permission`,
          ...(toolCall ? { detail: toolCall.title } : {}),
          agentId: permission.agentId,
        });
      }
      known = next;
    });
  }, [store]);
}

function useGlobalKeys(): void {
  const store = useAppStoreApi();
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      const panel = store.getState().ui.openPanel;
      if (panel === 'spawn' || panel === 'inspector') store.getState().ui.setOpenPanel('chat');
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [store]);
}

function Hud(): JSX.Element {
  const store = useAppStoreApi();
  const panel = useAppStore((state) => state.ui.openPanel);
  const debug = useAppStore((state) => state.ui.settings.debug);
  const emptyWorld = useAppStore(
    (state) =>
      Object.keys(state.hub.world.agents).length === 0 &&
      (state.hub.connection.status === 'open' || state.hub.connection.status === 'fixture'),
  );
  const openSpawn = (): void => {
    store.getState().ui.setOpenPanel('spawn');
  };
  usePermissionToasts();
  useGlobalKeys();
  return (
    <div className="hud">
      <header className="hud__top">
        <span className="hud__brand">
          <span className="hud__brand-mark" aria-hidden="true" />
          club-agents
        </span>
        <ConnectionStatus />
        <span className="hud__spacer" />
        <PermissionBadge />
        <button
          type="button"
          className="btn btn--sm"
          aria-pressed={panel === 'inspector'}
          onClick={() => {
            store.getState().ui.togglePanel('inspector');
          }}
        >
          Inspector
        </button>
        <button type="button" className="btn btn--primary btn--sm" onClick={openSpawn}>
          + Add penguin
        </button>
      </header>
      <aside className="hud__roster">
        <Roster />
      </aside>
      <main className="hud__world" aria-label="World">
        <WorldCanvas />
        {emptyWorld && panel !== 'spawn' ? (
          <div className="hud__welcome" role="region" aria-label="Welcome">
            <PenguinAvatar color={0x2a62c7} size={56} />
            <div className="hud__welcome-text">
              <strong>Your island is empty!</strong>
              <span>Add a penguin to put an agent to work.</span>
            </div>
            <button type="button" className="btn btn--primary" onClick={openSpawn}>
              Add a penguin
            </button>
          </div>
        ) : null}
        <div className="hud__overlay-top-right">
          <Toasts />
        </div>
        <div className="hud__overlay-bottom">
          <PermissionStack />
        </div>
      </main>
      <aside className="hud__side">{panel === 'inspector' ? <Inspector /> : <ChatPanel />}</aside>
      {panel === 'spawn' ? (
        <SpawnDialog
          onClose={() => {
            store.getState().ui.setOpenPanel('chat');
          }}
        />
      ) : null}
      {debug ? <span className="sr-only">debug mode</span> : null}
    </div>
  );
}

export function App({ store, net }: { store: AppStore; net: Net }): JSX.Element {
  return (
    <StoreProvider store={store}>
      <NetProvider commands={net.commands}>
        <WorldApiProvider>
          <Hud />
        </WorldApiProvider>
      </NetProvider>
    </StoreProvider>
  );
}
