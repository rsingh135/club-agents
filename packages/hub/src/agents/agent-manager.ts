/**
 * `AgentManager`: owns every live `AgentHandle`, turns hub commands into
 * adapter calls and adapter events into committed hub events.
 *
 * - Per-agent prompt queue; one turn in flight per handle.
 * - Spawn / revive / stop / remove orchestration; `agent.detached` for agents
 *   whose process is gone at boot (+ `autoResume` via `attach`).
 * - Pending permissions are settled on every exit path (cancel, crash, stop,
 *   shutdown, timeout) — the adapter answers the agent, the reducer keeps the
 *   world consistent even if it does not.
 * - Adapter `sink.log` lines are kept in a 200-line ring per agent for
 *   `agent.getLogs`.
 *
 * The manager never touches persistence or sockets: `commit` (injected by
 * core) stamps and stores; `getWorld` reads the projected world.
 */
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import {
  newId,
  TERMINAL_STATUSES,
  type Agent,
  type AgentId,
  type AgentKind,
  type ContentBlock,
  type HubCommandOf,
  type HubEventInput,
  type KindId,
  type PermissionCancelReason,
  type PermissionDecision,
  type PermissionId,
  type TurnId,
  type World,
} from '@club-agents/protocol';

import { errorMessage, HubError } from '../errors.js';
import type { Logger } from '../log.js';
import {
  AdapterStartError,
  type AdapterLogLevel,
  type AdapterSink,
  type AgentAdapter,
  type AgentEventInput,
  type AgentHandle,
  type SpawnRequest,
  type TurnOutcome,
} from './adapter.js';

/**
 * The prompt as a complete `user` message, so transcripts show what was asked.
 * ACP agents do not echo prompts back (`user_message_chunk` only arrives during
 * `session/load` replay, which the adapter drops), so the hub records them.
 */
function userMessageEvents(
  agentId: AgentId,
  turnId: TurnId,
  blocks: readonly ContentBlock[],
): HubEventInput[] {
  if (blocks.length === 0) return [];
  const messageId = newId('msg');
  const text = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  const others = blocks.filter((b) => b.type !== 'text');
  return [
    { type: 'message.appended', agentId, payload: { messageId, turnId, role: 'user', text } },
    ...others.map((block): HubEventInput => ({
      type: 'message.blockAdded',
      agentId,
      payload: { messageId, turnId, role: 'user', block },
    })),
    { type: 'message.completed', agentId, payload: { messageId } },
  ];
}

/** What the manager needs from the kind catalog (implemented by `catalog/catalog.ts`). */
export interface KindSource {
  get(kindId: KindId): AgentKind | undefined;
  /** Install gate + download; returns the kind to launch. Throws `HubError`. */
  prepareLaunch(kindId: KindId, confirmInstall: boolean | undefined): Promise<AgentKind>;
  /**
   * The kind's process started and its session is up: an install
   * confirmation given for it may now be persisted.
   */
  confirmLaunched?(kind: AgentKind): void;
}

/** Result of the slow (unserialised) half of `agent.spawn`. */
export interface PreparedSpawn {
  readonly kind: AgentKind;
  readonly cwd: string;
  readonly displayName: string | undefined;
}

/** Result of the slow (unserialised) half of `agent.revive`. */
export interface PreparedRevive {
  readonly agentId: AgentId;
  readonly kind: AgentKind;
}

export type Committer = (events: HubEventInput[], causationId?: string) => void;

export interface AgentManagerOptions {
  readonly adapters: readonly AgentAdapter[];
  readonly catalog: KindSource;
  readonly getWorld: () => World;
  /** Stamps + persists synchronously (status events are visible in `getWorld()` on return). */
  readonly commit: Committer;
  readonly logger: Logger;
  readonly permissionTimeoutMs?: number | null;
  readonly fs?: { readonly read: boolean; readonly write: boolean };
  readonly autoResume?: boolean;
  readonly stopGraceMs?: number;
  readonly logRingSize?: number;
  /** How long `agent.setMode` waits for the agent before giving up. */
  readonly setModeTimeoutMs?: number;
}

