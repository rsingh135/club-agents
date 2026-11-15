import type { AgentId, TurnId } from '../ids.js';
import { MAX_MESSAGE_BLOCKS, MESSAGE_TEXT_MAX_CHARS } from '../limits.js';
import type { HubEventOf } from '../schemas/events.js';
import type { Agent, Message, World } from '../schemas/world.js';
import { putAgent, putMessage } from './shared.js';

function create(
  agent: Agent,
  id: Message['id'],
  turnId: TurnId | null,
  role: Message['role'],
  text: string,
): Message {
  return {
    id,
    agentId: agent.id,
    turnId,
    role,
    text: text.slice(0, MESSAGE_TEXT_MAX_CHARS),
    blocks: [],
    complete: false,
    completedAt: null,
    truncated: text.length > MESSAGE_TEXT_MAX_CHARS,
  };
}

function list(world: World, agent: Agent, id: Message['id']): World {
  return putAgent(world, { ...agent, messageIds: [...agent.messageIds, id] });
}

export function onMessageAppended(world: World, event: HubEventOf<'message.appended'>): World {
  const agent = world.agents[event.agentId];
  if (!agent) return world;
  const { messageId, turnId, role, text } = event.payload;
  const existing = world.messages[messageId];
  if (!existing) {
    return putMessage(list(world, agent, messageId), create(agent, messageId, turnId, role, text));
  }
  // Completion is final: the hub mints a new messageId for later chunks.
  if (existing.agentId !== agent.id || existing.complete) return world;
  if (existing.truncated || text.length === 0) return world;
  const room = MESSAGE_TEXT_MAX_CHARS - existing.text.length;
  if (text.length <= room) return putMessage(world, { ...existing, text: existing.text + text });
  return putMessage(world, {
    ...existing,
    text: existing.text + text.slice(0, room),
    truncated: true,
  });
}

export function onMessageBlockAdded(world: World, event: HubEventOf<'message.blockAdded'>): World {
  const agent = world.agents[event.agentId];
  if (!agent) return world;
  const { messageId, turnId, role, block } = event.payload;
  const existing = world.messages[messageId];
  if (!existing) {
    const message = create(agent, messageId, turnId, role, '');
    return putMessage(list(world, agent, messageId), { ...message, blocks: [block] });
  }
  if (existing.agentId !== agent.id || existing.complete) return world;
  if (existing.blocks.length >= MAX_MESSAGE_BLOCKS) return world;
  return putMessage(world, { ...existing, blocks: [...existing.blocks, block] });
}

export function onMessageCompleted(world: World, event: HubEventOf<'message.completed'>): World {
  const message = world.messages[event.payload.messageId];
  if (message?.agentId !== event.agentId || message.complete) return world;
  return putMessage(world, { ...message, complete: true, completedAt: event.ts });
}

/** Mark every open message of `turnId` complete (turn ended / agent gone). */
export function completeTurnMessages(
  world: World,
  agentId: AgentId,
  turnId: TurnId,
  ts: number,
): World {
  const agent = world.agents[agentId];
  if (!agent) return world;
  let next = world;
  for (const id of agent.messageIds) {
    const message = next.messages[id];
    if (message?.turnId === turnId && !message.complete) {
      next = putMessage(next, { ...message, complete: true, completedAt: ts });
    }
  }
  return next;
}
