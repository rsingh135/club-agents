/**
 * `reduce(world, event)`: pure, total, structurally sharing.
 *
 * - Pure: no clocks, no ids minted; every timestamp comes from `event.ts`.
 * - Total: never throws for any `HubEvent`. Events that do not apply to the
 *   current state (unknown agent, inadmissible status transition, already
 *   ended turn, ...) are ignored and only `seq` advances.
 * - Structurally sharing: untouched entities keep their identity, so UI
 *   selectors can use reference equality.
 *
 * The single exception to "never throws" is {@link SeqGapError}: the caller
 * must feed events in order (`event.seq === world.seq + 1`). A gap means the
 * client missed events and has to resynchronise with a snapshot.
 */
import { WORLD_BOUNDS, type WorldBounds } from '../limits.js';
import type { HubEvent } from '../schemas/events.js';
import type { AgentKind, World } from '../schemas/world.js';
import {
  onAgentCommandsReplaced,
  onAgentCompaction,
  onAgentConfigOptionsReplaced,
  onAgentDetached,
  onAgentError,
  onAgentExited,
  onAgentInfoUpdated,
  onAgentModeChanged,
  onAgentPlanReplaced,
  onAgentReady,
  onAgentRemoved,
  onAgentRenamed,
  onAgentSpawned,
  onAgentStopRequested,
  onAgentUsageUpdated,
  onTurnCancelRequested,
  onTurnEnded,
  onTurnQueued,
  onTurnStarted,
} from './agents.js';
import { onMessageAppended, onMessageBlockAdded, onMessageCompleted } from './messages.js';
import { onPermissionRequested, onPermissionResolved } from './permissions.js';
import { prune } from './prune.js';
import { onToolCallCancelledByClient, onToolCallUpdated, onToolCallUpserted } from './toolcalls.js';

export class SeqGapError extends Error {
  readonly expected: number;
  readonly actual: number;
  constructor(expected: number, actual: number) {
    super(`event seq gap: expected ${expected}, got ${actual}`);
    this.name = 'SeqGapError';
    this.expected = expected;
    this.actual = actual;
  }
}

export interface ReduceOptions {
  /** Per-agent world bounds; defaults to `WORLD_BOUNDS`. Tests use smaller values. */
  readonly bounds?: WorldBounds;
}

function replaceKinds(world: World, kinds: readonly AgentKind[]): World {
  const next: World['kinds'] = {};
  for (const kind of kinds) next[kind.id] = kind;
  return { ...world, kinds: next };
}

function apply(world: World, event: HubEvent): World {
  switch (event.type) {
    case 'kinds.replaced':
      return replaceKinds(world, event.payload.kinds);
    case 'agent.spawned':
      return onAgentSpawned(world, event);
    case 'agent.ready':
      return onAgentReady(world, event);
    case 'agent.error':
      return onAgentError(world, event);
    case 'agent.stopRequested':
      return onAgentStopRequested(world, event);
    case 'agent.exited':
      return onAgentExited(world, event);
    case 'agent.detached':
      return onAgentDetached(world, event);
    case 'agent.removed':
      return onAgentRemoved(world, event);
    case 'agent.renamed':
      return onAgentRenamed(world, event);
    case 'agent.modeChanged':
      return onAgentModeChanged(world, event);
    case 'agent.commandsReplaced':
      return onAgentCommandsReplaced(world, event);
    case 'agent.configOptionsReplaced':
      return onAgentConfigOptionsReplaced(world, event);
    case 'agent.infoUpdated':
      return onAgentInfoUpdated(world, event);
    case 'agent.planReplaced':
      return onAgentPlanReplaced(world, event);
    case 'agent.usageUpdated':
      return onAgentUsageUpdated(world, event);
    case 'agent.notice':
      return world;
    case 'agent.compaction':
      return onAgentCompaction(world, event);
    case 'turn.queued':
      return onTurnQueued(world, event);
    case 'turn.started':
      return onTurnStarted(world, event);
    case 'turn.cancelRequested':
      return onTurnCancelRequested(world, event);
    case 'turn.ended':
      return onTurnEnded(world, event);
    case 'message.appended':
      return onMessageAppended(world, event);
    case 'message.blockAdded':
      return onMessageBlockAdded(world, event);
    case 'message.completed':
      return onMessageCompleted(world, event);
    case 'toolCall.upserted':
      return onToolCallUpserted(world, event);
    case 'toolCall.updated':
      return onToolCallUpdated(world, event);
    case 'toolCall.cancelledByClient':
      return onToolCallCancelledByClient(world, event);
    case 'permission.requested':
      return onPermissionRequested(world, event);
    case 'permission.resolved':
      return onPermissionResolved(world, event);
    case 'hub.started':
    case 'hub.stopping':
      return world;
    default: {
      // Exhaustiveness: a new event type fails to compile here. At runtime an
      // unknown type (newer hub, older client) is ignored rather than thrown.
      const _exhaustive: never = event;
      return world;
    }
  }
}

/**
 * Apply one event. Throws {@link SeqGapError} iff `event.seq !== world.seq + 1`;
 * never throws otherwise.
 */
export function reduce(world: World, event: HubEvent, options?: ReduceOptions): World {
  const expected = world.seq + 1;
  if (event.seq !== expected) throw new SeqGapError(expected, event.seq);
  let next = apply(world, event);
  if (event.agentId !== undefined)
    next = prune(next, event.agentId, options?.bounds ?? WORLD_BOUNDS);
  return { ...next, seq: event.seq };
}

/** Fold a contiguous event list onto `world`. */
export function replay(world: World, events: Iterable<HubEvent>, options?: ReduceOptions): World {
  let next = world;
  for (const event of events) next = reduce(next, event, options);
  return next;
}