export const DEFAULT_STOP_GRACE_MS = 5000;
export const DEFAULT_SET_MODE_TIMEOUT_MS = 15_000;
export const LOG_RING_SIZE = 200;

/** Events only the manager may emit; adapters attempting them are dropped. */
export const MANAGER_OWNED_EVENTS: ReadonlySet<HubEventInput['type']> = new Set([
  'agent.spawned',
  'agent.stopRequested',
  'agent.detached',
  'agent.removed',
  'agent.renamed',
  'turn.queued',
  'turn.started',
  'turn.cancelRequested',
  'turn.ended',
]);

const PENGUIN_NAMES = [
  'Pebble',
  'Waddles',
  'Floe',
  'Tux',
  'Skipper',
  'Nimbus',
  'Puffin',
  'Glacier',
  'Sprocket',
  'Mochi',
  'Krill',
  'Bubbles',
  'Slush',
  'Pip',
  'Frosty',
  'Nugget',
  'Zephyr',
  'Igloo',
  'Dory',
  'Blizzard',
  'Pingu',
  'Marble',
  'Comet',
  'Snowball',
];

const PALETTE = [
  0x3b82f6, 0xef4444, 0x10b981, 0xf59e0b, 0x8b5cf6, 0xec4899, 0x14b8a6, 0xf97316, 0x6366f1,
  0x84cc16, 0x06b6d4, 0xd946ef,
];

export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function appearanceFor(agentId: AgentId): { color: number; seed: number } {
  const seed = hash32(agentId);
  return { color: PALETTE[seed % PALETTE.length] ?? 0x3b82f6, seed };
}

/** A themed display name not yet used by another agent. */
export function pickDisplayName(agentId: AgentId, taken: ReadonlySet<string>): string {
  const start = hash32(agentId) % PENGUIN_NAMES.length;
  for (let i = 0; i < PENGUIN_NAMES.length; i += 1) {
    const name = PENGUIN_NAMES[(start + i) % PENGUIN_NAMES.length];
    if (name !== undefined && !taken.has(name)) return name;
  }
  for (let n = 2; ; n += 1) {
    const name = `${PENGUIN_NAMES[start] ?? 'Penguin'} ${n}`;
    if (!taken.has(name)) return name;
  }
}

interface QueuedPrompt {
  readonly turnId: TurnId;
  readonly blocks: readonly ContentBlock[];
}

interface AgentRecord {
  readonly agentId: AgentId;
  readonly adapter: AgentAdapter;
  readonly sink: ManagedSink;
  handle: AgentHandle | null;
  queue: QueuedPrompt[];
  running: TurnId | null;
  readonly pendingPermissions: Map<PermissionId, ReturnType<typeof setTimeout> | null>;
  readonly logRing: string[];
  /** `false` once the process is gone or the record was superseded. */
  live: boolean;
  /** Settles once the adapter's start finished (a handle that arrives after retirement is stopped first). */
  started: Promise<void>;
}

class ManagedSink implements AdapterSink {
  private readonly onEmit: (ev: AgentEventInput) => void;
  private readonly onLog: (
    level: AdapterLogLevel,
    msg: string,
    data?: Record<string, unknown>,
  ) => void;
  closed = false;

  constructor(
    onEmit: (ev: AgentEventInput) => void,
    onLog: (level: AdapterLogLevel, msg: string, data?: Record<string, unknown>) => void,
  ) {
    this.onEmit = onEmit;
    this.onLog = onLog;
  }

  emit(ev: AgentEventInput): void {
    if (this.closed) return;
    this.onEmit(ev);
  }

  log(level: AdapterLogLevel, msg: string, data?: Record<string, unknown>): void {
    this.onLog(level, msg, data);
  }
}

