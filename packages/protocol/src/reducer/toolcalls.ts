import { parseToolCallId, type ToolCallId, type TurnId } from '../ids.js';
import type { HubEventOf, ToolCallPatch } from '../schemas/events.js';
import type { Agent, ToolCall, World } from '../schemas/world.js';
import { putAgent, putToolCall } from './shared.js';

/**
 * A tool-call id embeds its owner (`<agentId>:<acpId>`), so an event whose
 * `agentId` differs from the id's prefix is malformed and must not create or
 * patch a call. Cheap prefix check; `parseToolCallId` would say the same.
 */
export function ownsToolCall(agent: Agent, id: ToolCallId): boolean {
  return id.startsWith(`${agent.id}:`);
}

function listToolCall(world: World, agent: Agent, id: ToolCallId): World {
  return agent.toolCallIds.includes(id)
    ? world
    : putAgent(world, { ...agent, toolCallIds: [...agent.toolCallIds, id] });
}

function applyPatch(toolCall: ToolCall, patch: ToolCallPatch, ts: number): ToolCall {
  return {
    ...toolCall,
    ...(patch.title !== undefined && { title: patch.title }),
    ...(patch.name !== undefined && { name: patch.name }),
    ...(patch.kind !== undefined && { kind: patch.kind }),
    ...(patch.status !== undefined && { status: patch.status }),
    ...(patch.locations !== undefined && { locations: patch.locations }),
    ...(patch.content !== undefined && { content: patch.content }),
    ...(patch.rawInput !== undefined && { rawInput: patch.rawInput }),
    ...(patch.rawOutput !== undefined && { rawOutput: patch.rawOutput }),
    ...(patch.truncated !== undefined && {
      truncated: {
        rawInput: patch.truncated.rawInput ?? toolCall.truncated.rawInput,
        rawOutput: patch.truncated.rawOutput ?? toolCall.truncated.rawOutput,
      },
    }),
    updatedAt: ts,
  };
}

/**
 * Ensure a tool call exists; unknown ids get a stub (the hub also warns). The
 * returned world lists the call on its agent.
 */
export function ensureToolCall(
  world: World,
  agent: Agent,
  id: ToolCallId,
  turnId: TurnId | null | undefined,
  ts: number,
): { world: World; toolCall: ToolCall } {
  const existing = world.toolCalls[id];
  if (existing) return { world, toolCall: existing };
  const toolCall: ToolCall = {
    id,
    agentId: agent.id,
    turnId: turnId ?? agent.currentTurnId,
    acpId: parseToolCallId(id).acpToolCallId,
    title: 'Unknown tool call',
    kind: 'other',
    status: 'pending',
    locations: [],
    content: [],
    truncated: { rawInput: false, rawOutput: false },
    permissionId: null,
    createdAt: ts,
    updatedAt: ts,
  };
  return { world: putToolCall(listToolCall(world, agent, id), toolCall), toolCall };
}

export function onToolCallUpserted(world: World, event: HubEventOf<'toolCall.upserted'>): World {
  const agent = world.agents[event.agentId];
  if (!agent) return world;
  const { toolCallId, ...fields } = event.payload;
  if (!ownsToolCall(agent, toolCallId)) return world;
  const existing = world.toolCalls[toolCallId];
  if (existing && existing.agentId !== agent.id) return world;
  const toolCall: ToolCall = {
    ...fields,
    id: toolCallId,
    agentId: agent.id,
    permissionId: existing?.permissionId ?? null,
    createdAt: existing?.createdAt ?? event.ts,
    updatedAt: event.ts,
  };
  return putToolCall(listToolCall(world, agent, toolCallId), toolCall);
}

export function onToolCallUpdated(world: World, event: HubEventOf<'toolCall.updated'>): World {
  const agent = world.agents[event.agentId];
  if (!agent) return world;
  const { toolCallId, turnId, patch } = event.payload;
  if (!ownsToolCall(agent, toolCallId)) return world;
  const known = world.toolCalls[toolCallId];
  if (known && known.agentId !== agent.id) return world;
  const ensured = ensureToolCall(world, agent, toolCallId, turnId, event.ts);
  return putToolCall(ensured.world, applyPatch(ensured.toolCall, patch, event.ts));
}

export function onToolCallCancelledByClient(
  world: World,
  event: HubEventOf<'toolCall.cancelledByClient'>,
): World {
  const toolCall = world.toolCalls[event.payload.toolCallId];
  if (toolCall?.agentId !== event.agentId) return world;
  if (toolCall.status !== 'pending' && toolCall.status !== 'in_progress') return world;
  return putToolCall(world, { ...toolCall, status: 'cancelled', updatedAt: event.ts });
}

/** Mark still-running tool calls of `turnId` as `cancelled` (the turn ended abnormally). */
export function cancelLiveToolCalls(world: World, agent: Agent, turnId: TurnId, ts: number): World {
  let next = world;
  for (const id of agent.toolCallIds) {
    const toolCall = next.toolCalls[id];
    if (toolCall?.turnId !== turnId) continue;
    if (toolCall.status !== 'pending' && toolCall.status !== 'in_progress') continue;
    next = putToolCall(next, { ...toolCall, status: 'cancelled', updatedAt: ts });
  }
  return next;
}
