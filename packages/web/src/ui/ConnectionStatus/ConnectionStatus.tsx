import type { JSX } from 'react';

import { useAppStore } from '../../state/react.js';
import type { ConnectionStatus as Status } from '../../state/slices/hub.js';
import type { Tone } from '../shared/format.js';
import './ConnectionStatus.css';

const LABEL: Readonly<Record<Status, string>> = {
  idle: 'Not connected',
  connecting: 'Connecting',
  syncing: 'Syncing',
  open: 'Connected',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
  unauthorized: 'Unauthorized',
  protocol_mismatch: 'Version mismatch',
  fixture: 'Fixture mode',
};

const TONE: Readonly<Record<Status, Tone>> = {
  idle: 'muted',
  connecting: 'info',
  syncing: 'info',
  open: 'ok',
  reconnecting: 'warn',
  offline: 'danger',
  unauthorized: 'danger',
  protocol_mismatch: 'danger',
  fixture: 'busy',
};

export function ConnectionStatus(): JSX.Element {
  const connection = useAppStore((state) => state.hub.connection);
  const label =
    connection.status === 'reconnecting' && connection.attempt > 0
      ? `${LABEL[connection.status]} (attempt ${connection.attempt})`
      : LABEL[connection.status];
  const detail = connection.lastError;
  return (
    <div
      className={`conn conn--${TONE[connection.status]}`}
      role="status"
      aria-live="polite"
      title={detail ?? label}
      data-status={connection.status}
    >
      <span className="conn__dot" aria-hidden="true" />
      <span className="conn__label">{label}</span>
      {detail && connection.status !== 'open' ? (
        <span className="conn__detail">{detail}</span>
      ) : null}
    </div>
  );
}
