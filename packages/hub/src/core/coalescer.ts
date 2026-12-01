/**
 * Flood control in front of the event log (docs/DESIGN.md "Flood control").
 *
 * - `message.appended` chunks are buffered per (agent, messageId, role) and
 *   flushed after {@link COALESCE_FLUSH_MS}, once a buffer holds
 *   {@link COALESCE_FLUSH_CHARS}, or before any non-coalescable event of the
 *   same agent (so ordering relative to `message.completed`, `turn.ended`,
 *   ... is preserved).
 * - `toolCall.updated` patches for the same tool call are merged per tick
 *   (scalars overwrite, `content`/`locations` replace, `truncated` merges).
 * - `agent.usageUpdated` is last-wins per tick.
 * - Global (agent-less) events flush every buffer first.
 *
 * Buffers flush in first-arrival order, so `message.appended` for message A
 * always precedes a later-started message B of the same agent.
 */
import {
  COALESCE_FLUSH_CHARS,
  COALESCE_FLUSH_MS,
  type AgentId,
  type HubEventInput,
} from '@club-agents/protocol';

type InputOf<T extends HubEventInput['type']> = Extract<HubEventInput, { type: T }>;

type Pending =
  | { kind: 'message'; input: InputOf<'message.appended'> }
  | { kind: 'toolCall'; input: InputOf<'toolCall.updated'> }
  | { kind: 'usage'; input: InputOf<'agent.usageUpdated'> };

export type CoalescerSink = (events: HubEventInput[]) => void;

export interface CoalescerOptions {
  readonly flushMs?: number;
  readonly flushChars?: number;
}

export class Coalescer {
  private readonly sink: CoalescerSink;
  private readonly flushMs: number;
  private readonly flushChars: number;
  private readonly buffers = new Map<AgentId, Map<string, Pending>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(sink: CoalescerSink, options: CoalescerOptions = {}) {
    this.sink = sink;
    this.flushMs = options.flushMs ?? COALESCE_FLUSH_MS;
    this.flushChars = options.flushChars ?? COALESCE_FLUSH_CHARS;
  }

  /** Number of agents with buffered events (tests / metrics). */
  get pendingAgents(): number {
    return this.buffers.size;
  }

  push(input: HubEventInput): void {
    if (this.disposed) {
      this.sink([input]);
      return;
    }
    if (input.agentId === undefined) {
      this.flushAll();
      this.sink([input]);
      return;
    }
    if (input.type === 'message.appended') {
      const key = `m:${input.payload.messageId}:${input.payload.role}`;
      const agentBuffers = this.bufferFor(input.agentId);
      const existing = agentBuffers.get(key);
      if (existing?.kind === 'message') {
        existing.input = {
          ...existing.input,
          payload: {
            ...existing.input.payload,
            text: existing.input.payload.text + input.payload.text,
          },
        };
      } else {
        agentBuffers.set(key, { kind: 'message', input });
      }
      const merged = agentBuffers.get(key);
      if (merged?.kind === 'message' && merged.input.payload.text.length >= this.flushChars) {
        this.flushAgent(input.agentId);
      } else {
        this.arm();
      }
      return;
    }
    if (input.type === 'toolCall.updated') {
      const key = `t:${input.payload.toolCallId}`;
      const agentBuffers = this.bufferFor(input.agentId);
      const existing = agentBuffers.get(key);
      if (existing?.kind === 'toolCall') {
        existing.input = mergeToolCallUpdates(existing.input, input);
      } else {
        agentBuffers.set(key, { kind: 'toolCall', input });
      }
      this.arm();
      return;
    }
    if (input.type === 'agent.usageUpdated') {
      const agentBuffers = this.bufferFor(input.agentId);
      const existing = agentBuffers.get('u');
      if (existing?.kind === 'usage') existing.input = input;
      else agentBuffers.set('u', { kind: 'usage', input });
      this.arm();
      return;
    }
    this.flushAgent(input.agentId);
    this.sink([input]);
  }

  /** Flush one agent's buffers (in first-arrival order). */
  flushAgent(agentId: AgentId): void {
    const agentBuffers = this.buffers.get(agentId);
    if (agentBuffers === undefined) return;
    this.buffers.delete(agentId);
    const events = [...agentBuffers.values()].map((pending) => pending.input);
    if (this.buffers.size === 0) this.disarm();
    if (events.length > 0) this.sink(events);
  }

  flushAll(): void {
    this.disarm();
    for (const agentId of [...this.buffers.keys()]) this.flushAgent(agentId);
  }

  /** Flush everything and pass later pushes straight through. */
  dispose(): void {
    this.flushAll();
    this.disposed = true;
  }

  private bufferFor(agentId: AgentId): Map<string, Pending> {
    let agentBuffers = this.buffers.get(agentId);
    if (agentBuffers === undefined) {
      agentBuffers = new Map();
      this.buffers.set(agentId, agentBuffers);
    }
    return agentBuffers;
  }

  private arm(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushAll();
    }, this.flushMs);
  }

  private disarm(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Merge two `toolCall.updated` inputs for the same call: later scalars win, `truncated` merges. */
export function mergeToolCallUpdates(
  first: InputOf<'toolCall.updated'>,
  second: InputOf<'toolCall.updated'>,
): InputOf<'toolCall.updated'> {
  const truncated =
    first.payload.patch.truncated === undefined && second.payload.patch.truncated === undefined
      ? undefined
      : { ...first.payload.patch.truncated, ...second.payload.patch.truncated };
  const turnId = first.payload.turnId ?? second.payload.turnId;
  return {
    ...first,
    payload: {
      toolCallId: first.payload.toolCallId,
      ...(turnId !== undefined && { turnId }),
      patch: {
        ...first.payload.patch,
        ...second.payload.patch,
        ...(truncated !== undefined && { truncated }),
      },
    },
  };
}
