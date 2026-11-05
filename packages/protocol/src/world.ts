/**
 * World construction and invariant checking.
 */
import { WORLD_BOUNDS, type WorldBounds } from './limits.js';
import { MESSAGE_TEXT_MAX_CHARS } from './limits.js';
import { protectedToolCallIds } from './reducer/shared.js';
import type { World } from './schemas/world.js';

/** Version of the persisted `World` shape; bump together with `schemas/upcast.ts`. */
export const SCHEMA_VERSION = 1 as const;
/** Alias of {@link SCHEMA_VERSION} kept for the scaffold's consumers. */
export const WORLD_SCHEMA_VERSION = SCHEMA_VERSION;

export function emptyWorld(): World {
  return {
    schemaVersion: SCHEMA_VERSION,
    seq: 0,
    kinds: {},
    agents: {},
    turns: {},
    messages: {},
    toolCalls: {},
    permissions: {},
  };
}

const TURN_BOUND_STATUSES: ReadonlySet<string> = new Set([
  'busy',
  'awaiting_permission',
  'cancelling',
]);

/**
 * Returns a list of human-readable invariant violations (empty = healthy).
 * Used by tests after every reducer step and by the hub as a debug assertion.
 *
 * Bounds are "soft by protected set": the current/queued turns, tool calls
 * with a pending permission and running tool calls of the current turn are
 * never pruned, so the hard limit is `max + protected`.
 */
