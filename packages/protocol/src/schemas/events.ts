/**
 * `HubEvent`: the append-only log entry. `type` discriminates; agent-scoped
 * events carry `agentId` in the envelope (never in the payload).
 *
 * The taxonomy is fixed by docs/DESIGN.md "Wire protocol"; the README of this
 * package has the table with each payload and its reducer effect.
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
import {
  AdapterIdSchema,
  AgentCapsSchema,
  AgentErrorSchema,
  AgentKindSchema,
  AppearanceSchema,
  AvailableCommandSchema,
  ConfigOptionSchema,
  ContentBlockSchema,
  JsonValueSchema,
  MessageRoleSchema,
  PermissionDecisionSchema,
  PermissionOptionSchema,
  PlanEntrySchema,
  SeqSchema,
  SessionModeSchema,
  SessionModesSchema,
  StopReasonSchema,
  TimestampSchema,
  ToolCallContentSchema,
  ToolCallLocationSchema,
  ToolCallStatusSchema,
  ToolKindSchema,
  TruncationFlagsSchema,
  UsageSchema,
} from './world.js';

const envelope = {
  seq: SeqSchema,
  ts: TimestampSchema,
  /** `commandId` of the command that caused this event, when there is one. */
  causationId: z.string().min(1).optional(),
};

const agentEvent = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), agentId: AgentIdSchema, payload });

const globalEvent = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), agentId: z.never().optional(), payload });

const empty = z.object({});

// --- payload fragments -------------------------------------------------------

export const ToolCallUpsertSchema = z.object({
  toolCallId: ToolCallIdSchema,
  turnId: TurnIdSchema.nullable(),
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
});
export type ToolCallUpsert = z.infer<typeof ToolCallUpsertSchema>;

/** Partial update; `content` and `locations` replace (ACP semantics), scalars overwrite. */
export const ToolCallPatchSchema = z.object({
  title: z.string().optional(),
  name: z.string().optional(),
  kind: ToolKindSchema.optional(),
  status: ToolCallStatusSchema.optional(),
  locations: z.array(ToolCallLocationSchema).optional(),
  content: z.array(ToolCallContentSchema).optional(),
  rawInput: JsonValueSchema.optional(),
  rawOutput: JsonValueSchema.optional(),
  truncated: TruncationFlagsSchema.partial().optional(),
});
export type ToolCallPatch = z.infer<typeof ToolCallPatchSchema>;

export const NoticeLevelSchema = z.enum(['info', 'warning', 'error']);
export type NoticeLevel = z.infer<typeof NoticeLevelSchema>;

// --- the union ---------------------------------------------------------------

