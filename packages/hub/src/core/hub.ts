/**
 * `Hub`: composition root of the core. Wires coalescer → event store →
 * projector → broadcaster, owns the serial command loop and the agent
 * manager, and exposes the narrow `HubPort` the WebSocket sessions use.
 *
 * Commit path (synchronous): `commit(inputs)` → coalescer → `persist(batch)`
 * → store.append (seq) → projector.apply → runtime table → broadcast →
 * snapshot policy. Status-affecting events are never coalesced, so a caller
 * sees them in `world` as soon as `commit` returns.
 */
import { randomUUID } from 'node:crypto';

import {
  PROTOCOL_VERSION,
  type AgentId,
  type AgentKind,
  type HubCommand,
  type HubEvent,
  type HubEventInput,
  type JsonValue,
  type World,
} from '@club-agents/protocol';

import type { AgentAdapter } from '../agents/adapter.js';
import { AgentManager, type KindSource } from '../agents/agent-manager.js';
import type { HubConfig } from '../config.js';
import { HubError } from '../errors.js';
import type { Logger } from '../log.js';
import {
  loadWorld,
  SnapshotManager,
  type SnapshotPolicyOptions,
} from '../persistence/snapshots.js';
import type { HubDatabase } from '../persistence/sqlite.js';
import { Broadcaster, type EventListener } from './broadcaster.js';
import { Coalescer, type CoalescerOptions } from './coalescer.js';
import {
  CommandHandler,
  errOutcome,
  type CommandContext,
  type CommandOutcome,
} from './command-handler.js';
import { EventStore } from './event-store.js';
import { Projector } from './projector.js';

/** What the hub needs from the kind catalog. */
export interface CatalogPort extends KindSource {
  kinds(): AgentKind[];
  refresh(): Promise<AgentKind[]>;
}

/** The surface a client session talks to. */
export interface HubPort {
  readonly hubId: string;
  readonly headSeq: number;
  readonly world: World;
  /** Contiguous events after `afterSeq` (≤ `limit`), or `null` when a snapshot is needed. */
  eventsAfter(afterSeq: number, limit: number): HubEvent[] | null;
  subscribe(listener: EventListener): () => void;
  execute(commandId: string, cmd: unknown): Promise<CommandOutcome>;
}

export interface HubOptions {
  readonly config: HubConfig;
  readonly db: HubDatabase;
  readonly adapters: readonly AgentAdapter[];
  readonly catalog: CatalogPort;
  readonly logger: Logger;
  readonly now?: () => number;
  /** Called (asynchronously) when a `hub.shutdown` command is accepted. */
  readonly onShutdownRequested?: () => void;
  readonly checkInvariants?: boolean;
  readonly snapshot?: SnapshotPolicyOptions;
  readonly coalescer?: CoalescerOptions;
  /** How often the time-based snapshot rule is evaluated. */
  readonly snapshotTickMs?: number;
}

export const SHUTDOWN_GRACE_MS = 5000;

/** Lifecycle events after which `agent_runtime` is refreshed. */
const RUNTIME_EVENTS: ReadonlySet<HubEvent['type']> = new Set([
  'agent.spawned',
  'agent.ready',
  'agent.error',
  'agent.stopRequested',
  'agent.exited',
  'agent.detached',
]);

export class Hub implements HubPort {
  readonly hubId: string;
  readonly agents: AgentManager;
  private readonly config: HubConfig;
  private readonly db: HubDatabase;
  private readonly catalog: CatalogPort;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly onShutdownRequested: (() => void) | undefined;
  private readonly store: EventStore;
  private readonly projector: Projector;
  private readonly broadcaster: Broadcaster;
  private readonly coalescer: Coalescer;
  private readonly commands: CommandHandler;
  private readonly snapshots: SnapshotManager;
  private readonly snapshotTickMs: number;
  private snapshotTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private stopping = false;
  private stopped: Promise<void> | null = null;

