/**
 * Debug panel: raw hub events (ring of 500 while open), the selected agent's
 * plan/usage/caps, agent logs (`agent.getLogs`) and the sim's entity table.
 */
import type { Agent, HubEvent } from '@club-agents/protocol';
import { memo, useEffect, useMemo, useState, type JSX } from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { selectSelectedAgent } from '../../state/selectors.js';
import { useCommands, usePending } from '../hooks/useCommands.js';
import { formatTime, formatTokens, shortId, stringifyJson } from '../shared/format.js';
import { UsageBar } from '../shared/widgets.js';
import { useWorldApi, type DebugEntity } from '../WorldApiContext.js';
import './Inspector.css';

type Tab = 'events' | 'agent' | 'logs' | 'sim';
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'events', label: 'Events' },
  { id: 'agent', label: 'Agent' },
  { id: 'logs', label: 'Logs' },
  { id: 'sim', label: 'Sim' },
];

/**
 * One event. Memoised (events are immutable, so identity is enough) and the
 * payload is only stringified once the row is opened: with 500 rows and events
 * streaming every frame, eager `JSON.stringify` of every payload is real work.
 */
const EventRow = memo(function EventRow({ event }: { event: HubEvent }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="insp-event"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
    >
      <summary>
        <span className="insp-event__seq">#{event.seq}</span>
        <span className="insp-event__type">{event.type}</span>
        {event.agentId !== undefined ? (
          <span className="muted">{shortId(event.agentId)}</span>
        ) : null}
        <span className="insp-event__ts muted">{formatTime(event.ts)}</span>
      </summary>
      {open ? <pre>{stringifyJson(event.payload)}</pre> : null}
    </details>
  );
});

function EventsTab(): JSX.Element {
  const ring = useAppStore((state) => state.ui.eventRing);
  const store = useAppStoreApi();
  const newestFirst = useMemo(() => [...ring].reverse(), [ring]);
  return (
    <div className="insp-tab">
      <div className="insp-toolbar">
        <span className="muted">{ring.length} events (newest first, last 500)</span>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => {
            store.getState().ui.clearEventRing();
          }}
        >
          Clear
        </button>
      </div>
      {newestFirst.length === 0 ? (
        <div className="empty">Events arrive here while the inspector is open.</div>
      ) : null}
      <div className="insp-events">
        {newestFirst.map((event) => (
          <EventRow key={event.seq} event={event} />
        ))}
      </div>
    </div>
  );
}

