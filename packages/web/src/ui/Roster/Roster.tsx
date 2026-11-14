/**
 * Accessible twin of the world: one row per agent with status, kind, current
 * tool, usage and a chat/revive/stop/remove menu. Click selects + focuses the
 * camera; double-click (or Enter on the already-selected row, or the menu's
 * "Open chat") opens the chat.
 */
import { PLAYER_PENGUIN_COLOR, type AgentFacts, type AgentId } from '@club-agents/protocol';
import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { selectAgentFacts, selectSelectedAgentId } from '../../state/selectors.js';
import { useCommands, usePending } from '../hooks/useCommands.js';
import { kindName, LIVE, REVIVABLE, STATUS_LABEL } from '../shared/format.js';
import { PenguinAvatar } from '../shared/PenguinAvatar.js';
import { KindBadge, StatusDot, ToolChip, UsageBar } from '../shared/widgets.js';
import { useWorldApi } from '../WorldApiContext.js';
import './Roster.css';

type MenuAction = 'chat' | 'stop' | 'revive' | 'remove';
type DangerAction = Exclude<MenuAction, 'chat' | 'revive'>;

const LABEL: Readonly<Record<MenuAction, string>> = {
  chat: 'Open chat',
  stop: 'Stop',
  revive: 'Revive',
  remove: 'Remove',
};

/**
 * WAI-ARIA menu button: focus moves into the menu on open (first item, or the
 * last one on ArrowUp), ArrowUp/ArrowDown/Home/End move between items, Escape
 * and Tab close it, and focus returns to the trigger after an action. The
 * destructive confirm step is a separate `alertdialog`, not part of the menu.
 */
function RowMenu({ facts }: { facts: AgentFacts }): JSX.Element {
  const { run } = useCommands();
  const store = useAppStoreApi();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<DangerAction | null>(null);
  /** Which item gets focus when the menu opens. */
  const [initialFocus, setInitialFocus] = useState<'first' | 'last'>('first');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const stopping = usePending(`agent.stop:${facts.id}`);
  const reviving = usePending(`agent.revive:${facts.id}`);
  const removing = usePending(`agent.remove:${facts.id}`);
  const busy = stopping || reviving || removing;
  const expanded = open || confirm !== null;

  const close = (restoreFocus: boolean): void => {
    setOpen(false);
    setConfirm(null);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!expanded) return undefined;
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setConfirm(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
    };
  }, [expanded]);

  useEffect(() => {
    if (open) {
      const items = menuItems(menuRef.current);
      (initialFocus === 'last' ? items[items.length - 1] : items[0])?.focus();
    }
  }, [open, initialFocus]);

  useEffect(() => {
    // Start on the harmless choice.
    if (confirm !== null) confirmRef.current?.querySelector<HTMLElement>('button')?.focus();
  }, [confirm]);

  const actions: MenuAction[] = ['chat'];
  if (LIVE.has(facts.status)) actions.push('stop');
  if (REVIVABLE.has(facts.status)) actions.push('revive', 'remove');
  if (facts.status === 'stopping') actions.push('remove');

  const perform = (action: MenuAction): void => {
    close(true);
    if (action === 'chat') {
      store.getState().ui.openChat(facts.id);
      return;
    }
    const type =
      action === 'stop' ? 'agent.stop' : action === 'revive' ? 'agent.revive' : 'agent.remove';
    void run({ type, agentId: facts.id as AgentId }, { failure: `${LABEL[action]} failed` });
  };

  const openMenu = (focus: 'first' | 'last'): void => {
    if (busy) return;
    setConfirm(null);
    setInitialFocus(focus);
    setOpen(true);
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const items = menuItems(menuRef.current);
    const index = items.findIndex((item) => item === document.activeElement);
    let next: HTMLElement | undefined;
    switch (event.key) {
      case 'ArrowDown':
        next = items[(index + 1) % items.length];
        break;
      case 'ArrowUp':
        next = items[(index - 1 + items.length) % items.length];
        break;
      case 'Home':
        next = items[0];
        break;
      case 'End':
        next = items[items.length - 1];
        break;
      case 'Escape':
        event.preventDefault();
        close(true);
        return;
      case 'Tab':
        close(false);
        return;
      default:
        return;
    }
    event.preventDefault();
    next?.focus();
  };

  return (
    <div className="roster-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn--ghost btn--sm btn--icon roster-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${facts.displayName}`}
        // Not `disabled`: a disabled button drops keyboard focus to <body>.
        aria-disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          if (expanded) close(false);
          else openMenu('first');
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu(event.key === 'ArrowUp' ? 'last' : 'first');
          }
        }}
      >
        ⋯
      </button>
      {open ? (
        <div
          ref={menuRef}
          className="roster-menu__popup"
          role="menu"
          aria-label={`Actions for ${facts.displayName}`}
          onKeyDown={onMenuKeyDown}
        >
          {actions.map((action) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`roster-menu__item${action === 'stop' || action === 'remove' ? ' roster-menu__item--danger' : ''}`}
              onClick={() => {
                if (action === 'stop' || action === 'remove') {
                  setOpen(false);
                  setConfirm(action);
                } else perform(action);
              }}
            >
              {LABEL[action]}
            </button>
          ))}
        </div>
      ) : null}
      {confirm !== null ? (
        <div
          ref={confirmRef}
          className="roster-menu__popup roster-menu__confirm"
          role="alertdialog"
          aria-label={`${LABEL[confirm]} ${facts.displayName}?`}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close(true);
            }
          }}
        >
          <span>
            {LABEL[confirm]} {facts.displayName}?
          </span>
          <div className="roster-menu__confirm-actions">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => {
                close(true);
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
      ) : null}
    </div>
  );
}

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return menu ? Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')) : [];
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
  const openChat = (): void => {
    store.getState().ui.openChat(facts.id);
  };
  return (
    <li className={`roster-row${selected ? ' is-selected' : ''}`} data-agent-id={facts.id}>
      <button
        type="button"
        className="roster-row__main"
        aria-pressed={selected}
        aria-label={`${facts.displayName}, ${kindLabel}, ${STATUS_LABEL[facts.status]}${facts.pendingPermissionId ? ', needs permission' : ''}`}
        onClick={onSelect}
        onDoubleClick={openChat}
        onKeyDown={(event) => {
          // Keyboard twin of double-click: Enter on the selected row opens chat.
          if (event.key === 'Enter' && selected) {
            event.preventDefault();
            openChat();
          }
        }}
      >
        <PenguinAvatar className="roster-row__avatar" color={facts.color} size={30} />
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
        {facts.length > 0 ? (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => {
              store.getState().ui.setOpenPanel('spawn');
            }}
          >
            + Add
          </button>
        ) : null}
      </header>
      {facts.length === 0 ? (
        <div className="empty roster-empty">
          <PenguinAvatar color={PLAYER_PENGUIN_COLOR} size={48} />
          <p>No penguins yet.</p>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              store.getState().ui.setOpenPanel('spawn');
            }}
          >
            Add your first penguin
          </button>
        </div>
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
