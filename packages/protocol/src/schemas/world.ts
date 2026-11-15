/**
 * Domain entities and the `World` aggregate. Everything here is plain JSON:
 * the hub snapshots it to SQLite and the browser receives it over the wire.
 */
import { z } from 'zod';

import {
  AgentIdSchema,
  KindIdSchema,
  MessageIdSchema,
  PermissionIdSchema,
  ToolCallIdSchema,
  TurnIdSchema,
} from '../ids.js';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/** Monotonic event sequence number; `0` = empty world. */
export const SeqSchema = z.int().min(0);
/** Milliseconds since the Unix epoch. */
export const TimestampSchema = z.int().min(0);

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Any JSON-serialisable value (rejects `undefined`, functions, NaN, ±Infinity). */
export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

// ---------------------------------------------------------------------------
// Content (mirrors ACP content blocks, trimmed to what the UI renders)
// ---------------------------------------------------------------------------

export const ContentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image'),
    mimeType: z.string(),
    data: z.string().optional(),
    uri: z.string().optional(),
  }),
  z.object({ type: z.literal('audio'), mimeType: z.string(), data: z.string() }),
  z.object({
    type: z.literal('resource_link'),
    uri: z.string(),
    name: z.string(),
    mimeType: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    size: z.int().min(0).optional(),
  }),
  z.object({
    type: z.literal('resource'),
    resource: z.object({
      uri: z.string(),
      mimeType: z.string().optional(),
      text: z.string().optional(),
      blob: z.string().optional(),
    }),
  }),
]);
export type ContentBlock = z.infer<typeof ContentBlockSchema>;

// ---------------------------------------------------------------------------
// AgentKind
// ---------------------------------------------------------------------------

export const LaunchSpecSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('npx'), package: z.string().min(1), args: z.array(z.string()) }),
  z.object({ type: z.literal('binary'), cmd: z.string().min(1), args: z.array(z.string()) }),
  z.object({ type: z.literal('command'), cmd: z.string().min(1), args: z.array(z.string()) }),
]);
export type LaunchSpec = z.infer<typeof LaunchSpecSchema>;

export const KindSourceSchema = z.enum(['registry', 'builtin', 'user']);
export type KindSource = z.infer<typeof KindSourceSchema>;

export const AgentKindSchema = z.object({
  id: KindIdSchema,
  name: z.string().min(1),
  version: z.string().optional(),
  description: z.string().optional(),
  source: KindSourceSchema,
  launch: LaunchSpecSchema,
  env: z.record(z.string(), z.string()).optional(),
  installed: z.boolean(),
});
export type AgentKind = z.infer<typeof AgentKindSchema>;

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

export const AGENT_STATUSES = [
  'starting',
  'idle',
  'busy',
  'awaiting_permission',
  'cancelling',
  'stopping',
  'stopped',
  'crashed',
  'error',
  'detached',
] as const;
export const AgentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

/** Statuses from which the agent can neither prompt nor be cancelled; a process no longer exists. */
export const TERMINAL_STATUSES: ReadonlySet<AgentStatus> = new Set([
  'stopped',
  'crashed',
  'error',
  'detached',
]);

export const AdapterIdSchema = z.enum(['acp', 'claude-hooks']);
export type AdapterId = z.infer<typeof AdapterIdSchema>;

/** A 0xRRGGBB colour. */
export const ColorSchema = z.int().min(0).max(0xffffff);

/** Penguin body colours offered when adding an agent; the hub's default picks from these too. */
export const PENGUIN_COLORS = [
  { name: 'Blue', color: 0x2a62c7 },
  { name: 'Red', color: 0xd8292f },
  { name: 'Green', color: 0x2e9b3a },
  { name: 'Yellow', color: 0xf2c80f },
  { name: 'Orange', color: 0xf28a1e },
  { name: 'Pink', color: 0xf27fb2 },
  { name: 'Purple', color: 0x7a3fb5 },
  { name: 'Aqua', color: 0x1fb5b0 },
  { name: 'Light blue', color: 0x48a8f0 },
  { name: 'Lime', color: 0x8bcf3a },
  { name: 'Brown', color: 0x8a5a2b },
  { name: 'Black', color: 0x3a3a46 },
] as const;

/** The local player's penguin is always Blue; agents default to other colours. */
export const PLAYER_PENGUIN_COLOR = 0x2a62c7;

/**
 * Default colour for a new agent: the first palette colour that neither the
 * player nor an existing agent wears, cycling through the palette once every
 * colour is taken.
 */
