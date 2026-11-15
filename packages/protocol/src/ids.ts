/**
 * Branded identifiers.
 *
 * Hub-generated ids are `<prefix>_<ULID>`; the ULID is monotonic within a
 * process so ids sort by creation order. Tool-call ids are composite
 * (`<agentId>:<acpToolCallId>`) because ACP tool-call ids are only unique per
 * session.
 */
import { monotonicFactory } from 'ulid';
import { z } from 'zod';

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const ULID_LENGTH = 26;

export const ID_PREFIXES = {
  agent: 'ag',
  turn: 'tn',
  message: 'msg',
  permission: 'pm',
} as const;

export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];

const ulidId = (prefix: IdPrefix) =>
  z.string().regex(new RegExp(`^${prefix}_${ULID}$`), `expected ${prefix}_<ULID>`);

export const AgentIdSchema = ulidId(ID_PREFIXES.agent).brand<'AgentId'>();
export const TurnIdSchema = ulidId(ID_PREFIXES.turn).brand<'TurnId'>();
export const MessageIdSchema = ulidId(ID_PREFIXES.message).brand<'MessageId'>();
export const PermissionIdSchema = ulidId(ID_PREFIXES.permission).brand<'PermissionId'>();

export type AgentId = z.infer<typeof AgentIdSchema>;
export type TurnId = z.infer<typeof TurnIdSchema>;
export type MessageId = z.infer<typeof MessageIdSchema>;
export type PermissionId = z.infer<typeof PermissionIdSchema>;

/** Agent-kind ids come from the ACP registry (`claude-acp`, `codex-acp`, ...) or the user. */
export const KindIdSchema = z.string().min(1).max(200).brand<'KindId'>();
export type KindId = z.infer<typeof KindIdSchema>;

/** `${agentId}:${acpToolCallId}` — see {@link toolCallId}. */
export const ToolCallIdSchema = z
  .string()
  .regex(new RegExp(`^${ID_PREFIXES.agent}_${ULID}:[\\s\\S]+$`), 'expected <agentId>:<acpId>')
  .brand<'ToolCallId'>();
export type ToolCallId = z.infer<typeof ToolCallIdSchema>;

interface IdByPrefix {
  ag: AgentId;
  tn: TurnId;
  msg: MessageId;
  pm: PermissionId;
}

const nextUlid = monotonicFactory();

/** Mint a fresh hub id: `<prefix>_<ULID>`. */
export function newId<P extends IdPrefix>(prefix: P): IdByPrefix[P] {
  // The brand is purely nominal; the string provably matches the schema.
  return `${prefix}_${nextUlid()}` as IdByPrefix[P];
}

/** Compose the world-unique tool-call id from the owning agent and ACP's per-session id. */
export function toolCallId(agentId: AgentId, acpToolCallId: string): ToolCallId {
  return `${agentId}:${acpToolCallId}` as ToolCallId;
}

/** Inverse of {@link toolCallId}. */
export function parseToolCallId(id: ToolCallId): { agentId: AgentId; acpToolCallId: string } {
  const split = ID_PREFIXES.agent.length + 1 + ULID_LENGTH;
  return {
    agentId: id.slice(0, split) as AgentId,
    acpToolCallId: id.slice(split + 1),
  };
}

/** Brand a registry / user kind id after validating it. Throws on invalid input. */
export function asKindId(id: string): KindId {
  return KindIdSchema.parse(id);
}
