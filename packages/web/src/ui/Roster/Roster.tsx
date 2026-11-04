/**
 * Accessible twin of the world: one row per agent with status, kind, current
 * tool, usage and a revive/stop/remove menu. Click selects + focuses the camera.
 */
import type { AgentFacts } from '@club-agents/protocol';
import { useEffect, useRef, useState, type JSX } from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { selectAgentFacts, selectSelectedAgentId } from '../../state/selectors.js';
import { useCommands, usePending } from '../hooks/useCommands.js';
import { kindName, LIVE, REVIVABLE, STATUS_LABEL } from '../shared/format.js';
import { KindBadge, StatusDot, ToolChip, UsageBar } from '../shared/widgets.js';
import { useWorldApi } from '../WorldApiContext.js';
import './Roster.css';

type MenuAction = 'stop' | 'revive' | 'remove';

function RowMenu({ facts }: { facts: AgentFacts }): JSX.Element | null {
  const { run } = useCommands();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<MenuAction | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stopping = usePending(`agent.stop:${facts.id}`);
  const reviving = usePending(`agent.revive:${facts.id}`);
  const removing = usePending(`agent.remove:${facts.id}`);
  const busy = stopping || reviving || removing;

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setConfirm(null);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
        setConfirm(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const actions: MenuAction[] = [];
  if (LIVE.has(facts.status)) actions.push('stop');
  if (REVIVABLE.has(facts.status)) actions.push('revive', 'remove');
  if (facts.status === 'stopping') actions.push('remove');
  if (actions.length === 0) return null;

  const perform = (action: MenuAction): void => {
    setOpen(false);
    setConfirm(null);
    const type =
      action === 'stop' ? 'agent.stop' : action === 'revive' ? 'agent.revive' : 'agent.remove';
    void run({ type, agentId: facts.id as never }, { failure: `${action} failed` });
  };
  const LABEL: Record<MenuAction, string> = { stop: 'Stop', revive: 'Revive', remove: 'Remove' };

  return (
    <div className="roster-menu" ref={rootRef}>
      <button
        type="button"
        className="btn btn--ghost btn--sm btn--icon roster-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${facts.displayName}`}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((v) => !v);
          setConfirm(null);
        }}
      >
        ⋯
      </button>
      {open ? (
        <div
          className="roster-menu__popup"
          role="menu"
          aria-label={`Actions for ${facts.displayName}`}
        >
          {confirm ? (
            <div className="roster-menu__confirm">
              <span>
                {LABEL[confirm]} {facts.displayName}?
              </span>
              <div className="roster-menu__confirm-actions">
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => {
                    setConfirm(null);
                  }}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--danger"
                  onClick={() => {
                    perform(confirm);
                  }}
                >
                  Confirm
                </button>
              </div>
            </div>
          ) : (
            actions.map((action) => (
              <button
                key={action}
                type="button"
                role="menuitem"
                className={`roster-menu__item${action === 'revive' ? '' : ' roster-menu__item--danger'}`}
                onClick={() => {
                  if (action === 'revive') perform(action);
                  else setConfirm(action);
                }}
              >
                {LABEL[action]}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

function RosterRow({
  facts,
  kindLabel,
  selected,
}: {
  facts: AgentFacts;
  kindLabel: string;
  selected: boolean;
}): JSX.Element {
  const store = useAppStoreApi();
  const world = useWorldApi();
  const onSelect = (): void => {
    store.getState().ui.select(facts.id);
    world?.focusAgent(facts.id);
  };
  return (
    <li className={`roster-row${selected ? ' is-selected' : ''}`} data-agent-id={facts.id}>
      <button
        type="button"
        className="roster-row__main"
        aria-pressed={selected}
        aria-label={`${facts.displayName}, ${kindLabel}, ${STATUS_LABEL[facts.status]}${facts.pendingPermissionId ? ', needs permission' : ''}`}
        onClick={onSelect}
        onDoubleClick={() => {
          store.getState().ui.openChat(facts.id);
        }}
      >
        <span
          className="roster-row__swatch"
          style={{ background: `#${facts.color.toString(16).padStart(6, '0')}` }}
          aria-hidden="true"
        />
        <span className="roster-row__lines">
          <span className="roster-row__line1">
            <StatusDot status={facts.status} />
            <span className="roster-row__name">{facts.displayName}</span>
            {facts.pendingPermissionId ? (
              <span className="roster-row__bang" title="Needs permission" aria-hidden="true">
                !
              </span>
            ) : null}
          </span>
          <span className="roster-row__line2">
            <KindBadge name={kindLabel} />
            {facts.activeToolKind ? (
              <ToolChip kind={facts.activeToolKind} />
            ) : (
              <span className="muted roster-row__status">{STATUS_LABEL[facts.status]}</span>
            )}
            {facts.hasPlan ? (
              <span className="chip" title="Plan progress">
                {facts.planDone}/{facts.planTotal}
              </span>
            ) : null}
          </span>
          {facts.usagePct !== null ? <UsageBar pct={facts.usagePct} compact /> : null}
        </span>
      </button>
      <RowMenu facts={facts} />
    </li>
  );
}

export function Roster(): JSX.Element {
  const store = useAppStoreApi();
  const facts = useAppStore(selectAgentFacts);
  const selectedId = useAppStore(selectSelectedAgentId);
  const kinds = useAppStore((state) => state.hub.world.kinds);
  return (
    <section className="roster" aria-label="Penguins">
      <header className="panel-header">
        <h2>Penguins ({facts.length})</h2>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          onClick={() => {
            store.getState().ui.setOpenPanel('spawn');
          }}
        >
          + Spawn
        </button>
      </header>
      {facts.length === 0 ? (
        <div className="empty">No penguins yet. Spawn one to get started.</div>
      ) : (
        <ul className="roster-list">
          {facts.map((item) => (
            <RosterRow
              key={item.id}
              facts={item}
              kindLabel={kindName(kinds, item.kindId)}
              selected={item.id === selectedId}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