export function defaultPenguinColor(taken: readonly number[]): number {
  const used = new Set([PLAYER_PENGUIN_COLOR, ...taken]);
  const free = PENGUIN_COLORS.find((item) => !used.has(item.color));
  if (free !== undefined) return free.color;
  const agents = PENGUIN_COLORS.filter((item) => item.color !== PLAYER_PENGUIN_COLOR);
  return agents[taken.length % agents.length]?.color ?? PLAYER_PENGUIN_COLOR;
}

export const AppearanceSchema = z.object({
  /** Body tint, 0xRRGGBB. */
  color: ColorSchema,
  /** Deterministic per-agent seed (spawn jitter, wander RNG). */
  seed: z.int().min(0),
});
export type Appearance = z.infer<typeof AppearanceSchema>;

export const AgentCapsSchema = z.object({
  prompt: z.boolean(),
  cancel: z.boolean(),
  setMode: z.boolean(),
  loadSession: z.boolean(),
  resume: z.boolean(),
});
export type AgentCaps = z.infer<typeof AgentCapsSchema>;

export const SessionModeSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().optional(),
});
export type SessionMode = z.infer<typeof SessionModeSchema>;

export const SessionModesSchema = z.object({
  currentModeId: z.string(),
  availableModes: z.array(SessionModeSchema),
});
export type SessionModes = z.infer<typeof SessionModesSchema>;

export const AvailableCommandSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  input: z.object({ hint: z.string() }).optional(),
});
export type AvailableCommand = z.infer<typeof AvailableCommandSchema>;

export const ConfigOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  currentValue: z.string(),
  options: z.array(
    z.object({ value: z.string(), name: z.string(), description: z.string().optional() }),
  ),
});
export type ConfigOption = z.infer<typeof ConfigOptionSchema>;

export const PlanEntrySchema = z.object({
  content: z.string(),
  priority: z.enum(['high', 'medium', 'low']),
  status: z.enum(['pending', 'in_progress', 'completed']),
});
export type PlanEntry = z.infer<typeof PlanEntrySchema>;

export const UsageSchema = z.object({
  /** Tokens used in the context window. */
  used: z.int().min(0),
  /** Context window size in tokens. */
  size: z.int().min(0),
  cost: z.object({ amount: z.number().min(0), currency: z.string() }).optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const AgentErrorSchema = z.object({
  /** Stable machine code, e.g. `auth_required`, `spawn_failed`, `resume_failed`. */
  code: z.string().min(1),
  message: z.string(),
});
export type AgentError = z.infer<typeof AgentErrorSchema>;

export const AgentSchema = z.object({
  id: AgentIdSchema,
  kindId: KindIdSchema,
  adapter: AdapterIdSchema,
  displayName: z.string().min(1),
  appearance: AppearanceSchema,
  cwd: z.string(),
  sessionId: z.string().nullable(),
  status: AgentStatusSchema,
  statusSince: TimestampSchema,
  lastError: AgentErrorSchema.optional(),
  currentTurnId: TurnIdSchema.nullable(),
  /** Turns accepted by the hub but not yet started, oldest first. */
  queuedPrompts: z.array(TurnIdSchema),
  caps: AgentCapsSchema,
  modes: SessionModesSchema.optional(),
  commands: z.array(AvailableCommandSchema),
  configOptions: z.array(ConfigOptionSchema),
  title: z.string().optional(),
  plan: z.array(PlanEntrySchema),
  usage: UsageSchema.optional(),
  compacting: z.boolean(),
  /** Oldest first; bounded by `WORLD_BOUNDS`. */
  turnIds: z.array(TurnIdSchema),
  messageIds: z.array(MessageIdSchema),
  toolCallIds: z.array(ToolCallIdSchema),
  pid: z.int().min(0).optional(),
  restartCount: z.int().min(0),
});
export type Agent = z.infer<typeof AgentSchema>;

// ---------------------------------------------------------------------------
// Turn
// ---------------------------------------------------------------------------

export const StopReasonSchema = z.enum([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
  'error',
]);
export type StopReason = z.infer<typeof StopReasonSchema>;

export const TurnSchema = z.object({
  id: TurnIdSchema,
  agentId: AgentIdSchema,
  queuedAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
  stopReason: StopReasonSchema.nullable(),
  error: z.string().optional(),
});
export type Turn = z.infer<typeof TurnSchema>;

// ---------------------------------------------------------------------------
// Message
// ---------------------------------------------------------------------------

export const MessageRoleSchema = z.enum(['user', 'agent', 'thought', 'compaction_summary']);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageSchema = z.object({
  id: MessageIdSchema,
  agentId: AgentIdSchema,
  turnId: TurnIdSchema.nullable(),
  role: MessageRoleSchema,
  /** Coalesced text of all text chunks so far. */
  text: z.string(),
  /** Non-text blocks (images, resources), in arrival order. */
  blocks: z.array(ContentBlockSchema),
  complete: z.boolean(),
  completedAt: TimestampSchema.nullable(),
  /** `text` hit `MESSAGE_TEXT_MAX_CHARS`; later chunks were dropped. */
  truncated: z.boolean(),
});
export type Message = z.infer<typeof MessageSchema>;

// ---------------------------------------------------------------------------
// ToolCall
// ---------------------------------------------------------------------------

export const TOOL_KINDS = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
] as const;
export const ToolKindSchema = z.enum(TOOL_KINDS);
export type ToolKind = z.infer<typeof ToolKindSchema>;

/** ACP statuses plus the client-side `cancelled`. */
export const ToolCallStatusSchema = z.enum([
  'pending',
  'in_progress',
  'completed',
  'failed',
  'cancelled',
]);
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;

export const ToolCallLocationSchema = z.object({
  path: z.string(),
  line: z.int().min(0).optional(),
});
export type ToolCallLocation = z.infer<typeof ToolCallLocationSchema>;

export const ToolCallContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('content'), content: ContentBlockSchema }),
  z.object({
    type: z.literal('diff'),
    path: z.string(),
    oldText: z.string().nullable(),
    newText: z.string(),
  }),
  z.object({ type: z.literal('terminal'), terminalId: z.string() }),
]);
export type ToolCallContent = z.infer<typeof ToolCallContentSchema>;

