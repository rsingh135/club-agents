/**
 * Deterministic per-agent bounds. Oldest entries go first; the current and
 * queued turns, tool calls with a pending permission and still-running tool
 * calls of the current turn are protected (see `protectedToolCallIds`), so the
 * hard cap is `max + protected`.
 *
 * Independent bounds: a message or tool call may outlive its turn's record.
 * A pruned tool call takes its (resolved) permissions with it.
 */
import type { AgentId } from '../ids.js';
import type { WorldBounds } from '../limits.js';
import type { World } from '../schemas/world.js';
import { omitKeys, protectedToolCallIds, putAgent } from './shared.js';

export function prune(world: World, agentId: AgentId, bounds: WorldBounds): World {
  const agent = world.agents[agentId];
  if (!agent) return world;
  let next = world;
  let current = agent;

  const turnExcess = current.turnIds.length - bounds.maxTurnsPerAgent;
  if (turnExcess > 0) {
    const protectedIds = new Set<string>(current.queuedPrompts);
    if (current.currentTurnId !== null) protectedIds.add(current.currentTurnId);
    const victims = new Set<string>();
    for (const id of current.turnIds) {
      if (victims.size >= turnExcess) break;
      if (protectedIds.has(id)) continue;
      const turn = next.turns[id];
      if (turn?.endedAt === null) continue;
      victims.add(id);
    }
    if (victims.size > 0) {
      next = { ...next, turns: omitKeys(next.turns, victims) };
      current = { ...current, turnIds: current.turnIds.filter((id) => !victims.has(id)) };
    }
  }

  const messageExcess = current.messageIds.length - bounds.maxMessagesPerAgent;
  if (messageExcess > 0) {
    const victims = new Set<string>(current.messageIds.slice(0, messageExcess));
    next = { ...next, messages: omitKeys(next.messages, victims) };
    current = { ...current, messageIds: current.messageIds.slice(messageExcess) };
  }

  const toolCallExcess = current.toolCallIds.length - bounds.maxToolCallsPerAgent;
  if (toolCallExcess > 0) {
    const protectedIds = protectedToolCallIds(next, current);
    const victims = new Set<string>();
    for (const id of current.toolCallIds) {
      if (victims.size >= toolCallExcess) break;
      if (protectedIds.has(id)) continue;
      victims.add(id);
    }
    if (victims.size > 0) {
      const permissionVictims = new Set<string>();
      for (const permission of Object.values(next.permissions)) {
        if (permission.agentId === current.id && victims.has(permission.toolCallId))
          permissionVictims.add(permission.id);
      }
      next = {
        ...next,
        toolCalls: omitKeys(next.toolCalls, victims),
        permissions: omitKeys(next.permissions, permissionVictims),
      };
      current = { ...current, toolCallIds: current.toolCallIds.filter((id) => !victims.has(id)) };
    }
  }

  return current === agent ? next : putAgent(next, current);
}
