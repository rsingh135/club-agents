/**
 * `InMemoryAdapter` (alias `FakeAdapter`): a scriptable `AgentAdapter` for
 * tests of the manager, the hub and the web client. No processes; every
 * handle is driven from the test through its `InMemoryHandle`.
 *
 * ```ts
 * const adapter = new InMemoryAdapter();
 * // ... wire into AgentManager / Hub ...
 * const handle = adapter.latest();          // after spawn
 * handle.say('msg_...', 'hello');           // streams message.appended
 * const pm = handle.requestPermission('call_1');
 * handle.endTurn('end_turn');
 * ```
 */
import {
  newId,
  toolCallId,
  type AdapterId,
  type AgentCaps,
  type AgentId,
  type ContentBlock,
  type MessageId,
  type MessageRole,
  type PermissionCancelReason,
  type PermissionDecision,
  type PermissionId,
  type PermissionOption,
  type SessionModes,
  type StopReason,
  type ToolCallId,
  type ToolCallPatch,
  type ToolCallUpsert,
  type ToolKind,
  type TurnId,
} from '@club-agents/protocol';

import type {
  AdapterSink,
  AgentAdapter,
  AgentEventInput,
  AgentHandle,
  AttachRequest,
  SpawnRequest,
  StopOptions,
  TurnOutcome,
} from './adapter.js';

export const FULL_CAPS: AgentCaps = {
  prompt: true,
  cancel: true,
  setMode: true,
  loadSession: true,
  resume: false,
};

export const DEFAULT_PERMISSION_OPTIONS: readonly PermissionOption[] = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];

export interface InMemoryAdapterOptions {
  readonly id?: AdapterId;
  readonly caps?: Partial<AgentCaps>;
  /** `auto` (default) emits `agent.ready` right after spawn; `manual` leaves it to the test. */
  readonly ready?: 'auto' | 'manual';
  /** Return an error to make `spawn`/`attach` reject. */
  readonly failSpawn?: (req: SpawnRequest) => Error | null;
  readonly modes?: SessionModes;
  /** Awaited before a handle is created: lets a test hold a start in flight. */
  readonly startGate?: () => Promise<void>;
}

interface PendingPermission {
  readonly toolCallId: ToolCallId;
  readonly turnId: TurnId | null;
}

interface InFlightTurn {
  readonly turnId: TurnId;
  readonly resolve: (outcome: TurnOutcome) => void;
}

export class InMemoryHandle implements AgentHandle {
  readonly agentId: AgentId;
  readonly caps: AgentCaps;
  readonly request: SpawnRequest | AttachRequest;
  readonly sink: AdapterSink;
  readonly sessionId: string;
  readonly prompts: Array<{ turnId: TurnId; blocks: readonly ContentBlock[] }> = [];
  readonly decisions: Array<{ permissionId: PermissionId; decision: PermissionDecision }> = [];
  readonly modeChanges: string[] = [];
  cancelCalls = 0;
  stopCalls = 0;
  exited = false;
  private readonly modes: SessionModes | undefined;
  private current: InFlightTurn | null = null;
  private readonly pending = new Map<PermissionId, PendingPermission>();

  constructor(
    request: SpawnRequest | AttachRequest,
    sink: AdapterSink,
    caps: AgentCaps,
    modes?: SessionModes,
  ) {
    this.agentId = request.agentId;
    this.request = request;
    this.sink = sink;
    this.caps = caps;
    this.modes = modes;
    this.sessionId =
      'sessionId' in request ? request.sessionId : `sess_${request.agentId.slice(3, 11)}`;
  }

  get currentTurnId(): TurnId | null {
    return this.current?.turnId ?? null;
  }

  get pendingPermissionIds(): PermissionId[] {
    return [...this.pending.keys()];
  }

  // --- scripting -------------------------------------------------------------

  /** Emit any agent-scoped event through the sink. */
  emit(ev: AgentEventInput): void {
    this.sink.emit(ev);
  }

  ready(extra: { title?: string } = {}): void {
    this.sink.emit({
      type: 'agent.ready',
      payload: {
        sessionId: this.sessionId,
        caps: this.caps,
        ...(this.modes !== undefined && { modes: this.modes }),
        ...(extra.title !== undefined && { title: extra.title }),
      },
    });
  }

  /** Stream a text chunk of `messageId` (created on first chunk). */
  say(messageId: MessageId, text: string, role: MessageRole = 'agent'): void {
    this.sink.emit({
      type: 'message.appended',
      payload: { messageId, turnId: this.currentTurnId, role, text },
    });
  }

  completeMessage(messageId: MessageId): void {
    this.sink.emit({ type: 'message.completed', payload: { messageId } });
  }

  toolCall(
    acpId: string,
    partial: Partial<Omit<ToolCallUpsert, 'toolCallId' | 'acpId'>> = {},
  ): ToolCallId {
    const id = toolCallId(this.agentId, acpId);
    const kind: ToolKind = partial.kind ?? 'read';
    this.sink.emit({
      type: 'toolCall.upserted',
      payload: {
        toolCallId: id,
        turnId: this.currentTurnId,
        acpId,
        title: partial.title ?? `${kind} ${acpId}`,
        kind,
        status: partial.status ?? 'pending',
        locations: partial.locations ?? [],
        content: partial.content ?? [],
        truncated: partial.truncated ?? { rawInput: false, rawOutput: false },
        ...(partial.name !== undefined && { name: partial.name }),
        ...(partial.rawInput !== undefined && { rawInput: partial.rawInput }),
        ...(partial.rawOutput !== undefined && { rawOutput: partial.rawOutput }),
      },
    });
    return id;
  }

