/** Structural-sharing helpers used by every reducer module. */
import type { AgentId, PermissionId } from '../ids.js';
import type { Agent, Message, PermissionRequest, ToolCall, Turn, World } from '../schemas/world.js';

export function putAgent(world: World, agent: Agent): World {
  return { ...world, agents: { ...world.agents, [agent.id]: agent } };
}
export function putTurn(world: World, turn: Turn): World {
  return { ...world, turns: { ...world.turns, [turn.id]: turn } };
}
export function putMessage(world: World, message: Message): World {
  return { ...world, messages: { ...world.messages, [message.id]: message } };
}
export function putToolCall(world: World, toolCall: ToolCall): World {
  return { ...world, toolCalls: { ...world.toolCalls, [toolCall.id]: toolCall } };
}
export function putPermission(world: World, permission: PermissionRequest): World {
  return { ...world, permissions: { ...world.permissions, [permission.id]: permission } };
}

/** New record without `keys`; returns the same object when nothing was removed. */
export function omitKeys<V>(
  record: Readonly<Record<string, V>>,
  keys: ReadonlySet<string>,
): Record<string, V> {
  let removed = false;
  const next: Record<string, V> = {};
  for (const [key, value] of Object.entries(record)) {
    if (keys.has(key)) removed = true;
    else next[key] = value;
  }
  return removed ? next : record;
}

export function pendingPermissionsOf(world: World, agentId: AgentId): PermissionRequest[] {
  const out: PermissionRequest[] = [];
  for (const permission of Object.values(world.permissions)) {
    if (permission.agentId === agentId && permission.state === 'pending') out.push(permission);
  }
  return out;
}

/**
 * Tool calls that pruning must never drop, and that `checkInvariants` counts
 * on top of the per-agent bound: calls with a pending permission (the status
 * invariant needs them) and still-running calls of the current turn (their
 * next `toolCall.updated` would otherwise resurrect them as stubs).
 */
export function protectedToolCallIds(world: World, agent: Agent): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const permission of Object.values(world.permissions)) {
    if (permission.agentId === agent.id && permission.state === 'pending')
      ids.add(permission.toolCallId);
  }
  if (agent.currentTurnId !== null) {
    for (const id of agent.toolCallIds) {
      const toolCall = world.toolCalls[id];
      if (toolCall?.turnId !== agent.currentTurnId) continue;
      if (toolCall.status === 'pending' || toolCall.status === 'in_progress') ids.add(id);
    }
  }
  return ids;
}

export function hasPendingPermission(
  world: World,
  agentId: AgentId,
  except?: PermissionId,
): boolean {
  for (const permission of Object.values(world.permissions)) {
    if (
      permission.agentId === agentId &&
      permission.state === 'pending' &&
      permission.id !== except
    )
      return true;
  }
  return false;
}