export class AgentManager {
  private readonly adapters: ReadonlyMap<string, AgentAdapter>;
  private readonly catalog: KindSource;
  private readonly getWorld: () => World;
  private readonly commit: Committer;
  private readonly logger: Logger;
  private readonly permissionTimeoutMs: number | null;
  private readonly fs: { readonly read: boolean; readonly write: boolean };
  private readonly autoResume: boolean;
  private readonly stopGraceMs: number;
  private readonly logRingSize: number;
  private readonly setModeTimeoutMs: number;
  private readonly records = new Map<AgentId, AgentRecord>();
  private readonly logRings = new Map<AgentId, string[]>();
  private closing = false;

  constructor(options: AgentManagerOptions) {
    this.adapters = new Map(options.adapters.map((adapter) => [adapter.id, adapter]));
    this.catalog = options.catalog;
    this.getWorld = options.getWorld;
    this.commit = options.commit;
    this.logger = options.logger;
    this.permissionTimeoutMs = options.permissionTimeoutMs ?? null;
    this.fs = options.fs ?? { read: true, write: true };
    this.autoResume = options.autoResume ?? true;
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.logRingSize = options.logRingSize ?? LOG_RING_SIZE;
    this.setModeTimeoutMs = options.setModeTimeoutMs ?? DEFAULT_SET_MODE_TIMEOUT_MS;
  }

  /** Agents with a live handle (tests / diagnostics). */
  get liveAgentIds(): AgentId[] {
    return [...this.records.values()].filter((r) => r.live).map((r) => r.agentId);
  }

  // ---------------------------------------------------------------------------
  // commands
  // ---------------------------------------------------------------------------

  /** `prepareSpawn` + `commitSpawn` in one go (tests, callers without a serial section). */
  async spawn(
    cmd: Omit<HubCommandOf<'agent.spawn'>, 'type'>,
    causationId?: string,
  ): Promise<AgentId> {
    return this.commitSpawn(await this.prepareSpawn(cmd), causationId);
  }

  /** Slow half of `agent.spawn`: validation + install gate + download. Commits nothing. */
  async prepareSpawn(cmd: Omit<HubCommandOf<'agent.spawn'>, 'type'>): Promise<PreparedSpawn> {
    this.assertOpen();
    this.spawnAdapter();
    const cwd = validateCwd(cmd.cwd);
    const kind = await this.catalog.prepareLaunch(cmd.kindId, cmd.confirmInstall);
    return { kind, cwd, displayName: cmd.displayName };
  }

  /** Synchronous half of `agent.spawn`: commit `agent.spawned` and start the process. */
  commitSpawn(prepared: PreparedSpawn, causationId?: string): AgentId {
    this.assertOpen();
    const adapter = this.spawnAdapter();
    const { kind, cwd } = prepared;
    const agentId = newId('ag');
    const taken = new Set(Object.values(this.getWorld().agents).map((a) => a.displayName));
    const displayName = prepared.displayName ?? pickDisplayName(agentId, taken);
    this.commit(
      [
        {
          type: 'agent.spawned',
          agentId,
          payload: {
            kindId: kind.id,
            adapter: adapter.id,
            displayName,
            appearance: appearanceFor(agentId),
            cwd,
          },
        },
      ],
      causationId,
    );
    this.launch(agentId, kind, cwd, adapter, null);
    return agentId;
  }

  prompt(agentId: AgentId, blocks: readonly ContentBlock[], causationId?: string): TurnId {
    this.assertOpen();
    const agent = this.requireAgent(agentId);
    const record = this.records.get(agentId);
    if (
      record === undefined ||
      !record.live ||
      TERMINAL_STATUSES.has(agent.status) ||
      agent.status === 'stopping'
    ) {
      throw new HubError('invalid_state', `agent is ${agent.status}`);
    }
    if (agent.status !== 'starting' && !agent.caps.prompt) {
      throw new HubError('not_supported', 'this agent does not accept prompts');
    }
    const turnId = newId('tn');
    this.commit(
      [
        { type: 'turn.queued', agentId, payload: { turnId, blocks: [...blocks] } },
        ...userMessageEvents(agentId, turnId, blocks),
      ],
      causationId,
    );
    record.queue.push({ turnId, blocks });
    this.pump(agentId);
    return turnId;
  }