function AgentTab(): JSX.Element {
  const agent = useAppStore(selectSelectedAgent);
  const settings = useAppStore((state) => state.ui.settings);
  const store = useAppStoreApi();
  if (!agent) return <div className="empty">Select an agent to inspect.</div>;
  const usage = agent.usage;
  const pct = usage && usage.size > 0 ? Math.round((usage.used / usage.size) * 100) : null;
  return (
    <div className="insp-tab insp-agent">
      <dl className="insp-dl">
        <dt>Id</dt>
        <dd>
          <code>{agent.id}</code>
        </dd>
        <dt>Session</dt>
        <dd>
          <code>{agent.sessionId ?? '—'}</code>
        </dd>
        <dt>cwd</dt>
        <dd>
          <code>{agent.cwd}</code>
        </dd>
        <dt>Status</dt>
        <dd>
          {agent.status} since {formatTime(agent.statusSince)}
        </dd>
        <dt>Caps</dt>
        <dd>
          {Object.entries(agent.caps)
            .filter(([, on]) => on)
            .map(([cap]) => cap)
            .join(', ') || 'none'}
        </dd>
        {agent.pid !== undefined ? (
          <>
            <dt>pid</dt>
            <dd>{agent.pid}</dd>
          </>
        ) : null}
        <dt>Restarts</dt>
        <dd>{agent.restartCount}</dd>
        {agent.lastError ? (
          <>
            <dt>Last error</dt>
            <dd className="insp-error">
              {agent.lastError.code}: {agent.lastError.message}
            </dd>
          </>
        ) : null}
      </dl>

      <h3 className="insp-h">Usage</h3>
      {usage ? (
        <div className="insp-usage">
          <UsageBar pct={pct ?? 0} />
          <span>
            {formatTokens(usage.used)} / {formatTokens(usage.size)} tokens
            {usage.cost ? ` · ${usage.cost.amount.toFixed(2)} ${usage.cost.currency}` : ''}
          </span>
        </div>
      ) : (
        <p className="muted">No usage reported.</p>
      )}

      <h3 className="insp-h">Plan ({agent.plan.length})</h3>
      {agent.plan.length === 0 ? (
        <p className="muted">No plan.</p>
      ) : (
        <ol className="insp-plan">
          {agent.plan.map((entry, index) => (
            <li key={index} className={`insp-plan__item insp-plan__item--${entry.status}`}>
              <span className="insp-plan__mark" aria-hidden="true">
                {entry.status === 'completed' ? '■' : entry.status === 'in_progress' ? '▶' : '□'}
              </span>
              <span className="sr-only">{entry.status}: </span>
              {entry.content}
              <span className="chip">{entry.priority}</span>
            </li>
          ))}
        </ol>
      )}

      {agent.commands.length > 0 ? (
        <>
          <h3 className="insp-h">Commands</h3>
          <ul className="insp-commands">
            {agent.commands.map((command) => (
              <li key={command.name}>
                <code>/{command.name}</code> <span className="muted">{command.description}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <h3 className="insp-h">Settings</h3>
      <label className="insp-setting">
        <input
          type="checkbox"
          checked={settings.showAllBubbles}
          onChange={(event) => {
            store.getState().ui.updateSettings({ showAllBubbles: event.target.checked });
          }}
        />
        Show speech bubbles for every penguin
      </label>
      <p className="muted">
        Reduced motion: {settings.reducedMotion ? 'on (OS)' : 'off'} · Debug:{' '}
        {settings.debug ? 'on' : 'off'}
      </p>
    </div>
  );
}

function LogsTab(): JSX.Element {
  const agent = useAppStore(selectSelectedAgent);
  if (!agent) return <div className="empty">Select an agent to read its logs.</div>;
  // Keyed on the agent: switching agents starts from a clean slate, and a
  // fetch still in flight for the previous agent lands on an unmounted view.
  return <AgentLogs key={agent.id} agent={agent} />;
}

function AgentLogs({ agent }: { agent: Agent }): JSX.Element {
  const { run } = useCommands();
  const store = useAppStoreApi();
  const [lines, setLines] = useState<string[] | null>(null);
  const pending = usePending(`agent.getLogs:${agent.id}`);
  return (
    <div className="insp-tab">
      <div className="insp-toolbar">
        <span className="muted">stderr tail for {agent.displayName}</span>
        <button
          type="button"
          className="btn btn--sm"
          disabled={pending}
          onClick={() => {
            void run(
              { type: 'agent.getLogs', agentId: agent.id, lines: 200 },
              { failure: 'Could not fetch logs' },
            ).then((result) => {
              // Belt and braces next to the key: never show another agent's lines.
              if (result && store.getState().ui.selectedAgentId === agent.id) {
                setLines(result.lines);
              }
            });
          }}
        >
          {pending ? 'Fetching…' : 'Fetch logs'}
        </button>
      </div>
      {lines === null ? (
        <div className="empty">Press “Fetch logs”.</div>
      ) : lines.length === 0 ? (
        <div className="empty">No log lines.</div>
      ) : (
        <pre className="insp-logs">{lines.join('\n')}</pre>
      )}
    </div>
  );
}

function SimTab(): JSX.Element {
  const world = useWorldApi();
  const playerPos = useAppStore((state) => state.ui.playerPos);
  const [entities, setEntities] = useState<DebugEntity[]>([]);
  useEffect(() => {
    if (!world) return undefined;
    const tick = (): void => {
      setEntities(world.debugEntities());
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => {
      clearInterval(timer);
    };
  }, [world]);
  return (
    <div className="insp-tab">
      <p className="muted">
        Player at {Math.round(playerPos.x)}, {Math.round(playerPos.y)} · {entities.length} entities
      </p>
      {!world ? <div className="empty">The world has not mounted yet.</div> : null}
      {entities.length > 0 ? (
        <table className="insp-table">
          <thead>
            <tr>
              <th>Entity</th>
              <th>x</th>
              <th>y</th>
              <th>Zone</th>
              <th>Anim</th>
            </tr>
          </thead>
          <tbody>
            {entities.map((entity) => (
              <tr key={entity.agentId}>
                <td>
                  <code>{shortId(entity.agentId, 8)}</code>
                </td>
                <td>{Math.round(entity.x)}</td>
                <td>{Math.round(entity.y)}</td>
                <td>{entity.zone}</td>
                <td>{entity.anim}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

export function Inspector(): JSX.Element {
  const store = useAppStoreApi();
  const [tab, setTab] = useState<Tab>('events');
  return (
    <section className="insp" aria-label="Inspector">
      <header className="panel-header">
        <h2>Inspector</h2>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => {
            store.getState().ui.setOpenPanel('chat');
          }}
        >
          Back to chat
        </button>
      </header>
      <div className="insp-tabs" role="tablist" aria-label="Inspector sections">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`insp-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`insp-panel-${item.id}`}
            className={`insp-tabs__tab${tab === item.id ? ' is-active' : ''}`}
            onClick={() => {
              setTab(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        className="insp-body"
        role="tabpanel"
        id={`insp-panel-${tab}`}
        aria-labelledby={`insp-tab-${tab}`}
      >
        {tab === 'events' ? (
          <EventsTab />
        ) : tab === 'agent' ? (
          <AgentTab />
        ) : tab === 'logs' ? (
          <LogsTab />
        ) : (
          <SimTab />
        )}
      </div>
    </section>
  );
}
