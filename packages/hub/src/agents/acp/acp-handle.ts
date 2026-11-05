/**
 * `AcpHandle`: one ACP agent process + session as an `AgentHandle`.
 *
 * - prompt: one `session/prompt` in flight (the manager queues above); every
 *   update until the response is tagged with that turn, later ones with `null`.
 * - cancel: `session/cancel`, pending permissions settled `turn_cancelled`,
 *   permission requests that arrive after it are answered `cancelled` at once
 *   (ACP: the client MUST), and a {@link DEFAULT_CANCEL_ESCALATION_MS} timer
 *   escalates to `stop` when the agent never answers the prompt. An escalated
 *   stop is reported as an error notice + `agent.exited{intended:false}`.
 * - stop: cancel → `session/close` (when advertised) → close stdin → SIGTERM
 *   → SIGKILL within `graceMs`; ends with `agent.exited{intended:true}`.
 * - crash: process exit (or ACP stream close) while not intended →
 *   `agent.exited{intended:false}`, in-flight turn resolves `error/agent_exited`,
 *   permissions settled `agent_exited`. No auto-restart.
 * - `session/update` notifications are tapped off the stream *before* the
 *   SDK's strict router sees them, so unknown variants become `agent.notice`
 *   instead of being dropped, and updates are applied in arrival order.
 *   While `replaying` (`session/load`) they are dropped: the history is
 *   already in the event log. Replay ends in stream order, when the
 *   `session/load` response passes the tap, so live updates that follow it in
 *   the same read are kept.
 * - exit: the handle drains what the agent wrote before dying (bounded by
 *   {@link EXIT_DRAIN_MS}) before it settles the turn and reports the exit.
 */
import {
  client,
  methods,
  RequestError,
  type AnyMessage,
  type ClientConnection,
  type ClientContext,
  type ContentBlock as AcpContentBlock,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type Stream,
} from '@agentclientprotocol/sdk';
import {
  StopReasonSchema,
  toolCallId,
  type AgentCaps,
  type AgentId,
  type ContentBlock,
  type JsonValue,
  type PermissionDecision,
  type PermissionId,
  type SessionModes,
  type StopReason,
  type TurnId,
} from '@club-agents/protocol';

import type {
  AdapterLogLevel,
  AdapterSink,
  AgentEventInput,
  AgentHandle,
  StopOptions,
  TurnOutcome,
} from '../adapter.js';
import { createClientFs, type ClientFs } from './client-fs.js';
import { PendingPermissions } from './permissions.js';
import type { AgentProcessLike, ProcessExit } from './process.js';
import {
  AcpSessionNotificationSchema,
  AcpToolCallUpdateSchema,
  toPermissionOptions,
  toToolCallPatch,
  UpdateMapper,
} from './update-mapper.js';

export const DEFAULT_CANCEL_ESCALATION_MS = 10_000;
export const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
export const DEFAULT_ESCALATION_GRACE_MS = 2_000;
/** Upper bound for the `session/cancel` notification during `stop` (the write may be stuck). */
export const STOP_CANCEL_TIMEOUT_MS = 500;
/** How long an exit waits for already-written stdout to be processed. */
export const EXIT_DRAIN_MS = 500;

const NO_CAPS: AgentCaps = {
  prompt: false,
  cancel: false,
  setMode: false,
  loadSession: false,
  resume: false,
};

/** What the agent said in `initialize`, kept for diagnostics and contract snapshots. */
export interface AdvertisedCapabilities {
  readonly protocolVersion: number;
  readonly agentCapabilities: JsonValue;
  readonly authMethods: JsonValue;
  readonly agentInfo: JsonValue;
}

export interface ReadyInfo {
  readonly sessionId: string;
  readonly caps: AgentCaps;
  readonly modes?: SessionModes;
  readonly title?: string;
  /** `sessionCapabilities.close` advertised → `session/close` is sent on stop. */
  readonly closeSupported: boolean;
  readonly advertised: AdvertisedCapabilities;
}

export interface AcpHandleOptions {
  readonly agentId: AgentId;
  readonly sink: AdapterSink;
  readonly process: AgentProcessLike;
  readonly cwd: string;
  readonly fs: { readonly read: boolean; readonly write: boolean };
  readonly cancelEscalationMs?: number;
  readonly closeTimeoutMs?: number;
  readonly escalationGraceMs?: number;
}

interface InFlightTurn {
  readonly turnId: TurnId;
  readonly resolve: (outcome: TurnOutcome) => void;
}