  updateToolCall(acpId: string, patch: ToolCallPatch): void {
    this.sink.emit({
      type: 'toolCall.updated',
      payload: { toolCallId: toolCallId(this.agentId, acpId), patch },
    });
  }

  /** Raise a permission request for `acpId`; resolved by the hub via `resolvePermission`. */
  requestPermission(
    acpId: string,
    options: readonly PermissionOption[] = DEFAULT_PERMISSION_OPTIONS,
  ): PermissionId {
    const permissionId = newId('pm');
    const id = toolCallId(this.agentId, acpId);
    this.pending.set(permissionId, { toolCallId: id, turnId: this.currentTurnId });
    this.sink.emit({
      type: 'permission.requested',
      payload: { permissionId, toolCallId: id, turnId: this.currentTurnId, options: [...options] },
    });
    return permissionId;
  }

  /** Finish the in-flight turn. */
  endTurn(stopReason: StopReason = 'end_turn', error?: string): void {
    const current = this.current;
    if (current === null) throw new Error('no turn in flight');
    this.current = null;
    current.resolve({ stopReason, ...(error !== undefined && { error }) });
  }

  /** Simulate the process dying mid-flight. */
  crash(exitCode = 1, signal: string | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.settle('agent_exited');
    this.sink.emit({ type: 'agent.exited', payload: { exitCode, signal, intended: false } });
    const current = this.current;
    this.current = null;
    current?.resolve({ stopReason: 'error', error: 'agent_exited' });
  }

  // --- AgentHandle -------------------------------------------------------------

  prompt(turnId: TurnId, blocks: readonly ContentBlock[]): Promise<TurnOutcome> {
    if (this.exited) return Promise.reject(new Error('agent exited'));
    if (this.current !== null) return Promise.reject(new Error('turn already in flight'));
    this.prompts.push({ turnId, blocks });
    return new Promise<TurnOutcome>((resolve) => {
      this.current = { turnId, resolve };
    });
  }

  cancel(): Promise<void> {
    this.cancelCalls += 1;
    this.settle('turn_cancelled');
    const current = this.current;
    this.current = null;
    current?.resolve({ stopReason: 'cancelled' });
    return Promise.resolve();
  }

  resolvePermission(permissionId: PermissionId, decision: PermissionDecision): boolean {
    if (!this.pending.has(permissionId)) return false;
    this.pending.delete(permissionId);
    this.decisions.push({ permissionId, decision });
    this.sink.emit({ type: 'permission.resolved', payload: { permissionId, decision } });
    return true;
  }

  setMode(modeId: string): Promise<void> {
    this.modeChanges.push(modeId);
    this.sink.emit({ type: 'agent.modeChanged', payload: { currentModeId: modeId } });
    return Promise.resolve();
  }

  stop(_options: StopOptions): Promise<void> {
    this.stopCalls += 1;
    if (this.exited) return Promise.resolve();
    this.exited = true;
    this.settle('turn_cancelled');
    const current = this.current;
    this.current = null;
    current?.resolve({ stopReason: 'cancelled' });
    this.sink.emit({
      type: 'agent.exited',
      payload: { exitCode: 0, signal: null, intended: true },
    });
    return Promise.resolve();
  }

  private settle(reason: PermissionCancelReason): void {
    for (const permissionId of [...this.pending.keys()]) {
      this.resolvePermission(permissionId, { type: 'cancelled', reason });
    }
  }
}

export class InMemoryAdapter implements AgentAdapter {
  readonly id: AdapterId;
  readonly handles: InMemoryHandle[] = [];
  readonly spawnRequests: SpawnRequest[] = [];
  readonly attachRequests: AttachRequest[] = [];
  shutdownCalls = 0;
  private readonly options: InMemoryAdapterOptions;
  private readonly caps: AgentCaps;

  constructor(options: InMemoryAdapterOptions = {}) {
    this.options = options;
    this.id = options.id ?? 'acp';
    this.caps = { ...FULL_CAPS, ...options.caps };
  }

  /** The most recently created handle. Throws when none exists. */
  latest(): InMemoryHandle {
    const handle = this.handles.at(-1);
    if (handle === undefined) throw new Error('no handle spawned yet');
    return handle;
  }

  handleFor(agentId: AgentId): InMemoryHandle | undefined {
    for (let i = this.handles.length - 1; i >= 0; i -= 1) {
      const handle = this.handles[i];
      if (handle?.agentId === agentId) return handle;
    }
    return undefined;
  }

  spawn(req: SpawnRequest, sink: AdapterSink): Promise<AgentHandle> {
    this.spawnRequests.push(req);
    return this.create(req, sink);
  }

  attach(req: AttachRequest, sink: AdapterSink): Promise<AgentHandle> {
    this.attachRequests.push(req);
    return this.create(req, sink);
  }

  shutdown(): Promise<void> {
    this.shutdownCalls += 1;
    return Promise.resolve();
  }

  private async create(req: SpawnRequest | AttachRequest, sink: AdapterSink): Promise<AgentHandle> {
    if (this.options.startGate !== undefined) await this.options.startGate();
    return this.createNow(req, sink);
  }

  private createNow(req: SpawnRequest | AttachRequest, sink: AdapterSink): Promise<AgentHandle> {
    const failure = this.options.failSpawn?.(req) ?? null;
    if (failure !== null) return Promise.reject(failure);
    const handle = new InMemoryHandle(req, sink, this.caps, this.options.modes);
    this.handles.push(handle);
    if ((this.options.ready ?? 'auto') === 'auto') handle.ready();
    return Promise.resolve(handle);
  }
}

/** Alias kept for readability in tests. */
export { InMemoryAdapter as FakeAdapter, InMemoryHandle as FakeHandle };
