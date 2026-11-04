import type { AgentId, TurnId } from '../ids.js';
import type { HubEventOf } from '../schemas/events.js';
import type { PermissionCancelReason, PermissionRequest, World } from '../schemas/world.js';
import { hasPendingPermission, putAgent, putPermission, putToolCall } from './shared.js';
import { ensureToolCall } from './toolcalls.js';
import { setStatus, transition } from './transitions.js';

function cancelled(
  permission: PermissionRequest,
  reason: PermissionCancelReason,
  ts: number,
): PermissionRequest {
  return {
    ...permission,
    state: 'resolved',
    decision: { type: 'cancelled', reason },
    resolvedAt: ts,
  };
}

/**
 * A request is only kept `pending` while the agent is `busy` (→
 * `awaiting_permission`) or already `awaiting_permission`. In any other
 * status the hub has already cancelled it (or will), so it is stored resolved
 * as `cancelled/turn_cancelled`; the later `permission.resolved` is a no-op.
 */
export function onPermissionRequested(
  world: World,
  event: HubEventOf<'permission.requested'>,
): World {
  const agent = world.agents[event.agentId];
  if (!agent) return world;
  const { permissionId, toolCallId, turnId, options } = event.payload;
  if (world.permissions[permissionId]) return world;
  const known = world.toolCalls[toolCallId];
  if (known && known.agentId !== agent.id) return world;

  const ensured = ensureToolCall(world, agent, toolCallId, turnId, event.ts);
  let next = ensured.world;
  // Only the latest request stays attached to the call; drop a superseded one.
  const previous = ensured.toolCall.permissionId;
  if (previous !== null && previous !== permissionId) {
    const { [previous]: _dropped, ...rest } = next.permissions;
    next = { ...next, permissions: rest };
  }
  next = putToolCall(next, { ...ensured.toolCall, permissionId, updatedAt: event.ts });

  const pending: PermissionRequest = {
    id: permissionId,
    agentId: agent.id,
    toolCallId,
    turnId: turnId ?? ensured.toolCall.turnId,
    options,
    state: 'pending',
    decision: null,
    requestedAt: event.ts,
    resolvedAt: null,
  };
  const current = next.agents[agent.id] ?? agent;
  const admissible = current.status === 'busy' || current.status === 'awaiting_permission';
  if (!admissible) return putPermission(next, cancelled(pending, 'turn_cancelled', event.ts));
  next = putPermission(next, pending);
  return putAgent(
    next,
    setStatus(current, transition(current.status, 'permission.requested'), event.ts),
  );
}

export function onPermissionResolved(
  world: World,
  event: HubEventOf<'permission.resolved'>,
): World {
  const permission = world.permissions[event.payload.permissionId];
  if (permission?.agentId !== event.agentId || permission.state !== 'pending') return world;
  let next = putPermission(world, {
    ...permission,
    state: 'resolved',
    decision: event.payload.decision,
    resolvedAt: event.ts,
  });
  const agent = next.agents[permission.agentId];
  if (agent?.status === 'awaiting_permission' && !hasPendingPermission(next, agent.id)) {
    next = putAgent(
      next,
      setStatus(agent, transition(agent.status, 'permission.resolved'), event.ts),
    );
  }
  return next;
}

/**
 * Cancel every pending permission of `agentId` (optionally only those of one
 * turn). Does not touch the agent's status; callers do.
 */
export function settlePendingPermissions(
  world: World,
  agentId: AgentId,
  reason: PermissionCancelReason,
  ts: number,
  turnId?: TurnId | null,
): World {
  let next = world;
  for (const permission of Object.values(world.permissions)) {
    if (permission.agentId !== agentId || permission.state !== 'pending') continue;
    if (turnId !== undefined && permission.turnId !== turnId) continue;
    next = putPermission(next, cancelled(permission, reason, ts));
  }
  return next;
}
