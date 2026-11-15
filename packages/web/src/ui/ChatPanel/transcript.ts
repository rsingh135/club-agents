/**
 * Transcript model: the selected agent's turns with their messages and tool
 * calls interleaved. Messages carry no timestamp, but their ids are ULIDs
 * (hub clock at first chunk) so we decode the time prefix to order them
 * against tool calls' `createdAt`.
 */
import type { Agent, Message, ToolCall, Turn, TurnId, World } from '@club-agents/protocol';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Millisecond timestamp encoded in a `<prefix>_<ULID>` id, or 0 when unreadable. */
export function ulidTime(id: string): number {
  const underscore = id.indexOf('_');
  const ulid = underscore === -1 ? id : id.slice(underscore + 1);
  if (ulid.length !== 26) return 0;
  let time = 0;
  for (let i = 0; i < 10; i += 1) {
    const value = CROCKFORD.indexOf(ulid.charAt(i));
    if (value === -1) return 0;
    time = time * 32 + value;
  }
  return time;
}

export type TranscriptItem =
  | { kind: 'message'; message: Message; order: number }
  | { kind: 'toolCall'; toolCall: ToolCall; order: number };

export interface TurnGroup {
  /** `null` groups items whose turn is unknown (pruned turn or none). */
  turn: Turn | null;
  items: TranscriptItem[];
}

export type Row =
  | { type: 'turn'; key: string; turn: Turn | null; count: number }
  | { type: 'item'; key: string; item: TranscriptItem };

function byOrder(a: TranscriptItem, b: TranscriptItem): number {
  if (a.order !== b.order) return a.order - b.order;
  // Same tick: messages before tool calls (the chunk that announced the call).
  if (a.kind !== b.kind) return a.kind === 'message' ? -1 : 1;
  return 0;
}

/** What a transcript reads from an agent and from the world. */
export type TranscriptAgent = Pick<Agent, 'turnIds' | 'messageIds' | 'toolCallIds'>;
export type TranscriptWorld = Pick<World, 'turns' | 'messages' | 'toolCalls'>;

/**
 * Everything the transcript depends on, as identities: the agent's id lists and
 * the objects they point at. Two sources are equal when every reference is,
 * which (with the structurally sharing reducer) means "nothing this transcript
 * shows changed", however busy other agents are.
 */
export interface TranscriptSource {
  readonly turnIds: Agent['turnIds'];
  readonly messageIds: Agent['messageIds'];
  readonly toolCallIds: Agent['toolCallIds'];
  readonly turns: ReadonlyArray<Turn | undefined>;
  readonly messages: ReadonlyArray<Message | undefined>;
  readonly toolCalls: ReadonlyArray<ToolCall | undefined>;
}

export function transcriptSourceOf(
  agent: TranscriptAgent | undefined,
  world: TranscriptWorld,
): TranscriptSource | null {
  if (!agent) return null;
  return {
    turnIds: agent.turnIds,
    messageIds: agent.messageIds,
    toolCallIds: agent.toolCallIds,
    turns: agent.turnIds.map((id) => world.turns[id]),
    messages: agent.messageIds.map((id) => world.messages[id]),
    toolCalls: agent.toolCallIds.map((id) => world.toolCalls[id]),
  };
}

function sameRefs<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
}

export function transcriptSourceEqual(
  a: TranscriptSource | null,
  b: TranscriptSource | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    sameRefs(a.turns, b.turns) &&
    sameRefs(a.messages, b.messages) &&
    sameRefs(a.toolCalls, b.toolCalls) &&
    sameRefs(a.turnIds, b.turnIds) &&
    sameRefs(a.messageIds, b.messageIds) &&
    sameRefs(a.toolCallIds, b.toolCallIds)
  );
}

/** Rows are rebuilt as new objects; this compares what a row actually renders. */
export function rowEqual(a: Row, b: Row): boolean {
  if (a.type === 'turn' || b.type === 'turn') {
    return a.type === 'turn' && b.type === 'turn' && a.turn === b.turn && a.count === b.count;
  }
  if (a.item.kind === 'message' || b.item.kind === 'message') {
    return (
      a.item.kind === 'message' && b.item.kind === 'message' && a.item.message === b.item.message
    );
  }
  return a.item.toolCall === b.item.toolCall;
}

export function buildTranscript(agent: TranscriptAgent, world: TranscriptWorld): TurnGroup[] {
  const groups = new Map<string, TurnGroup>();
  const groupFor = (turnId: TurnId | null): TurnGroup => {
    const key = turnId ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { turn: turnId === null ? null : (world.turns[turnId] ?? null), items: [] };
      groups.set(key, group);
    }
    return group;
  };
  // Seed in turn order so groups render chronologically even when empty.
  for (const id of agent.turnIds) groupFor(id);
  for (const id of agent.messageIds) {
    const message = world.messages[id];
    if (!message) continue;
    groupFor(message.turnId).items.push({ kind: 'message', message, order: ulidTime(message.id) });
  }
  for (const id of agent.toolCallIds) {
    const toolCall = world.toolCalls[id];
    if (!toolCall) continue;
    groupFor(toolCall.turnId).items.push({ kind: 'toolCall', toolCall, order: toolCall.createdAt });
  }
  const out: TurnGroup[] = [];
  for (const group of groups.values()) {
    if (group.items.length === 0 && group.turn === null) continue;
    group.items.sort(byOrder);
    out.push(group);
  }
  return out.sort((a, b) => {
    const at = a.turn?.queuedAt ?? a.items[0]?.order ?? 0;
    const bt = b.turn?.queuedAt ?? b.items[0]?.order ?? 0;
    return at - bt;
  });
}

export function flattenRows(groups: readonly TurnGroup[]): Row[] {
  const rows: Row[] = [];
  groups.forEach((group, index) => {
    const turnKey = group.turn?.id ?? `orphan-${index}`;
    rows.push({
      type: 'turn',
      key: `turn:${turnKey}`,
      turn: group.turn,
      count: group.items.length,
    });
    for (const item of group.items) {
      rows.push({
        type: 'item',
        key: item.kind === 'message' ? `m:${item.message.id}` : `t:${item.toolCall.id}`,
        item,
      });
    }
  });
  return rows;
}
