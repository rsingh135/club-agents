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