  constructor(options: HubOptions) {
    this.config = options.config;
    this.db = options.db;
    this.catalog = options.catalog;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
    this.onShutdownRequested = options.onShutdownRequested;
    this.snapshotTickMs = options.snapshotTickMs ?? 10_000;
    this.hubId = this.db.hubId(() => randomUUID());
    this.store = new EventStore(this.db, this.now);
    this.projector = new Projector(loadWorld(this.db), {
      logger: this.logger,
      ...(options.checkInvariants !== undefined && { checkInvariants: options.checkInvariants }),
    });
    this.broadcaster = new Broadcaster(this.logger);
    this.coalescer = new Coalescer((batch) => {
      this.persist(batch);
    }, options.coalescer);
    this.snapshots = new SnapshotManager(this.db, this.now(), options.snapshot);
    this.commands = new CommandHandler(this.db, (cmd, ctx) => this.run(cmd, ctx), {
      now: this.now,
      logger: this.logger,
    });
    this.agents = new AgentManager({
      adapters: options.adapters,
      catalog: this.catalog,
      getWorld: () => this.projector.world,
      commit: (events, causationId) => {
        this.commit(events, causationId);
      },
      logger: this.logger,
      permissionTimeoutMs: this.config.permissionTimeoutMs,
      fs: this.config.acp.fs,
      autoResume: this.config.autoResume,
      stopGraceMs: SHUTDOWN_GRACE_MS,
    });
  }

  get world(): World {
    return this.projector.world;
  }

  get headSeq(): number {
    return this.store.head;
  }

  get isStopping(): boolean {
    return this.stopping;
  }

