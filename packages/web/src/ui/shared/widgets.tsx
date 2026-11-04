/** Small presentational atoms shared by the HUD panels. */
import type { AgentStatus, ToolKind } from '@club-agents/protocol';
import type { JSX } from 'react';

import { STATUS_LABEL, STATUS_TONE, TOOL_LABEL } from './format.js';
import './widgets.css';

export function StatusDot({
  status,
  label,
}: {
  status: AgentStatus;
  label?: boolean;
}): JSX.Element {
  const text = STATUS_LABEL[status];
  const busy = status === 'busy' || status === 'starting' || status === 'cancelling';
  return (
    <span className="status" title={text}>
      <span
        className={`status__dot status__dot--${STATUS_TONE[status]}${busy ? ' is-pulsing' : ''}`}
        aria-hidden="true"
      />
      {label ? (
        <span className="status__label">{text}</span>
      ) : (
        <span className="sr-only">{text}</span>
      )}
    </span>
  );
}

export function KindBadge({ name }: { name: string }): JSX.Element {
  return (
    <span className="chip kind-badge" title={`Agent kind: ${name}`}>
      {name}
    </span>
  );
}

export function ToolChip({ kind, status }: { kind: ToolKind; status?: string }): JSX.Element {
  return (
    <span className={`chip tool-chip tool-chip--${kind}`} title={`Tool: ${kind}`}>
      <span className="tool-chip__glyph" aria-hidden="true" />
      {TOOL_LABEL[kind]}
      {status ? <span className="sr-only"> ({status})</span> : null}
    </span>
  );
}

export function UsageBar({ pct, compact }: { pct: number; compact?: boolean }): JSX.Element {
  const tone = pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok';
  return (
    <div
      className={`usage${compact ? ' usage--compact' : ''}`}
      role="meter"
      aria-label="Context window used"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={`${pct}% of context used`}
      title={`${pct}% of context used`}
    >
      <div className={`usage__fill usage__fill--${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Spinner({ label }: { label: string }): JSX.Element {
  return (
    <span className="spinner" role="status" aria-live="polite">
      <span className="spinner__box" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}