/** A JSON-RPC response (to one of our requests): has an `id`, no `method`. */
export function isResponse(message: AnyMessage): boolean {
  return 'id' in message && !('method' in message);
}

/**
 * Divert `session/update` notifications to `onUpdate`; everything else flows
 * to the SDK. `onOther` sees every other message, in stream order, just
 * before the SDK does.
 */
export function tapSessionUpdates(
  stream: Stream,
  onUpdate: (params: unknown) => void,
  onOther?: (message: AnyMessage) => void,
): Stream {
  const readable = stream.readable.pipeThrough(
    new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        if (
          'method' in message &&
          !('id' in message) &&
          message.method === methods.client.session.update
        ) {
          onUpdate(message.params);
          return;
        }
        onOther?.(message);
        controller.enqueue(message);
      },
    }),
  );
  return { readable, writable: stream.writable };
}

/** Hub content block → ACP content block (prompt direction). */
export function toAcpContentBlock(block: ContentBlock): AcpContentBlock {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'image':
      return {
        type: 'image',
        mimeType: block.mimeType,
        data: block.data ?? '',
        ...(block.uri !== undefined && { uri: block.uri }),
      };
    case 'audio':
      return { type: 'audio', mimeType: block.mimeType, data: block.data };
    case 'resource_link':
      return {
        type: 'resource_link',
        uri: block.uri,
        name: block.name,
        ...(block.mimeType !== undefined && { mimeType: block.mimeType }),
        ...(block.title !== undefined && { title: block.title }),
        ...(block.description !== undefined && { description: block.description }),
        ...(block.size !== undefined && { size: block.size }),
      };
    case 'resource': {
      const { uri, mimeType, text, blob } = block.resource;
      return {
        type: 'resource',
        resource:
          text !== undefined
            ? { uri, text, ...(mimeType !== undefined && { mimeType }) }
            : { uri, blob: blob ?? '', ...(mimeType !== undefined && { mimeType }) },
      };
    }
  }
}

/** Stop reasons ACP defines for a `session/prompt` response. */
export const ACP_STOP_REASONS: ReadonlySet<StopReason> = new Set<StopReason>([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
]);