  // ---------------------------------------------------------------------------
  // lifecycle
  // ---------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.logger.info(
      { hubId: this.hubId, seq: this.headSeq, agents: Object.keys(this.world.agents).length },
      'hub booting',
    );
    this.commit([
      { type: 'hub.started', payload: { hubId: this.hubId, protocolVersion: PROTOCOL_VERSION } },
    ]);
    const detached = this.agents.detachLive();
    if (detached.length > 0) this.logger.info({ detached }, 'agents detached (process gone)');
    const kinds = await this.catalog.refresh();
    this.commit([{ type: 'kinds.replaced', payload: { kinds } }]);
    const resumed = this.agents.resumeDetached();
    if (resumed.length > 0) this.logger.info({ resumed }, 'resuming agents');
    this.snapshotTimer = setInterval(() => {
      this.maybeSnapshot();
    }, this.snapshotTickMs);
    this.snapshotTimer.unref();
  }

  /** `hub.stopping` → stop agents (grace) → final snapshot → close the database. Idempotent. */
  stop(reason = 'shutdown'): Promise<void> {
    if (this.stopped !== null) return this.stopped;
    this.stopping = true;
    this.stopped = (async () => {
      this.commit([{ type: 'hub.stopping', payload: { reason } }]);
      if (this.snapshotTimer !== null) clearInterval(this.snapshotTimer);
      await this.agents.stopAll(SHUTDOWN_GRACE_MS);
      this.coalescer.dispose();
      try {
        this.snapshots.take(this.world, this.now());
      } catch (error) {
        this.logger.error({ err: error }, 'final snapshot failed');
      }
      this.db.close();
      this.logger.info({ reason }, 'hub stopped');
    })();
    return this.stopped;
  }

  // ---------------------------------------------------------------------------
  // HubPort
  // ---------------------------------------------------------------------------

  eventsAfter(afterSeq: number, limit: number): HubEvent[] | null {
    return this.store.readDelta(afterSeq, limit);
  }

  subscribe(listener: EventListener): () => void {
    return this.broadcaster.subscribe(listener);
  }

  execute(commandId: string, cmd: unknown): Promise<CommandOutcome> {
    if (this.stopping) {
      return Promise.resolve(errOutcome('shutting_down', 'the hub is shutting down'));
    }
    return this.commands.handle(commandId, cmd);
  }

  // ---------------------------------------------------------------------------
  // commit path
  // ---------------------------------------------------------------------------

  /** Stamp + persist `inputs` (through the coalescer). */
  commit(inputs: readonly HubEventInput[], causationId?: string): void {
    for (const input of inputs) {
      this.coalescer.push(causationId === undefined ? input : { ...input, causationId });
    }
  }

  /** Force buffered chunks out (tests / before snapshots). */
  flush(): void {
    this.coalescer.flushAll();
  }

  private persist(batch: HubEventInput[]): void {
    const events = this.store.append(batch);
    this.projector.apply(events);
    for (const event of events) this.afterCommit(event);
    this.broadcaster.publish(events);
    this.maybeSnapshot();
  }

  private afterCommit(event: HubEvent): void {
    if (event.type === 'agent.removed') {
      this.db.deleteAgentRuntime(event.agentId);
      this.forgetAgentEvents(event.agentId, event.seq);
      return;
    }
    if (!RUNTIME_EVENTS.has(event.type) || event.agentId === undefined) return;
    const agent = this.world.agents[event.agentId];
    if (agent === undefined) return;
    this.db.upsertAgentRuntime({
      agentId: agent.id,
      adapter: agent.adapter,
      kindId: agent.kindId,
      cwd: agent.cwd,
      sessionId: agent.sessionId,
      lastStatus: agent.status,
      updatedAt: event.ts,
    });
  }

  private forgetAgentEvents(agentId: AgentId, beforeSeq: number): void {
    const deleted = this.store.deleteAgentEvents(agentId, beforeSeq);
    this.logger.info({ agentId, deleted }, 'agent removed; its events were deleted');
    // Earlier snapshots still contain the agent; replace them with the current world.
    this.snapshots.take(this.world, this.now());
  }

  private maybeSnapshot(): void {
    try {
      if (this.snapshots.maybeTake(this.world, this.now())) {
        this.logger.debug({ seq: this.world.seq }, 'snapshot taken');
      }
    } catch (error) {
      this.logger.error({ err: error }, 'snapshot failed');
    }
  }

  // ---------------------------------------------------------------------------
  // command dispatch
  // ---------------------------------------------------------------------------

  private async run(cmd: HubCommand, ctx: CommandContext): Promise<JsonValue> {
    if (this.stopping) throw new HubError('shutting_down', 'the hub is shutting down');
    const causationId = ctx.commandId;
    switch (cmd.type) {
      case 'agent.spawn': {
        const { type: _type, ...rest } = cmd;
        const agentId = await this.agents.spawn(rest, causationId);
        return { agentId };
      }
      case 'agent.prompt':
        return { turnId: this.agents.prompt(cmd.agentId, cmd.blocks, causationId) };
      case 'agent.cancel':
        this.agents.cancel(cmd.agentId, causationId);
        return {};
      case 'agent.stop':
        this.agents.stop(cmd.agentId, causationId);
        return {};
      case 'agent.revive':
        await this.agents.revive(cmd.agentId, causationId);
        return {};
      case 'agent.remove':
        this.agents.remove(cmd.agentId, causationId);
        return {};
      case 'agent.rename':
        this.agents.rename(cmd.agentId, cmd.displayName, causationId);
        return {};
      case 'agent.setMode':
        await this.agents.setMode(cmd.agentId, cmd.modeId);
        return {};
      case 'permission.resolve':
        this.agents.resolvePermission(cmd.permissionId, cmd.choice, causationId);
        return {};
      case 'agent.getLogs':
        return { lines: this.agents.getLogs(cmd.agentId, cmd.lines) };
      case 'kinds.refresh': {
        const kinds = await this.catalog.refresh();
        this.commit([{ type: 'kinds.replaced', payload: { kinds } }], causationId);
        return { count: kinds.length };
      }
      case 'hub.shutdown': {
        const request = this.onShutdownRequested;
        if (request === undefined)
          throw new HubError('not_supported', 'this hub cannot be shut down remotely');
        setTimeout(request, 0);
        return {};
      }
    }
  }
}
