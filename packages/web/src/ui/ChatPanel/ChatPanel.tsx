/**
 * Transcript + prompt box for the selected agent. Messages stream in place
 * (grouped by messageId), thoughts are collapsed, tool calls render as cards,
 * and the list is windowed once it passes `WINDOW_ROWS` rows.
 */
import type { Agent, ContentBlock, Message, Turn } from '@club-agents/protocol';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
} from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { selectSelectedAgent, shallowEqual } from '../../state/selectors.js';
import { useCommands, usePending } from '../hooks/useCommands.js';
import { formatTime, kindName, PROMPTABLE, STATUS_LABEL } from '../shared/format.js';
import { KindBadge, Spinner, StatusDot } from '../shared/widgets.js';
import { ToolCallCard } from './ToolCallCard.js';
import { buildTranscript, flattenRows, type Row } from './transcript.js';
import './ChatPanel.css';

export const WINDOW_ROWS = 300;

function BlockChip({ block }: { block: ContentBlock }): JSX.Element {
  if (block.type === 'image' && block.data) {
    return (
      <img
        className="chat-msg__image"
        alt="Attached image"
        src={`data:${block.mimeType};base64,${block.data}`}
      />
    );
  }
  const label =
    block.type === 'resource_link'
      ? (block.title ?? block.name)
      : block.type === 'resource'
        ? block.resource.uri
        : block.type;
  return <span className="chip">{label}</span>;
}

function MessageView({ message }: { message: Message }): JSX.Element {
  const streaming = !message.complete;
  if (message.role === 'thought') {
    return (
      <details className="chat-thought" data-message-id={message.id}>
        <summary>Thought{streaming ? <Spinner label="thinking" /> : null}</summary>
        <pre className="chat-thought__text">{message.text}</pre>
      </details>
    );
  }
  if (message.role === 'compaction_summary') {
    return (
      <details className="chat-thought chat-thought--compaction" data-message-id={message.id}>
        <summary>Context compacted</summary>
        <pre className="chat-thought__text">{message.text}</pre>
      </details>
    );
  }
  return (
    <div
      className={`chat-msg chat-msg--${message.role}${streaming ? ' is-streaming' : ''}`}
      data-message-id={message.id}
      aria-busy={streaming}
    >
      <div className="chat-msg__text">
        {message.text}
        {streaming ? <span className="chat-msg__caret" aria-hidden="true" /> : null}
      </div>
      {message.blocks.length > 0 ? (
        <div className="chat-msg__blocks">
          {message.blocks.map((block, index) => (
            <BlockChip key={index} block={block} />
          ))}
        </div>
      ) : null}
      {message.truncated ? <div className="chat-msg__note">Message truncated</div> : null}
    </div>
  );
}

function TurnHeader({ turn, count }: { turn: Turn | null; count: number }): JSX.Element {
  if (!turn) {
    return (
      <div className="chat-turn chat-turn--orphan" role="separator">
        <span>Earlier</span>
      </div>
    );
  }
  const state =
    turn.endedAt !== null
      ? turn.stopReason === 'end_turn'
        ? 'finished'
        : (turn.stopReason ?? 'ended')
      : turn.startedAt !== null
        ? 'running'
        : 'queued';
  return (
    <div className={`chat-turn chat-turn--${state}`} role="separator" aria-label={`Turn ${state}`}>
      <span className="chat-turn__time">{formatTime(turn.startedAt ?? turn.queuedAt)}</span>
      <span className="chat-turn__state">{state}</span>
      {turn.error ? <span className="chat-turn__error">{turn.error}</span> : null}
      {count === 0 ? <span className="muted">no output</span> : null}
    </div>
  );
}

function RowView({ row }: { row: Row }): JSX.Element {
  if (row.type === 'turn') return <TurnHeader turn={row.turn} count={row.count} />;
  return row.item.kind === 'message' ? (
    <MessageView message={row.item.message} />
  ) : (
    <ToolCallCard toolCall={row.item.toolCall} />
  );
}