  cancel(agentId: AgentId, causationId?: string): void {
    const agent = this.requireAgent(agentId);
    const record = this.records.get(agentId);
    if (agent.status === 'cancelling') return;
    if (
      record?.handle === null ||
      record === undefined ||
      !record.live ||
      agent.currentTurnId === null ||
      (agent.status !== 'busy' && agent.status !== 'awaiting_permission')
    ) {
      throw new HubError('invalid_state', `nothing to cancel: agent is ${agent.status}`);
    }
    const handle = record.handle;
    this.commit(
      [{ type: 'turn.cancelRequested', agentId, payload: { turnId: agent.currentTurnId } }],
      causationId,
    );
    this.settleRecordPermissions(record, 'turn_cancelled');
    handle.cancel().catch((error: unknown) => {
      this.logger.warn({ err: error, agentId }, 'cancel failed');
    });
  }

  /** Request a stop; the exit is reported asynchronously via `agent.exited`. */
  stop(agentId: AgentId, causationId?: string): void {
    const agent = this.requireAgent(agentId);
    if (agent.status === 'stopping' || agent.status === 'stopped' || agent.status === 'crashed') {
      throw new HubError('invalid_state', `agent is ${agent.status}`);
    }
    const record = this.records.get(agentId);
    this.commit([{ type: 'agent.stopRequested', agentId, payload: {} }], causationId);
    if (record === undefined || !record.live || record.handle === null) {
      // No process to stop (detached / failed before a handle existed): finish immediately.
      if (record !== undefined) this.retire(record);
      this.commit([
        {
          type: 'agent.exited',
          agentId,
          payload: { exitCode: null, signal: null, intended: true },
        },
      ]);
      return;
    }
    record.queue = [];
    this.settleRecordPermissions(record, 'turn_cancelled');
    const handle = record.handle;
    void this.stopHandle(record, handle).then(() => {
      const current = this.getWorld().agents[agentId];
      if (current !== undefined && !TERMINAL_STATUSES.has(current.status)) {
        this.retire(record);
        this.commit([
          {
            type: 'agent.exited',
            agentId,
            payload: { exitCode: null, signal: null, intended: true },
          },
        ]);
      }
    });
  }

  /** `prepareRevive` + `commitRevive` in one go. */
  async revive(agentId: AgentId, causationId?: string): Promise<void> {
    this.commitRevive(await this.prepareRevive(agentId), causationId);
  }

  /** Slow half of `agent.revive`: state check + install gate. Commits nothing. */
  async prepareRevive(agentId: AgentId): Promise<PreparedRevive> {
    this.assertOpen();
    this.assertRevivable(this.requireAgent(agentId));
    this.spawnAdapter();
    const kind = await this.catalog.prepareLaunch(this.requireAgent(agentId).kindId, undefined);
    return { agentId, kind };
  }

  /** Synchronous half of `agent.revive`; re-validates (the world may have moved on meanwhile). */
  commitRevive(prepared: PreparedRevive, causationId?: string): void {
    this.assertOpen();
    const { agentId, kind } = prepared;
    const agent = this.requireAgent(agentId);
    this.assertRevivable(agent);
    const adapter = this.spawnAdapter();
    const old = this.records.get(agentId);
    if (old !== undefined) this.retire(old);
    this.commit(
      [{ type: 'agent.spawned', agentId, payload: spawnedPayload(agent, adapter.id) }],
      causationId,
    );
    this.launch(agentId, kind, agent.cwd, adapter, null);
  }

  remove(agentId: AgentId, causationId?: string): void {
    const agent = this.requireAgent(agentId);
    if (!TERMINAL_STATUSES.has(agent.status)) {
      throw new HubError('invalid_state', `agent is ${agent.status}; stop it before removing`);
    }
    // Commit first: if persisting fails nothing changed and a retry works.
    this.commit([{ type: 'agent.removed', agentId, payload: {} }], causationId);
    const record = this.records.get(agentId);
    if (record !== undefined) this.retire(record);
    this.records.delete(agentId);
    this.logRings.delete(agentId);
  }

