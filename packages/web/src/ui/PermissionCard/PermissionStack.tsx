import type { JSX } from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { selectPendingPermissionCount, selectPendingPermissions } from '../../state/selectors.js';
import { PermissionCard } from './PermissionCard.js';

export const MAX_VISIBLE_CARDS = 3;

export interface PermissionStackProps {
  /** Forwarded to each card (tests pass 0). */
  armDelayMs?: number;
}

/** All pending permission cards, oldest in front. */
export function PermissionStack({ armDelayMs }: PermissionStackProps = {}): JSX.Element | null {
  const pending = useAppStore(selectPendingPermissions);
  if (pending.length === 0) return null;
  const visible = pending.slice(0, MAX_VISIBLE_CARDS);
  const more = pending.length - visible.length;
  return (
    <div className="perm-stack" aria-label="Permission requests">
      {more > 0 ? <div className="perm-stack__more muted">+{more} more waiting</div> : null}
      {visible
        .slice()
        .reverse()
        .map((permission, index, list) => (
          <PermissionCard
            key={permission.id}
            permission={permission}
            hotkeys={index === list.length - 1}
            {...(armDelayMs !== undefined ? { armDelayMs } : {})}
          />
        ))}
    </div>
  );
}

/** Top-bar badge with the global pending count; click jumps to the first request. */
export function PermissionBadge(): JSX.Element | null {
  const store = useAppStoreApi();
  const count = useAppStore(selectPendingPermissionCount);
  if (count === 0) return null;
  return (
    <button
      type="button"
      className="btn btn--sm perm-badge"
      aria-label={`${count} pending permission ${count === 1 ? 'request' : 'requests'}`}
      onClick={() => {
        const first = selectPendingPermissions(store.getState())[0];
        if (first) store.getState().ui.openChat(first.agentId);
      }}
    >
      <span className="perm-badge__count" aria-hidden="true">
        {count}
      </span>
      <span>permission{count === 1 ? '' : 's'}</span>
    </button>
  );
}
