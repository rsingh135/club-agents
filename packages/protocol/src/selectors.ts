/**
 * Derived, never-stored views over `World`. All are pure functions of the
 * world; `agentFacts` is the coarse feed the game consumes (field names match
 * `packages/web/src/game/bridge.ts` `AgentFacts`).
 */
import type { AgentId, TurnId } from './ids.js';
import type {
  Agent,
  AgentStatus,
  Message,
  PermissionRequest,
  ToolCall,
  ToolKind,
  World,
} from './schemas/world.js';

export type Activity =
  'thinking' | 'typing' | `tool:${ToolKind}` | 'waiting' | 'sleeping' | 'ghost';

export interface AgentFacts {
  id: string;
  kindId: string;
  displayName: string;
  /** Body tint, 0xRRGGBB. */
  color: number;
  /** Deterministic per-agent seed (spawn position jitter, wander RNG). */
  seed: number;
  status: AgentStatus;
  activeToolKind: ToolKind | null;
  isThinking: boolean;
  isTyping: boolean;
  hasPlan: boolean;
  planDone: number;
  planTotal: number;
  /** 0..100, or null when the agent reports no usage. */
  usagePct: number | null;
  pendingPermissionId: string | null;
}

export interface Utterance {
  messageId: string;
  text: string;
  role: 'agent' | 'thought';
  completedAt: number | null;
}

const GHOST: ReadonlySet<AgentStatus> = new Set(['stopped', 'crashed', 'error', 'detached']);
const WORKING: ReadonlySet<AgentStatus> = new Set(['busy', 'cancelling']);

/** Most recent pending/in-progress tool call of the agent's current turn, or null. */
export function activeToolCall(agent: Agent, world: World): ToolCall | null {
  if (agent.currentTurnId === null) return null;
  for (let i = agent.toolCallIds.length - 1; i >= 0; i -= 1) {
    const id = agent.toolCallIds[i];
    const toolCall = id === undefined ? undefined : world.toolCalls[id];
    if (toolCall?.turnId !== agent.currentTurnId) continue;
    if (toolCall.status === 'pending' || toolCall.status === 'in_progress') return toolCall;
  }
  return null;
}

/** Most recent still-streaming agent/thought message of the current turn, or null. */
export function openUtterance(agent: Agent, world: World): Message | null {
  if (agent.currentTurnId === null) return null;
  for (let i = agent.messageIds.length - 1; i >= 0; i -= 1) {
    const id = agent.messageIds[i];
    const message = id === undefined ? undefined : world.messages[id];
    if (message?.turnId !== agent.currentTurnId || message.complete) continue;
    if (message.role === 'agent' || message.role === 'thought') return message;
  }
  return null;
}

export function usagePct(agent: Agent): number | null {
  const usage = agent.usage;
  if (!usage || usage.size <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((usage.used / usage.size) * 100)));
}

/** Pending permission requests, oldest first (then by id for stable ordering). */
export function pendingPermissions(world: World): PermissionRequest[] {
  const out: PermissionRequest[] = [];
  for (const permission of Object.values(world.permissions)) {
    if (permission.state === 'pending') out.push(permission);
  }
  return out.sort(
    (a, b) => a.requestedAt - b.requestedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export function pendingPermissionsForAgent(agentId: AgentId, world: World): PermissionRequest[] {
  return pendingPermissions(world).filter((permission) => permission.agentId === agentId);
}

/** Drives the penguin animation; not stored. */
export function activity(agent: Agent, world: World): Activity {
  if (GHOST.has(agent.status)) return 'ghost';
  if (agent.status === 'awaiting_permission') return 'waiting';
  if (!WORKING.has(agent.status)) return 'sleeping';
  const toolCall = activeToolCall(agent, world);
  if (toolCall) return `tool:${toolCall.kind}`;
  const message = openUtterance(agent, world);
  return message?.role === 'agent' ? 'typing' : 'thinking';
}

function factsOf(agent: Agent, world: World, pendingPermissionId: string | null): AgentFacts {
  const toolCall = activeToolCall(agent, world);
  const message = toolCall ? null : openUtterance(agent, world);
  const working = WORKING.has(agent.status);
  let planDone = 0;
  for (const entry of agent.plan) if (entry.status === 'completed') planDone += 1;
  return {
    id: agent.id,
    kindId: agent.kindId,
    displayName: agent.displayName,
    color: agent.appearance.color,
    seed: agent.appearance.seed,
    status: agent.status,
    activeToolKind: toolCall?.kind ?? null,
    isThinking: working && !toolCall && (message === null || message.role === 'thought'),
    isTyping: working && !toolCall && message?.role === 'agent',
    hasPlan: agent.plan.length > 0,
    planDone,
    planTotal: agent.plan.length,
    usagePct: usagePct(agent),
    pendingPermissionId,
  };
}

/** One entry per agent, in world (spawn) order. */
export function agentFacts(world: World): AgentFacts[] {
  const firstPending = new Map<string, string>();
  for (const permission of pendingPermissions(world)) {
    if (!firstPending.has(permission.agentId)) firstPending.set(permission.agentId, permission.id);
  }
  return Object.values(world.agents).map((agent) =>
    factsOf(agent, world, firstPending.get(agent.id) ?? null),
  );
}

export function messagesForAgent(agentId: AgentId, world: World): Message[] {
  const agent = world.agents[agentId];
  if (!agent) return [];
  const out: Message[] = [];
  for (const id of agent.messageIds) {
    const message = world.messages[id];
    if (message) out.push(message);
  }
  return out;
}

export function toolCallsForTurn(turnId: TurnId, world: World): ToolCall[] {
  const turn = world.turns[turnId];
  const agent = turn ? world.agents[turn.agentId] : undefined;
  if (!agent) return [];
  const out: ToolCall[] = [];
  for (const id of agent.toolCallIds) {
    const toolCall = world.toolCalls[id];
    if (toolCall?.turnId === turnId) out.push(toolCall);
  }
  return out;
}

/** Latest agent/thought message (complete or not), for the speech bubble. */
export function latestUtterance(agentId: AgentId, world: World): Utterance | null {
  const agent = world.agents[agentId];
  if (!agent) return null;
  for (let i = agent.messageIds.length - 1; i >= 0; i -= 1) {
    const id = agent.messageIds[i];
    const message = id === undefined ? undefined : world.messages[id];
    if (!message || (message.role !== 'agent' && message.role !== 'thought')) continue;
    return {
      messageId: message.id,
      text: message.text,
      role: message.role,
      completedAt: message.completedAt,
    };
  }
  return null;
}