  rename(agentId: AgentId, displayName: string, causationId?: string): void {
    this.requireAgent(agentId);
    this.commit([{ type: 'agent.renamed', agentId, payload: { displayName } }], causationId);
  }

  /**
   * Ask the agent to switch modes. Waits at most `setModeTimeoutMs`; an agent
   * that does not answer gets an error notice and the command fails, instead
   * of the request hanging forever.
   */
  async setMode(agentId: AgentId, modeId: string): Promise<void> {
    this.assertOpen();
    const agent = this.requireAgent(agentId);
    const record = this.records.get(agentId);
    const handle = record?.handle;
    if (handle === null || handle === undefined || TERMINAL_STATUSES.has(agent.status)) {
      throw new HubError('invalid_state', `agent is ${agent.status}`);
    }
    if (!agent.caps.setMode || handle.setMode === undefined) {
      throw new HubError('not_supported', 'this agent has no modes');
    }
    if (agent.modes !== undefined && !agent.modes.availableModes.some((m) => m.id === modeId)) {
      throw new HubError('bad_command', `unknown mode ${modeId}`);
    }
    const answered = await settleWithin(handle.setMode(modeId), this.setModeTimeoutMs);
    if (answered) return;
    const message = `the agent did not answer session/set_mode within ${String(this.setModeTimeoutMs)}ms`;
    this.logger.warn({ agentId, modeId }, message);
    if (record !== undefined && record.live && !this.closing) {
      this.commit([
        { type: 'agent.notice', agentId, payload: { level: 'error', message, data: { modeId } } },
      ]);
    }
    throw new HubError('invalid_state', message);
  }

  resolvePermission(
    permissionId: PermissionId,
    choice: HubCommandOf<'permission.resolve'>['choice'],
    _causationId?: string,
  ): void {
    const permission = this.getWorld().permissions[permissionId];
    if (permission === undefined)
      throw new HubError('unknown_permission', `unknown permission ${permissionId}`);
    if (permission.state !== 'pending')
      throw new HubError('invalid_state', 'permission already resolved');
    const record = this.records.get(permission.agentId);
    const handle = record?.handle;
    if (record === undefined || handle === null || handle === undefined || !record.live) {
      throw new HubError('invalid_state', 'the agent is no longer running');
    }
    let decision: PermissionDecision;
    if (choice.type === 'option') {
      if (!permission.options.some((o) => o.optionId === choice.optionId)) {
        throw new HubError('bad_command', `unknown option ${choice.optionId}`);
      }
      decision = { type: 'selected', optionId: choice.optionId };
    } else {
      decision = { type: 'cancelled', reason: 'user' };
    }
    this.clearPermissionTimer(record, permissionId);
    if (!handle.resolvePermission(permissionId, decision)) {
      throw new HubError('invalid_state', 'the agent no longer awaits this permission');
    }
  }

  getLogs(agentId: AgentId, lines = this.logRingSize): string[] {
    this.requireAgent(agentId);
    const ring = this.logRings.get(agentId) ?? [];
    return ring.slice(-lines);
  }

  // ---------------------------------------------------------------------------
  // lifecycle
  // ---------------------------------------------------------------------------

  /** Boot: every agent that was live when the hub last ran has lost its process. */
  detachLive(): AgentId[] {
    const detached: AgentId[] = [];
    for (const agent of Object.values(this.getWorld().agents)) {
      if (TERMINAL_STATUSES.has(agent.status)) continue;
      this.commit([{ type: 'agent.detached', agentId: agent.id, payload: {} }]);
      detached.push(agent.id);
    }
    return detached;
  }

