import { useEffect } from 'react';

import { useAppStoreApi } from '../../state/react.js';
import { selectPendingPermissions } from '../../state/selectors.js';

/**
 * Toast every permission that arrives live (click jumps to the agent's chat).
 * Permissions already pending in a snapshot (page load, reconnect) stay quiet:
 * the permission card and badge already show them.
 */
export function usePermissionToasts(): void {
  const store = useAppStoreApi();
  useEffect(() => {
    let known = new Set<string>(selectPendingPermissions(store.getState()).map((p) => p.id));
    let snapshots = store.getState().hub.snapshots;
    return store.subscribe(selectPendingPermissions, (pending) => {
      const fromSnapshot = store.getState().hub.snapshots !== snapshots;
      snapshots = store.getState().hub.snapshots;
      const next = new Set<string>();
      for (const permission of pending) {
        next.add(permission.id);
        if (fromSnapshot || known.has(permission.id)) continue;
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