export function checkInvariants(world: World, bounds: WorldBounds = WORLD_BOUNDS): string[] {
  const problems: string[] = [];
  const fail = (msg: string): void => {
    problems.push(msg);
  };

  if (world.schemaVersion !== SCHEMA_VERSION) fail(`schemaVersion ${world.schemaVersion}`);
  if (world.seq < 0) fail(`negative seq ${world.seq}`);

  for (const [key, kind] of Object.entries(world.kinds)) {
    if (kind.id !== key) fail(`kind key ${key} !== id ${kind.id}`);
  }

  const pendingByAgent = new Map<string, number>();
  for (const [key, perm] of Object.entries(world.permissions)) {
    if (perm.id !== key) fail(`permission key ${key} !== id ${perm.id}`);
    if (!(perm.agentId in world.agents)) fail(`permission ${key} has unknown agent`);
    const toolCall = world.toolCalls[perm.toolCallId];
    if (!toolCall) fail(`permission ${key} references missing toolCall ${perm.toolCallId}`);
    else if (toolCall.agentId !== perm.agentId)
      fail(`permission ${key} and toolCall ${toolCall.id} disagree on agent`);
    if ((perm.state === 'pending') !== (perm.decision === null))
      fail(`permission ${key} state/decision mismatch`);
    if ((perm.state === 'resolved') !== (perm.resolvedAt !== null))
      fail(`permission ${key} resolvedAt mismatch`);
    if (perm.state === 'pending')
      pendingByAgent.set(perm.agentId, (pendingByAgent.get(perm.agentId) ?? 0) + 1);
  }

  for (const [key, turn] of Object.entries(world.turns)) {
    if (turn.id !== key) fail(`turn key ${key} !== id ${turn.id}`);
    const agent = world.agents[turn.agentId];
    if (!agent) fail(`turn ${key} has unknown agent`);
    else if (!agent.turnIds.includes(turn.id)) fail(`turn ${key} not listed on its agent`);
    if (turn.endedAt !== null && turn.stopReason === null)
      fail(`turn ${key} ended without stopReason`);
    if (turn.endedAt === null && turn.stopReason !== null)
      fail(`turn ${key} has stopReason but no endedAt`);
    if (
      turn.startedAt === null &&
      turn.endedAt !== null &&
      turn.stopReason !== 'cancelled' &&
      turn.stopReason !== 'error'
    ) {
      fail(`turn ${key} never started but ended with ${turn.stopReason}`);
    }
  }

  for (const [key, message] of Object.entries(world.messages)) {
    if (message.id !== key) fail(`message key ${key} !== id ${message.id}`);
    const agent = world.agents[message.agentId];
    if (!agent) fail(`message ${key} has unknown agent`);
    else if (!agent.messageIds.includes(message.id)) fail(`message ${key} not listed on its agent`);
    if (message.text.length > MESSAGE_TEXT_MAX_CHARS) fail(`message ${key} exceeds text cap`);
    if (message.complete !== (message.completedAt !== null))
      fail(`message ${key} complete/completedAt mismatch`);
  }

  for (const [key, toolCall] of Object.entries(world.toolCalls)) {
    if (toolCall.id !== key) fail(`toolCall key ${key} !== id ${toolCall.id}`);
    const agent = world.agents[toolCall.agentId];
    if (!agent) fail(`toolCall ${key} has unknown agent`);
    else if (!agent.toolCallIds.includes(toolCall.id))
      fail(`toolCall ${key} not listed on its agent`);
    if (!toolCall.id.startsWith(`${toolCall.agentId}:`))
      fail(`toolCall ${key} id does not embed its agent`);
    if (toolCall.permissionId !== null) {
      // A call may have several requests over time; the link points at the newest.
      const permission = world.permissions[toolCall.permissionId];
      if (!permission) {
        fail(`toolCall ${key} references missing permission ${toolCall.permissionId}`);
      } else if (permission.toolCallId !== toolCall.id) {
        fail(`toolCall ${key} links permission ${permission.id} of ${permission.toolCallId}`);
      }
    }
  }

  for (const [key, agent] of Object.entries(world.agents)) {
    if (agent.id !== key) fail(`agent key ${key} !== id ${agent.id}`);
    const inTurn = TURN_BOUND_STATUSES.has(agent.status);
    if (inTurn !== (agent.currentTurnId !== null)) {
      fail(`agent ${key}: status ${agent.status} but currentTurnId ${String(agent.currentTurnId)}`);
    }
    const pending = pendingByAgent.get(agent.id) ?? 0;
    if ((agent.status === 'awaiting_permission') !== pending > 0) {
      fail(`agent ${key}: status ${agent.status} with ${pending} pending permissions`);
    }
    if (agent.currentTurnId !== null) {
      const turn = world.turns[agent.currentTurnId];
      if (!turn) fail(`agent ${key}: currentTurnId missing from turns`);
      else if (turn.startedAt === null || turn.endedAt !== null)
        fail(`agent ${key}: current turn not running`);
    }
    for (const id of agent.queuedPrompts) {
      if (!agent.turnIds.includes(id)) fail(`agent ${key}: queued turn ${id} not in turnIds`);
      const turn = world.turns[id];
      if (!turn) fail(`agent ${key}: queued turn ${id} missing`);
      else if (turn.startedAt !== null || turn.endedAt !== null)
        fail(`agent ${key}: queued turn ${id} already started/ended`);
    }
    for (const id of agent.turnIds)
      if (world.turns[id]?.agentId !== agent.id) fail(`agent ${key}: turnIds has dangling ${id}`);
    for (const id of agent.messageIds)
      if (world.messages[id]?.agentId !== agent.id)
        fail(`agent ${key}: messageIds has dangling ${id}`);
    for (const id of agent.toolCallIds)
      if (world.toolCalls[id]?.agentId !== agent.id)
        fail(`agent ${key}: toolCallIds has dangling ${id}`);
    if (new Set(agent.turnIds).size !== agent.turnIds.length)
      fail(`agent ${key}: duplicate turnIds`);
    if (new Set(agent.messageIds).size !== agent.messageIds.length)
      fail(`agent ${key}: duplicate messageIds`);
    if (new Set(agent.toolCallIds).size !== agent.toolCallIds.length)
      fail(`agent ${key}: duplicate toolCallIds`);

    const protectedTurns = agent.queuedPrompts.length + (agent.currentTurnId === null ? 0 : 1);
    if (agent.turnIds.length > bounds.maxTurnsPerAgent + protectedTurns)
      fail(`agent ${key}: ${agent.turnIds.length} turns`);
    if (agent.messageIds.length > bounds.maxMessagesPerAgent)
      fail(`agent ${key}: ${agent.messageIds.length} messages`);
    const protectedToolCalls = protectedToolCallIds(world, agent).size;
    if (agent.toolCallIds.length > bounds.maxToolCallsPerAgent + protectedToolCalls)
      fail(`agent ${key}: ${agent.toolCallIds.length} toolCalls`);
  }

  return problems;
}