function PromptBox({ agent }: { agent: Agent }): JSX.Element {
  const { run } = useCommands();
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const focusNonce = useAppStore((state) => state.ui.chatFocusNonce);
  const sending = usePending(`agent.prompt:${agent.id}`);
  const cancelling = usePending(`agent.cancel:${agent.id}`);
  const canPrompt = agent.caps.prompt && PROMPTABLE.has(agent.status);
  const canCancel =
    agent.caps.cancel && agent.currentTurnId !== null && agent.status !== 'cancelling';

  useEffect(() => {
    if (focusNonce > 0) textareaRef.current?.focus();
  }, [focusNonce]);

  const submit = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || !canPrompt || sending) return;
    const result = await run(
      { type: 'agent.prompt', agentId: agent.id, blocks: [{ type: 'text', text: trimmed }] },
      { failure: 'Prompt not sent' },
    );
    if (result) setText('');
  }, [agent.id, canPrompt, run, sending, text]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  const placeholder = canPrompt
    ? agent.currentTurnId !== null
      ? 'Queue a follow-up… (Enter to send, Shift+Enter for newline)'
      : 'Ask the penguin… (Enter to send, Shift+Enter for newline)'
    : `Cannot prompt while ${STATUS_LABEL[agent.status].toLowerCase()}`;

  return (
    <form
      className="chat-prompt"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <textarea
        ref={textareaRef}
        className="textarea chat-prompt__input"
        aria-label="Prompt"
        rows={2}
        value={text}
        placeholder={placeholder}
        disabled={!canPrompt}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="chat-prompt__actions">
        {canCancel ? (
          <button
            type="button"
            className="btn btn--danger btn--sm"
            disabled={cancelling}
            onClick={() => {
              void run({ type: 'agent.cancel', agentId: agent.id }, { failure: 'Cancel failed' });
            }}
          >
            {cancelling ? 'Cancelling…' : 'Cancel turn'}
          </button>
        ) : null}
        <button
          type="submit"
          className="btn btn--primary btn--sm"
          disabled={!canPrompt || sending || text.trim().length === 0}
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
    </form>
  );
}

function Transcript({ agent }: { agent: Agent }): JSX.Element {
  const world = useAppStore((state) => state.hub.world);
  const rows = useMemo(() => flattenRows(buildTranscript(agent, world)), [agent, world]);
  const [visible, setVisible] = useState(WINDOW_ROWS);
  const hidden = Math.max(0, rows.length - visible);
  const shown = hidden > 0 ? rows.slice(hidden) : rows;

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const lastRow = rows[rows.length - 1];
  const tailKey =
    lastRow?.type === 'item' && lastRow.item.kind === 'message'
      ? `${lastRow.key}:${lastRow.item.message.text.length}`
      : (lastRow?.key ?? '');

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [tailKey, rows.length]);

  return (
    <div
      ref={scrollRef}
      className="chat-scroll"
      onScroll={(event) => {
        const el = event.currentTarget;
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {hidden > 0 ? (
        <button
          type="button"
          className="btn btn--ghost btn--sm chat-more"
          onClick={() => {
            setVisible((v) => v + WINDOW_ROWS);
          }}
        >
          Show {Math.min(hidden, WINDOW_ROWS)} earlier ({hidden} hidden)
        </button>
      ) : null}
      {rows.length === 0 ? <div className="empty">No messages yet. Say hi below.</div> : null}
      <ol
        className="chat-list"
        aria-label="Transcript"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {shown.map((row) => (
          <li key={row.key} className="chat-list__row">
            <RowView row={row} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function ModeSelect({ agent }: { agent: Agent }): JSX.Element | null {
  const { run } = useCommands();
  const pending = usePending(`agent.setMode:${agent.id}`);
  if (!agent.modes || !agent.caps.setMode) return null;
  return (
    <select
      className="select chat-mode"
      aria-label="Session mode"
      value={agent.modes.currentModeId}
      disabled={pending}
      onChange={(event) => {
        void run(
          { type: 'agent.setMode', agentId: agent.id, modeId: event.target.value },
          { failure: 'Mode change failed' },
        );
      }}
    >
      {agent.modes.availableModes.map((mode) => (
        <option key={mode.id} value={mode.id} title={mode.description}>
          {mode.name}
        </option>
      ))}
    </select>
  );
}

export function ChatPanel(): JSX.Element {
  const store = useAppStoreApi();
  const agent = useAppStore(selectSelectedAgent);
  const kinds = useAppStore((state) => state.hub.world.kinds);
  const header = useAppStore((state) => {
    const a = selectSelectedAgent(state);
    return a
      ? { name: a.displayName, status: a.status, title: a.title ?? null, kindId: a.kindId }
      : null;
  }, shallowEqual);

  if (!agent || !header) {
    return (
      <section className="chat" aria-label="Chat">
        <header className="panel-header">
          <h2>Chat</h2>
        </header>
        <div className="empty">Select a penguin in the world or the roster to chat.</div>
      </section>
    );
  }

  return (
    <section className="chat" aria-label={`Chat with ${header.name}`}>
      <header className="panel-header chat__head">
        <StatusDot status={header.status} />
        <h2>
          {header.name}
          {header.title ? <span className="chat__title"> — {header.title}</span> : null}
        </h2>
        <KindBadge name={kindName(kinds, header.kindId)} />
        <ModeSelect agent={agent} />
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => {
            store.getState().ui.togglePanel('inspector');
          }}
        >
          Inspect
        </button>
      </header>
      {agent.lastError && agent.status === 'error' ? (
        <div className="chat__error" role="alert">
          <strong>{agent.lastError.code}</strong> {agent.lastError.message}
          {agent.lastError.code === 'auth_required' ? (
            <div className="muted">Log in to the agent's CLI on this machine, then revive it.</div>
          ) : null}
        </div>
      ) : null}
      <Transcript agent={agent} />
      <PromptBox agent={agent} />
    </section>
  );
}