  /** Boot (after the catalog is loaded): re-attach detached agents whose kind supports `session/load`. */
  resumeDetached(): AgentId[] {
    if (!this.autoResume) return [];
    const resumed: AgentId[] = [];
    for (const agent of Object.values(this.getWorld().agents)) {
      if (agent.status !== 'detached' || agent.sessionId === null) continue;
      if (!agent.caps.loadSession && !agent.caps.resume) continue;
      const adapter = this.adapters.get(agent.adapter);
      if (adapter?.attach === undefined) continue;
      const kind = this.catalog.get(agent.kindId);
      if (!kind?.installed) {
        this.logger.warn(
          { agentId: agent.id, kindId: agent.kindId },
          'cannot resume: kind unavailable',
        );
        continue;
      }
      this.commit([
        { type: 'agent.spawned', agentId: agent.id, payload: spawnedPayload(agent, adapter.id) },
      ]);
      this.launch(agent.id, kind, agent.cwd, adapter, agent.sessionId);
      resumed.push(agent.id);
    }
    return resumed;
  }

  /**
   * Shutdown: settle permissions, mark every live agent `detached` (so a
   * restart can resume it), stop the processes and release the adapters.
   */
  async stopAll(graceMs = this.stopGraceMs): Promise<void> {
    this.closing = true;
    const stops: Array<Promise<void>> = [];
    for (const record of this.records.values()) {
      if (!record.live) continue;
      this.settleRecordPermissions(record, 'hub_shutdown');
      const agent = this.getWorld().agents[record.agentId];
      if (agent !== undefined && !TERMINAL_STATUSES.has(agent.status)) {
        this.commit([{ type: 'agent.detached', agentId: record.agentId, payload: {} }]);
      }
      const handle = record.handle;
      this.retire(record);
      // A start still in flight: wait for it (bounded) so a late handle is stopped
      // before the adapters shut down, instead of surviving as an orphan.
      stops.push(
        handle !== null
          ? this.stopHandle(record, handle, graceMs)
          : settleWithin(record.started, graceMs + 1000).then(
              () => undefined,
              () => undefined,
            ),
      );
    }
    await Promise.all(stops);
    await Promise.all(
      [...this.adapters.values()].map((adapter) =>
        adapter.shutdown().catch((error: unknown) => {
          this.logger.warn({ err: error, adapter: adapter.id }, 'adapter shutdown failed');
        }),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // internals
  // ---------------------------------------------------------------------------

  private assertOpen(): void {
    if (this.closing) throw new HubError('shutting_down', 'the hub is shutting down');
  }

  private assertRevivable(agent: Agent): void {
    if (!TERMINAL_STATUSES.has(agent.status)) {
      throw new HubError(
        'invalid_state',
        `agent is ${agent.status}; only stopped/crashed/error/detached agents can be revived`,
      );
    }
  }

  private requireAgent(agentId: AgentId): Agent {
    const agent = this.getWorld().agents[agentId];
    if (agent === undefined) throw new HubError('unknown_agent', `unknown agent ${agentId}`);
    return agent;
  }

  private spawnAdapter(): AgentAdapter & { spawn: NonNullable<AgentAdapter['spawn']> } {
    const adapter = this.adapters.get('acp');
    if (adapter?.spawn === undefined) {
      throw new HubError('not_supported', 'no adapter can spawn agents in this hub');
    }
    return adapter as AgentAdapter & { spawn: NonNullable<AgentAdapter['spawn']> };
  }

  private ring(agentId: AgentId): string[] {
    let ring = this.logRings.get(agentId);
    if (ring === undefined) {
      ring = [];
      this.logRings.set(agentId, ring);
    }
    return ring;
  }

  private launch(
    agentId: AgentId,
    kind: AgentKind,
    cwd: string,
    adapter: AgentAdapter,
    resumeSessionId: string | null,
  ): void {
    // Never start a process the shutdown has already enumerated past.
    this.assertOpen();
    const ring = this.ring(agentId);
    const record: AgentRecord = {
      agentId,
      adapter,
      handle: null,
      queue: [],
      running: null,
      pendingPermissions: new Map(),
      logRing: ring,
      live: true,
      started: Promise.resolve(),
      sink: new ManagedSink(
        (ev) => {
          this.onAdapterEvent(record, ev);
        },
        (level, msg, data) => {
          this.pushLog(ring, level, msg);
          this.logger[level]({ agentId, ...data }, msg);
        },
      ),
    };
    this.records.set(agentId, record);
    const req: SpawnRequest = {
      agentId,
      kind,
      cwd,
      permissionTimeoutMs: this.permissionTimeoutMs,
      fs: this.fs,
    };
    const starting =
      resumeSessionId === null
        ? adapter.spawn === undefined
          ? Promise.reject(new HubError('not_supported', 'adapter cannot spawn'))
          : adapter.spawn(req, record.sink)
        : adapter.attach === undefined
          ? Promise.reject(new HubError('not_supported', 'adapter cannot attach'))
          : adapter.attach({ ...req, sessionId: resumeSessionId }, record.sink);
    record.started = starting.then(
      async (handle) => {
        if (!record.live || this.records.get(agentId) !== record || this.closing) {
          await this.stopHandle(record, handle);
          return;
        }
        record.handle = handle;
        this.catalog.confirmLaunched?.(kind);
        this.pump(agentId);
      },
      (error: unknown) => {
        if (!record.live) return;
        record.live = false;
        const code =
          error instanceof AdapterStartError
            ? error.code
            : resumeSessionId === null
              ? 'spawn_failed'
              : 'resume_failed';
        this.logger.error({ err: error, agentId, kindId: kind.id }, code);
        this.commit([
          { type: 'agent.error', agentId, payload: { code, message: errorMessage(error) } },
        ]);
      },
    );
  }

  private pump(agentId: AgentId): void {
    const record = this.records.get(agentId);
    if (record === undefined || !record.live || record.handle === null || record.running !== null)
      return;
    const agent = this.getWorld().agents[agentId];
    if (agent?.status !== 'idle') return;
    const next = record.queue.shift();
    if (next === undefined) return;
    const handle = record.handle;
    record.running = next.turnId;
    this.commit([{ type: 'turn.started', agentId, payload: { turnId: next.turnId } }]);
    handle.prompt(next.turnId, next.blocks).then(
      (outcome) => {
        this.finishTurn(record, next.turnId, outcome);
      },
      (error: unknown) => {
        this.finishTurn(record, next.turnId, { stopReason: 'error', error: errorMessage(error) });
      },
    );
  }

  private finishTurn(record: AgentRecord, turnId: TurnId, outcome: TurnOutcome): void {
    if (record.running !== turnId) return;
    record.running = null;
    const turn = this.getWorld().turns[turnId];
    if (turn?.endedAt === null && record.live) {
      this.commit([
        {
          type: 'turn.ended',
          agentId: record.agentId,
          payload: {
            turnId,
            stopReason: outcome.stopReason,
            ...(outcome.error !== undefined && { error: outcome.error }),
          },
        },
      ]);
    }
    this.pump(record.agentId);
  }

  private onAdapterEvent(record: AgentRecord, ev: AgentEventInput): void {
    const agentId = record.agentId;
    if (!record.live) {
      this.logger.debug({ agentId, type: ev.type }, 'event from retired handle dropped');
      return;
    }
    if (MANAGER_OWNED_EVENTS.has(ev.type)) {
      this.logger.warn(
        { agentId, type: ev.type },
        'adapter emitted a manager-owned event; dropped',
      );
      return;
    }
    const input = { ...ev, agentId } as HubEventInput;
    if (input.type === 'permission.requested') {
      const { permissionId } = input.payload;
      const timer =
        this.permissionTimeoutMs === null
          ? null
          : setTimeout(() => {
              this.timeoutPermission(record, permissionId);
            }, this.permissionTimeoutMs);
      record.pendingPermissions.set(permissionId, timer);
      this.commit([input]);
      return;
    }
    if (input.type === 'permission.resolved') {
      this.clearPermissionTimer(record, input.payload.permissionId);
      this.commit([input]);
      return;
    }
    if (input.type === 'agent.exited') {
      if (this.closing) return; // already detached; keep it resumable
      this.retire(record);
      this.commit([input]);
      return;
    }
    this.commit([input]);
    if (input.type === 'agent.ready') this.pump(agentId);
  }

  private timeoutPermission(record: AgentRecord, permissionId: PermissionId): void {
    record.pendingPermissions.delete(permissionId);
    const permission = this.getWorld().permissions[permissionId];
    if (permission?.state !== 'pending') return;
    const decision: PermissionDecision = { type: 'cancelled', reason: 'timeout' };
    const answered = record.handle?.resolvePermission(permissionId, decision) ?? false;
    if (!answered) {
      this.commit([
        {
          type: 'permission.resolved',
          agentId: record.agentId,
          payload: { permissionId, decision },
        },
      ]);
    }
  }

  private clearPermissionTimer(record: AgentRecord, permissionId: PermissionId): void {
    const timer = record.pendingPermissions.get(permissionId);
    if (timer !== undefined && timer !== null) clearTimeout(timer);
    record.pendingPermissions.delete(permissionId);
  }

  /** Ask the handle to cancel every permission the world still shows pending for this agent. */
  private settleRecordPermissions(record: AgentRecord, reason: PermissionCancelReason): void {
    const world = this.getWorld();
    for (const permission of Object.values(world.permissions)) {
      if (permission.agentId !== record.agentId || permission.state !== 'pending') continue;
      this.clearPermissionTimer(record, permission.id);
      const decision: PermissionDecision = { type: 'cancelled', reason };
      const answered = record.handle?.resolvePermission(permission.id, decision) ?? false;
      if (!answered && record.live) {
        this.commit([
          {
            type: 'permission.resolved',
            agentId: record.agentId,
            payload: { permissionId: permission.id, decision },
          },
        ]);
      }
    }
    for (const permissionId of [...record.pendingPermissions.keys()])
      this.clearPermissionTimer(record, permissionId);
  }

  /** The handle is gone (or superseded): stop routing its events and drop queued work. */
  private retire(record: AgentRecord): void {
    record.live = false;
    record.sink.closed = true;
    record.queue = [];
    record.running = null;
    for (const permissionId of [...record.pendingPermissions.keys()])
      this.clearPermissionTimer(record, permissionId);
  }

  private async stopHandle(
    record: AgentRecord,
    handle: AgentHandle,
    graceMs = this.stopGraceMs,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs + 1000);
    });
    try {
      await Promise.race([handle.stop({ graceMs }), timeout]);
    } catch (error) {
      this.logger.warn({ err: error, agentId: record.agentId }, 'handle.stop failed');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private pushLog(ring: string[], level: AdapterLogLevel, msg: string): void {
    ring.push(`[${level}] ${msg}`);
    if (ring.length > this.logRingSize) ring.splice(0, ring.length - this.logRingSize);
  }
}

function spawnedPayload(
  agent: Agent,
  adapter: AgentAdapter['id'],
): HubEventInput extends infer E
  ? E extends { type: 'agent.spawned'; payload: infer P }
    ? P
    : never
  : never {
  return {
    kindId: agent.kindId,
    adapter,
    displayName: agent.displayName,
    appearance: agent.appearance,
    cwd: agent.cwd,
  };
}

/** `true` when `promise` fulfilled within `ms`, `false` on timeout; rejects with its error. */
function settleWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function validateCwd(cwd: string): string {
  if (!isAbsolute(cwd)) throw new HubError('bad_command', 'cwd must be an absolute path');
  try {
    if (!statSync(cwd).isDirectory()) throw new HubError('bad_command', 'cwd is not a directory');
  } catch (error) {
    if (error instanceof HubError) throw error;
    throw new HubError('bad_command', `cwd does not exist: ${cwd}`);
  }
  return cwd;
}