export const TruncationFlagsSchema = z.object({
  rawInput: z.boolean(),
  rawOutput: z.boolean(),
});
export type TruncationFlags = z.infer<typeof TruncationFlagsSchema>;

export const ToolCallSchema = z.object({
  id: ToolCallIdSchema,
  agentId: AgentIdSchema,
  turnId: TurnIdSchema.nullable(),
  /** ACP's per-session id. */
  acpId: z.string().min(1),
  title: z.string(),
  name: z.string().optional(),
  kind: ToolKindSchema,
  status: ToolCallStatusSchema,
  locations: z.array(ToolCallLocationSchema),
  content: z.array(ToolCallContentSchema),
  rawInput: JsonValueSchema.optional(),
  rawOutput: JsonValueSchema.optional(),
  truncated: TruncationFlagsSchema,
  /** Latest permission request raised for this call. */
  permissionId: PermissionIdSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

// ---------------------------------------------------------------------------
// PermissionRequest
// ---------------------------------------------------------------------------

export const PermissionOptionKindSchema = z.enum([
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always',
]);
export type PermissionOptionKind = z.infer<typeof PermissionOptionKindSchema>;

export const PermissionOptionSchema = z.object({
  optionId: z.string().min(1),
  name: z.string(),
  kind: PermissionOptionKindSchema,
});
export type PermissionOption = z.infer<typeof PermissionOptionSchema>;

export const PermissionCancelReasonSchema = z.enum([
  'user',
  'turn_cancelled',
  'agent_exited',
  'hub_shutdown',
  'timeout',
]);
export type PermissionCancelReason = z.infer<typeof PermissionCancelReasonSchema>;

export const PermissionDecisionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('selected'), optionId: z.string().min(1) }),
  z.object({ type: z.literal('cancelled'), reason: PermissionCancelReasonSchema }),
]);
export type PermissionDecision = z.infer<typeof PermissionDecisionSchema>;

export const PermissionRequestSchema = z.object({
  id: PermissionIdSchema,
  agentId: AgentIdSchema,
  toolCallId: ToolCallIdSchema,
  turnId: TurnIdSchema.nullable(),
  options: z.array(PermissionOptionSchema),
  state: z.enum(['pending', 'resolved']),
  decision: PermissionDecisionSchema.nullable(),
  requestedAt: TimestampSchema,
  resolvedAt: TimestampSchema.nullable(),
});
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

export const WorldSchema = z.object({
  schemaVersion: z.int().min(1),
  seq: SeqSchema,
  kinds: z.record(KindIdSchema, AgentKindSchema),
  agents: z.record(AgentIdSchema, AgentSchema),
  turns: z.record(TurnIdSchema, TurnSchema),
  messages: z.record(MessageIdSchema, MessageSchema),
  toolCalls: z.record(ToolCallIdSchema, ToolCallSchema),
  permissions: z.record(PermissionIdSchema, PermissionRequestSchema),
});
export type World = z.infer<typeof WorldSchema>;