export const HubEventSchema = z.discriminatedUnion('type', [
  // catalog
  globalEvent('kinds.replaced', z.object({ kinds: z.array(AgentKindSchema) })),

  // agent lifecycle
  agentEvent(
    'agent.spawned',
    z.object({
      kindId: KindIdSchema,
      adapter: AdapterIdSchema,
      displayName: z.string().min(1),
      appearance: AppearanceSchema,
      cwd: z.string(),
      pid: z.int().min(0).optional(),
    }),
  ),
  agentEvent(
    'agent.ready',
    z.object({
      sessionId: z.string().min(1),
      caps: AgentCapsSchema,
      modes: SessionModesSchema.optional(),
      title: z.string().optional(),
    }),
  ),
  agentEvent('agent.error', AgentErrorSchema),
  agentEvent('agent.stopRequested', empty),
  agentEvent(
    'agent.exited',
    z.object({
      exitCode: z.int().nullable(),
      signal: z.string().nullable(),
      /** `true` when the hub asked the process to stop. */
      intended: z.boolean(),
    }),
  ),
  agentEvent('agent.detached', empty),
  agentEvent('agent.removed', empty),

  // agent metadata
  agentEvent('agent.renamed', z.object({ displayName: z.string().min(1) })),
  agentEvent(
    'agent.modeChanged',
    z.object({ currentModeId: z.string(), availableModes: z.array(SessionModeSchema).optional() }),
  ),
  agentEvent('agent.commandsReplaced', z.object({ commands: z.array(AvailableCommandSchema) })),
  agentEvent(
    'agent.configOptionsReplaced',
    z.object({ configOptions: z.array(ConfigOptionSchema) }),
  ),
  agentEvent('agent.infoUpdated', z.object({ title: z.string().nullable() })),
  agentEvent('agent.planReplaced', z.object({ entries: z.array(PlanEntrySchema) })),
  agentEvent('agent.usageUpdated', UsageSchema),
  agentEvent(
    'agent.notice',
    z.object({
      level: NoticeLevelSchema,
      message: z.string(),
      data: JsonValueSchema.optional(),
    }),
  ),
  agentEvent('agent.compaction', z.object({ phase: z.enum(['started', 'completed']) })),

  // turns
  agentEvent(
    'turn.queued',
    z.object({ turnId: TurnIdSchema, blocks: z.array(ContentBlockSchema) }),
  ),
  agentEvent('turn.started', z.object({ turnId: TurnIdSchema })),
  agentEvent('turn.cancelRequested', z.object({ turnId: TurnIdSchema })),
  agentEvent(
    'turn.ended',
    z.object({
      turnId: TurnIdSchema,
      stopReason: StopReasonSchema,
      error: z.string().optional(),
    }),
  ),

  // messages
  agentEvent(
    'message.appended',
    z.object({
      messageId: MessageIdSchema,
      turnId: TurnIdSchema.nullable(),
      role: MessageRoleSchema,
      text: z.string(),
    }),
  ),
  agentEvent(
    'message.blockAdded',
    z.object({
      messageId: MessageIdSchema,
      turnId: TurnIdSchema.nullable(),
      role: MessageRoleSchema,
      block: ContentBlockSchema,
    }),
  ),
  agentEvent('message.completed', z.object({ messageId: MessageIdSchema })),

  // tool calls
  agentEvent('toolCall.upserted', ToolCallUpsertSchema),
  agentEvent(
    'toolCall.updated',
    z.object({
      toolCallId: ToolCallIdSchema,
      /** Used when the hub has to stub an unknown tool call. */
      turnId: TurnIdSchema.nullable().optional(),
      patch: ToolCallPatchSchema,
    }),
  ),
  agentEvent('toolCall.cancelledByClient', z.object({ toolCallId: ToolCallIdSchema })),

  // permissions
  agentEvent(
    'permission.requested',
    z.object({
      permissionId: PermissionIdSchema,
      toolCallId: ToolCallIdSchema,
      turnId: TurnIdSchema.nullable(),
      options: z.array(PermissionOptionSchema).min(1),
    }),
  ),
  agentEvent(
    'permission.resolved',
    z.object({ permissionId: PermissionIdSchema, decision: PermissionDecisionSchema }),
  ),

  // hub
  globalEvent(
    'hub.started',
    z.object({ hubId: z.string().min(1), protocolVersion: z.int().min(1) }),
  ),
  globalEvent('hub.stopping', z.object({ reason: z.string().optional() })),
]);

export type HubEvent = z.infer<typeof HubEventSchema>;
export type HubEventType = HubEvent['type'];
export type HubEventOf<T extends HubEventType> = Extract<HubEvent, { type: T }>;
export type HubEventPayload<T extends HubEventType> = HubEventOf<T>['payload'];

/** Every event type, in taxonomy order. */
export const HUB_EVENT_TYPES: readonly HubEventType[] = HubEventSchema.options.map(
  (option) => option.shape.type.value,
);

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What adapters / the command handler emit; the hub stamps `seq` and `ts`. */
export type HubEventInput = DistributiveOmit<HubEvent, 'seq' | 'ts'>;

/** Stamp an un-sequenced event. The hub's single serial loop is the only caller. */
export function sequenceEvent(input: HubEventInput, seq: number, ts: number): HubEvent {
  // Spreading a distributive Omit does not re-narrow to the union for TS; the
  // shape is exactly `HubEvent` by construction.
  return { ...input, seq, ts };
}

export function isAgentScoped(event: HubEvent): event is HubEvent & { agentId: string } {
  return event.agentId !== undefined;
}