/** `session/prompt` response `stopReason` → turn outcome; anything unexpected is an error, not a success. */
export function toTurnOutcome(value: unknown): TurnOutcome {
  const parsed = StopReasonSchema.safeParse(value);
  if (parsed.success && ACP_STOP_REASONS.has(parsed.data)) return { stopReason: parsed.data };
  const shown = value === undefined ? 'undefined' : JSON.stringify(value);
  return {
    stopReason: 'error',
    error: `agent ended the turn with an unknown stopReason: ${shown}`,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const CANCELLED_OUTCOME: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

export class AcpHandle implements AgentHandle {
  readonly agentId: AgentId;
  readonly process: AgentProcessLike;
  private readonly sink: AdapterSink;
  private readonly fs: ClientFs;
  private readonly fsCaps: { readonly read: boolean; readonly write: boolean };
  private readonly mapper: UpdateMapper;
  private readonly permissions: PendingPermissions;
  private readonly cancelEscalationMs: number;
  private readonly closeTimeoutMs: number;
  private readonly escalationGraceMs: number;
  private readonly exitHandled: Promise<void>;
  private conn: ClientConnection | null = null;
  private capsValue: AgentCaps = NO_CAPS;
  private sessionIdValue = '';
  private advertisedValue: AdvertisedCapabilities | null = null;
  private closeSupported = false;
  /** `agent.ready` emitted; before that nothing is emitted (the adapter reports start failures). */
  private armed = false;
  private readonly preReady: AgentEventInput[] = [];
  private replaying = false;
  private droppedDuringReplay = 0;
  private intended = false;
  private exitState: ProcessExit | null = null;
  private turn: InFlightTurn | null = null;
  /** `session/cancel` was sent for the in-flight turn: later permission requests are answered `cancelled`. */
  private cancelRequested = false;
  /** The agent ignored `session/cancel` and was stopped for it (reported as not intended). */
  private escalated = false;
  private escalation: ReturnType<typeof setTimeout> | null = null;
  private stopping: Promise<void> | null = null;

  constructor(options: AcpHandleOptions) {
    this.agentId = options.agentId;
    this.sink = options.sink;
    this.process = options.process;
    this.fsCaps = options.fs;
    this.fs = createClientFs({ root: options.cwd });
    this.cancelEscalationMs = options.cancelEscalationMs ?? DEFAULT_CANCEL_ESCALATION_MS;
    this.closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
    this.escalationGraceMs = options.escalationGraceMs ?? DEFAULT_ESCALATION_GRACE_MS;
    this.mapper = new UpdateMapper(options.agentId, {
      log: (message, data) => {
        this.log('debug', message, data);
      },
    });
    this.permissions = new PendingPermissions((permissionId, decision) => {
      this.emit({ type: 'permission.resolved', payload: { permissionId, decision } });
    });
    this.exitHandled = this.process.exited.then(async (exit) => {
      await this.drain();
      this.onExit(exit);
    });
  }

  // ---------------------------------------------------------------------------
  // wiring (adapter side)
  // ---------------------------------------------------------------------------

  /** Build the ACP client, connect it to the process and return the agent-facing context. */
  connect(): ClientContext {
    if (this.conn !== null) return this.conn.agent;
    const app = client({ name: 'club-agents' }).onRequest(
      methods.client.session.requestPermission,
      ({ params, signal }) => this.onPermissionRequest(params, signal),
    );
    if (this.fsCaps.read) {
      app.onRequest(methods.client.fs.readTextFile, ({ params }) => this.fs.readTextFile(params));
    }
    if (this.fsCaps.write) {
      app.onRequest(methods.client.fs.writeTextFile, ({ params }) => this.fs.writeTextFile(params));
    }
    const stream = tapSessionUpdates(
      this.process.stream,
      (params) => {
        this.onSessionUpdate(params);
      },
      (message) => {
        // The only request outstanding while replaying is `session/load`: its
        // response ends the replay exactly where it sits in the stream.
        if (this.replaying && isResponse(message)) this.replaying = false;
      },
    );
    const conn = app.connect(stream);
    this.conn = conn;
    void conn.closed.then(
      () => {
        this.onConnectionClosed();
      },
      () => {
        this.onConnectionClosed();
      },
    );
    return conn.agent;
  }

  get agent(): ClientContext {
    if (this.conn === null) throw new Error('AcpHandle is not connected');
    return this.conn.agent;
  }

  get exited(): Promise<ProcessExit> {
    return this.process.exited;
  }

  get isReplaying(): boolean {
    return this.replaying;
  }

  beginReplay(): void {
    this.replaying = true;
    this.droppedDuringReplay = 0;
  }

  /** Returns how many replayed updates were dropped. */
  endReplay(): number {
    this.replaying = false;
    return this.droppedDuringReplay;
  }

  /** Session established: emit `agent.ready` (then anything buffered) and arm exit reporting. */
  ready(info: ReadyInfo): void {
    this.sessionIdValue = info.sessionId;
    this.capsValue = info.caps;
    this.closeSupported = info.closeSupported;
    this.advertisedValue = info.advertised;
    this.armed = true;
    this.sink.emit({
      type: 'agent.ready',
      payload: {
        sessionId: info.sessionId,
        caps: info.caps,
        ...(info.modes !== undefined && { modes: info.modes }),
        ...(info.title !== undefined && { title: info.title }),
      },
    });
    for (const ev of this.preReady.splice(0)) this.sink.emit(ev);
  }

  /** Pre-ready failure: tear the process down without emitting anything. */
  async abort(): Promise<void> {
    this.intended = true;
    this.armed = false;
    this.preReady.length = 0;
    this.conn?.close();
    await this.process.terminate(1_000);
  }

  // ---------------------------------------------------------------------------
  // AgentHandle
  // ---------------------------------------------------------------------------

  get caps(): AgentCaps {
    return this.capsValue;
  }

  get sessionId(): string {
    return this.sessionIdValue;
  }

  get advertised(): AdvertisedCapabilities | null {
    return this.advertisedValue;
  }

  get currentTurnId(): TurnId | null {
    return this.turn?.turnId ?? null;
  }

  get pendingPermissionIds(): PermissionId[] {
    return this.permissions.ids;
  }

  prompt(turnId: TurnId, blocks: readonly ContentBlock[]): Promise<TurnOutcome> {
    if (this.exitState !== null || this.process.hasExited) {
      return Promise.reject(new Error('agent process has exited'));
    }
    if (this.turn !== null) return Promise.reject(new Error('a turn is already in flight'));
    const agent = this.agent;
    return new Promise<TurnOutcome>((resolve) => {
      this.turn = { turnId, resolve };
      this.cancelRequested = false;
      this.mapper.turnId = turnId;
      agent
        .request(methods.agent.session.prompt, {
          sessionId: this.sessionIdValue,
          prompt: blocks.map(toAcpContentBlock),
        })
        .then(
          (response) => {
            this.finishTurn(turnId, toTurnOutcome(response.stopReason));
          },
          async (error: unknown) => {
            // Stopping: `onExit` ends the turn (`cancelled`) right before it
            // reports the exit, so the two are always seen in that order.
            if (this.intended) return;
            // A JSON-RPC error response is the agent's own verdict, even if it
            // exits right after sending it: keep its message.
            if (error instanceof RequestError) {
              this.finishTurn(turnId, { stopReason: 'error', error: errorMessage(error) });
              return;
            }
            let exited = this.exitState !== null || this.process.hasExited;
            if (!exited && this.conn?.signal.aborted === true) {
              // The stream died first; give the process a moment to report its exit.
              exited = (await this.process.waitExit(1_000)) !== null;
            }
            // Exited (or a stop began meanwhile): `onExit` ends the turn.
            if (exited || this.isStopping()) return;
            this.finishTurn(turnId, { stopReason: 'error', error: errorMessage(error) });
          },
        );
    });
  }

  async cancel(): Promise<void> {
    if (this.turn === null || this.exitState !== null) return;
    this.cancelRequested = true;
    this.permissions.settleAll('turn_cancelled');
    this.armEscalation();
    await this.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionIdValue });
  }

  resolvePermission(permissionId: PermissionId, decision: PermissionDecision): boolean {
    return this.permissions.resolve(permissionId, decision);
  }

  async setMode(modeId: string): Promise<void> {
    await this.agent.request(methods.agent.session.setMode, {
      sessionId: this.sessionIdValue,
      modeId,
    });
    this.emit({ type: 'agent.modeChanged', payload: { currentModeId: modeId } });
  }

  stop(options: StopOptions): Promise<void> {
    if (this.stopping !== null) return this.stopping;
    this.intended = true;
    this.stopping = this.runStop(options.graceMs);
    return this.stopping;
  }

  // ---------------------------------------------------------------------------
  // inbound ACP
  // ---------------------------------------------------------------------------

  private onSessionUpdate(params: unknown): void {
    try {
      const parsed = AcpSessionNotificationSchema.safeParse(params);
      if (!parsed.success) {
        this.log('warn', 'malformed session/update notification dropped');
        return;
      }
      if (this.sessionIdValue !== '' && parsed.data.sessionId !== this.sessionIdValue) {
        this.log('debug', 'session/update for another session dropped', {
          sessionId: parsed.data.sessionId,
        });
        return;
      }
      if (this.replaying) {
        this.droppedDuringReplay += 1;
        return;
      }
      for (const ev of this.mapper.map(parsed.data.update)) this.emit(ev);
    } catch (error) {
      this.log('error', 'session/update handling failed', { err: errorMessage(error) });
    }
  }

  private async onPermissionRequest(
    params: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    if (
      this.replaying ||
      this.cancelRequested ||
      this.exitState !== null ||
      this.intended ||
      !this.armed
    ) {
      return CANCELLED_OUTCOME;
    }
    if (params.sessionId !== this.sessionIdValue) {
      this.log('warn', 'permission request for another session; cancelled', {
        sessionId: params.sessionId,
      });
      return CANCELLED_OUTCOME;
    }
    const options = toPermissionOptions(params.options, (message, data) => {
      this.log('debug', message, data);
    });
    if (options.length === 0) {
      this.log('warn', 'permission request without usable options; cancelled');
      return CANCELLED_OUTCOME;
    }
    const id = toolCallId(this.agentId, params.toolCall.toolCallId);
    const turnId = this.currentTurnId;
    // Make sure the call exists (or is stubbed) with whatever the agent told us about it.
    const update = AcpToolCallUpdateSchema.safeParse(params.toolCall);
    const patch = update.success ? toToolCallPatch(update.data) : {};
    this.emit({ type: 'toolCall.updated', payload: { toolCallId: id, turnId, patch } });

    const opened = this.permissions.open(id, turnId, options);
    this.emit({
      type: 'permission.requested',
      payload: { permissionId: opened.permissionId, toolCallId: id, turnId, options },
    });
    const onAbort = (): void => {
      this.permissions.resolve(opened.permissionId, {
        type: 'cancelled',
        reason: this.process.hasExited ? 'agent_exited' : 'turn_cancelled',
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const decision = await opened.decision;
      return decision.type === 'selected'
        ? { outcome: { outcome: 'selected', optionId: decision.optionId } }
        : CANCELLED_OUTCOME;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  // ---------------------------------------------------------------------------
  // lifecycle internals
  // ---------------------------------------------------------------------------

  private finishTurn(turnId: TurnId, outcome: TurnOutcome): void {
    if (this.turn?.turnId !== turnId) return;
    const { resolve } = this.turn;
    this.turn = null;
    this.cancelRequested = false;
    this.mapper.turnId = null;
    this.clearEscalation();
    for (const ev of this.mapper.closeMessages()) this.emit(ev);
    resolve(outcome);
  }

  private armEscalation(): void {
    if (this.escalation !== null) return;
    this.escalation = setTimeout(() => {
      this.escalation = null;
      if (this.turn === null || this.exitState !== null || this.stopping !== null) return;
      const message = `the agent ignored session/cancel for ${String(this.cancelEscalationMs)}ms; it was stopped`;
      this.log('warn', 'agent ignored session/cancel; stopping it', {
        afterMs: this.cancelEscalationMs,
      });
      this.emit({ type: 'agent.notice', payload: { level: 'error', message } });
      this.escalated = true;
      void this.stop({ graceMs: this.escalationGraceMs });
    }, this.cancelEscalationMs);
  }

  private clearEscalation(): void {
    if (this.escalation === null) return;
    clearTimeout(this.escalation);
    this.escalation = null;
  }

  private async runStop(graceMs: number): Promise<void> {
    this.clearEscalation();
    if (this.turn !== null) this.cancelRequested = true;
    this.permissions.settleAll('turn_cancelled');
    if (this.exitState !== null) return this.exitHandled;
    const deadline = Date.now() + graceMs;
    const conn = this.conn;
    if (conn !== null && !conn.signal.aborted) {
      if (this.turn !== null) {
        // Bounded: the SDK's write queue is serial, so a wedged agent that stops
        // reading stdin would otherwise block the stop before any signal is sent.
        await withTimeout(
          conn.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionIdValue }),
          Math.min(STOP_CANCEL_TIMEOUT_MS, Math.max(50, Math.floor(graceMs / 4))),
        ).catch(() => undefined);
      }
      if (this.closeSupported && this.sessionIdValue !== '') {
        await withTimeout(
          conn.agent.request(methods.agent.session.close, { sessionId: this.sessionIdValue }),
          Math.min(this.closeTimeoutMs, Math.max(100, Math.floor(graceMs / 2))),
        ).catch(() => undefined);
      }
    }
    this.conn?.close();
    await this.process.terminate(Math.max(100, deadline - Date.now()));
    await this.exitHandled;
  }

  /** Let the SDK process what the agent wrote before it died (bounded). */
  private async drain(): Promise<void> {
    const conn = this.conn;
    if (conn === null || conn.signal.aborted) return;
    await withTimeout(conn.closed, EXIT_DRAIN_MS).catch(() => undefined);
  }

  /** Read through a method: `stop()` may flip it while an async path awaits. */
  private isStopping(): boolean {
    return this.intended;
  }

  private onConnectionClosed(): void {
    if (this.exitState !== null || this.intended || this.process.hasExited) return;
    this.log('warn', 'ACP stream closed while the process is still running; terminating it');
    void this.process.terminate(2_000);
  }

  private onExit(exit: ProcessExit): void {
    this.exitState = exit;
    this.clearEscalation();
    this.permissions.settleAll('agent_exited');
    if (this.turn !== null) {
      this.finishTurn(this.turn.turnId, this.intended ? { stopReason: 'cancelled' } : AGENT_EXITED);
    } else {
      for (const ev of this.mapper.closeMessages()) this.emit(ev);
    }
    if (this.armed) {
      this.sink.emit({
        type: 'agent.exited',
        payload: {
          exitCode: exit.exitCode,
          signal: exit.signal,
          intended: this.intended && !this.escalated,
        },
      });
      this.armed = false;
    }
    this.conn?.close();
  }

  private emit(ev: AgentEventInput): void {
    if (!this.armed) {
      if (this.exitState === null && !this.intended) this.preReady.push(ev);
      return;
    }
    this.sink.emit(ev);
  }

  private log(level: AdapterLogLevel, message: string, data?: Record<string, unknown>): void {
    this.sink.log(level, message, data);
  }
}

const AGENT_EXITED: TurnOutcome = { stopReason: 'error', error: 'agent_exited' };

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${String(ms)}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
