/**
 * ACP `session/update` → hub domain events (docs/DESIGN.md "ACP session/update
 * → domain events"). This is the only place ACP payload shapes are known; the
 * rest of the hub sees `AgentEventInput`s.
 *
 * | sessionUpdate                | event(s)                                        |
 * |------------------------------|-------------------------------------------------|
 * | user_message_chunk           | message.appended / message.blockAdded (user)    |
 * | agent_message_chunk          | message.appended / message.blockAdded (agent)   |
 * | agent_thought_chunk          | message.appended / message.blockAdded (thought) |
 * | compaction_summary_chunk     | message.appended (compaction_summary)           |
 * | tool_call                    | message.completed*, toolCall.upserted           |
 * | tool_call_update             | toolCall.updated (patch)                        |
 * | plan                         | agent.planReplaced                              |
 * | available_commands_update    | agent.commandsReplaced                          |
 * | current_mode_update          | agent.modeChanged                               |
 * | config_option_update         | agent.configOptionsReplaced                     |
 * | session_info_update          | agent.infoUpdated                               |
 * | usage_update                 | agent.usageUpdated                              |
 * | notice                       | agent.notice                                    |
 * | compaction_update            | agent.compaction                                |
 * | anything else / malformed    | agent.notice (info / warning), never a throw    |
 *
 * Messages: consecutive chunks of one role (and one ACP `messageId`, when
 * given) share a hub `MessageId`; a chunk of another role, a different ACP
 * message id, a `tool_call`, or the end of the turn completes the open
 * message. Size caps come from `@club-agents/protocol` limits.
 */
import {
  DIFF_TEXT_MAX_CHARS,
  JsonValueSchema,
  MAX_PLAN_ENTRIES,
  MAX_TOOL_CONTENT_ITEMS,
  MAX_TOOL_LOCATIONS,
  MESSAGE_TEXT_MAX_CHARS,
  newId,
  PlanEntrySchema,
  RAW_IO_MAX_CHARS,
  TOOL_KINDS,
  TOOL_TEXT_MAX_CHARS,
  toolCallId,
  type AgentId,
  type AvailableCommand,
  type ConfigOption,
  type ContentBlock,
  type JsonValue,
  type MessageId,
  type MessageRole,
  type NoticeLevel,
  type PermissionOption,
  type PlanEntry,
  type ToolCallContent,
  type ToolCallLocation,
  type ToolCallPatch,
  type ToolCallStatus,
  type ToolCallUpsert,
  type ToolKind,
  type TurnId,
} from '@club-agents/protocol';
import { z } from 'zod';

import type { AgentEventInput } from '../adapter.js';

// ---------------------------------------------------------------------------
// ACP payload schemas (lenient: unknown keys dropped, `null` ≡ absent)
// ---------------------------------------------------------------------------

const AcpTextBlockSchema = z.object({ type: z.literal('text'), text: z.string() });
const AcpImageBlockSchema = z.object({
  type: z.literal('image'),
  mimeType: z.string(),
  data: z.string(),
  uri: z.string().nullish(),
});
const AcpAudioBlockSchema = z.object({
  type: z.literal('audio'),
  mimeType: z.string(),
  data: z.string(),
});
const AcpResourceLinkSchema = z.object({
  type: z.literal('resource_link'),
  uri: z.string(),
  name: z.string(),
  mimeType: z.string().nullish(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  size: z.number().int().min(0).nullish(),
});
const AcpResourceSchema = z.object({
  type: z.literal('resource'),
  resource: z.object({
    uri: z.string(),
    mimeType: z.string().nullish(),
    text: z.string().nullish(),
    blob: z.string().nullish(),
  }),
});
export const AcpContentBlockSchema = z.discriminatedUnion('type', [
  AcpTextBlockSchema,
  AcpImageBlockSchema,
  AcpAudioBlockSchema,
  AcpResourceLinkSchema,
  AcpResourceSchema,
]);
export type AcpContentBlock = z.infer<typeof AcpContentBlockSchema>;

const AcpToolContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('content'), content: AcpContentBlockSchema }),
  z.object({
    type: z.literal('diff'),
    path: z.string(),
    oldText: z.string().nullish(),
    newText: z.string(),
  }),
  z.object({ type: z.literal('terminal'), terminalId: z.string() }),
]);

const AcpLocationSchema = z.object({ path: z.string(), line: z.number().int().min(0).nullish() });

const AcpChunkSchema = z.object({
  content: AcpContentBlockSchema,
  messageId: z.string().nullish(),
});

const AcpToolCallSchema = z.object({
  toolCallId: z.string().min(1),
  title: z.string(),
  name: z.string().nullish(),
  kind: z.string().nullish(),
  status: z.string().nullish(),
  content: z.array(z.unknown()).nullish(),
  locations: z.array(z.unknown()).nullish(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
});

/** `tool_call_update` and the `toolCall` of `session/request_permission`. */
export const AcpToolCallUpdateSchema = AcpToolCallSchema.extend({ title: z.string().nullish() });
export type AcpToolCallUpdate = z.infer<typeof AcpToolCallUpdateSchema>;

const AcpPlanSchema = z.object({ entries: z.array(z.unknown()) });

const AcpCommandSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  input: z.object({ hint: z.string() }).nullish(),
});
const AcpCommandsUpdateSchema = z.object({ availableCommands: z.array(z.unknown()) });

const AcpModeUpdateSchema = z.object({ currentModeId: z.string() });

const AcpConfigSelectOptionSchema = z.object({
  value: z.string(),
  name: z.string(),
  description: z.string().nullish(),
});
const AcpConfigSelectGroupSchema = z.object({
  group: z.string(),
  name: z.string(),
  options: z.array(z.unknown()),
});
const AcpConfigOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().nullish(),
  category: z.string().nullish(),
  type: z.string().nullish(),
  currentValue: z.union([z.string(), z.boolean()]),
  options: z.array(z.unknown()).nullish(),
});
const AcpConfigOptionsUpdateSchema = z.object({ configOptions: z.array(z.unknown()) });

const AcpSessionInfoSchema = z.object({ title: z.string().nullish() });

const AcpUsageSchema = z.object({
  used: z.number().int().min(0),
  size: z.number().int().min(0),
  cost: z.object({ amount: z.number().min(0), currency: z.string() }).nullish(),
});

const AcpNoticeSchema = z.object({
  severity: z.string(),
  title: z.string(),
  description: z.string().nullish(),
});

const AcpCompactionUpdateSchema = z.object({
  compactionId: z.string(),
  status: z.string(),
  error: z.string().nullish(),
});

const AcpCompactionChunkSchema = z.object({
  compactionId: z.string(),
  content: AcpContentBlockSchema,
});

const AcpUpdateEnvelopeSchema = z.object({ sessionUpdate: z.string() }).loose();

/** `session/update` notification params. */
export const AcpSessionNotificationSchema = z.object({
  sessionId: z.string(),
  update: z.unknown(),
});

export const AcpPermissionOptionSchema = z.object({
  optionId: z.string().min(1),
  name: z.string(),
  kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']),
});

export const KNOWN_SESSION_UPDATES = [
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'available_commands_update',
  'current_mode_update',
  'config_option_update',
  'session_info_update',
  'usage_update',
  'notice',
  'compaction_update',
  'compaction_summary_chunk',
] as const;

// ---------------------------------------------------------------------------
// Pure conversions
// ---------------------------------------------------------------------------

const ACP_TOOL_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'in_progress',
  'completed',
  'failed',
]);
const TOOL_KIND_SET: ReadonlySet<string> = new Set(TOOL_KINDS);

export function toToolKind(kind: string | null | undefined): ToolKind {
  return kind !== null && kind !== undefined && TOOL_KIND_SET.has(kind)
    ? (kind as ToolKind)
    : 'other';
}

export function toToolStatus(status: string | null | undefined): ToolCallStatus | undefined {
  return status !== null && status !== undefined && ACP_TOOL_STATUSES.has(status)
    ? (status as ToolCallStatus)
    : undefined;
}

/**
 * `rawInput` / `rawOutput`: any JSON-serialisable value, capped at
 * {@link RAW_IO_MAX_CHARS} of JSON text (the truncated form is the JSON
 * prefix as a string, flagged `truncated`).
 */
export function capRawIo(
  value: unknown,
  max = RAW_IO_MAX_CHARS,
): { value: JsonValue | undefined; truncated: boolean } {
  if (value === undefined) return { value: undefined, truncated: false };
  let text: string | undefined;
  try {
    text = stringifyLoose(value);
  } catch {
    return { value: '[unserialisable value]', truncated: true };
  }
  if (text === undefined) return { value: undefined, truncated: false };
  if (text.length > max) return { value: text.slice(0, max), truncated: true };
  const parsed = JsonValueSchema.safeParse(JSON.parse(text));
  return parsed.success
    ? { value: parsed.data, truncated: false }
    : { value: text, truncated: false };
}

/** `JSON.stringify` returns `undefined` for functions / symbols despite its typing. */
function stringifyLoose(value: unknown): string | undefined {
  return JSON.stringify(value);
}

export function toContentBlock(block: AcpContentBlock): ContentBlock {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'image':
      return {
        type: 'image',
        mimeType: block.mimeType,
        data: block.data,
        ...(block.uri != null && { uri: block.uri }),
      };
    case 'audio':
      return { type: 'audio', mimeType: block.mimeType, data: block.data };
    case 'resource_link':
      return {
        type: 'resource_link',
        uri: block.uri,
        name: block.name,
        ...(block.mimeType != null && { mimeType: block.mimeType }),
        ...(block.title != null && { title: block.title }),
        ...(block.description != null && { description: block.description }),
        ...(block.size != null && { size: block.size }),
      };
    case 'resource':
      return {
        type: 'resource',
        resource: {
          uri: block.resource.uri,
          ...(block.resource.mimeType != null && { mimeType: block.resource.mimeType }),
          ...(block.resource.text != null && { text: block.resource.text }),
          ...(block.resource.blob != null && { blob: block.resource.blob }),
        },
      };
  }
}

function capText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function capBlock(block: ContentBlock): ContentBlock {
  if (block.type === 'text') return { ...block, text: capText(block.text, TOOL_TEXT_MAX_CHARS) };
  if (block.type === 'resource' && block.resource.text !== undefined) {
    return {
      ...block,
      resource: { ...block.resource, text: capText(block.resource.text, TOOL_TEXT_MAX_CHARS) },
    };
  }
  return block;
}

type Diagnostic = (message: string, data?: Record<string, unknown>) => void;

function toToolContent(items: readonly unknown[], warn: Diagnostic): ToolCallContent[] {
  const out: ToolCallContent[] = [];
  for (const raw of items) {
    if (out.length >= MAX_TOOL_CONTENT_ITEMS) {
      warn('tool call content truncated', { kept: MAX_TOOL_CONTENT_ITEMS, total: items.length });
      break;
    }
    const parsed = AcpToolContentSchema.safeParse(raw);
    if (!parsed.success) {
      warn('tool call content item dropped', { reason: z.prettifyError(parsed.error) });
      continue;
    }
    const item = parsed.data;
    switch (item.type) {
      case 'content':
        out.push({ type: 'content', content: capBlock(toContentBlock(item.content)) });
        break;
      case 'diff':
        out.push({
          type: 'diff',
          path: item.path,
          oldText: item.oldText == null ? null : capText(item.oldText, DIFF_TEXT_MAX_CHARS),
          newText: capText(item.newText, DIFF_TEXT_MAX_CHARS),
        });
        break;
      case 'terminal':
        out.push({ type: 'terminal', terminalId: item.terminalId });
        break;
    }
  }
  return out;
}

function toLocations(items: readonly unknown[], warn: Diagnostic): ToolCallLocation[] {
  const out: ToolCallLocation[] = [];
  for (const raw of items) {
    if (out.length >= MAX_TOOL_LOCATIONS) {
      warn('tool call locations truncated', { kept: MAX_TOOL_LOCATIONS, total: items.length });
      break;
    }
    const parsed = AcpLocationSchema.safeParse(raw);
    if (!parsed.success) {
      warn('tool call location dropped', { reason: z.prettifyError(parsed.error) });
      continue;
    }
    out.push({
      path: parsed.data.path,
      ...(parsed.data.line != null && { line: parsed.data.line }),
    });
  }
  return out;
}

/** Fields of a `tool_call_update` (or a permission's `toolCall`) as a patch; `null` ≡ not sent. */
export function toToolCallPatch(
  update: AcpToolCallUpdate,
  warn: Diagnostic = () => undefined,
): ToolCallPatch {
  const input = capRawIo(update.rawInput);
  const output = capRawIo(update.rawOutput);
  const status = toToolStatus(update.status);
  const truncated = {
    ...(input.value !== undefined && { rawInput: input.truncated }),
    ...(output.value !== undefined && { rawOutput: output.truncated }),
  };
  return {
    ...(update.title != null && { title: update.title }),
    ...(update.name != null && { name: update.name }),
    ...(update.kind != null && { kind: toToolKind(update.kind) }),
    ...(status !== undefined && { status }),
    ...(update.locations != null && { locations: toLocations(update.locations, warn) }),
    ...(update.content != null && { content: toToolContent(update.content, warn) }),
    ...(input.value !== undefined && { rawInput: input.value }),
    ...(output.value !== undefined && { rawOutput: output.value }),
    ...(Object.keys(truncated).length > 0 && { truncated }),
  };
}

function toPlanEntries(items: readonly unknown[], warn: Diagnostic): PlanEntry[] {
  const out: PlanEntry[] = [];
  for (const raw of items) {
    if (out.length >= MAX_PLAN_ENTRIES) {
      warn('plan truncated', { kept: MAX_PLAN_ENTRIES, total: items.length });
      break;
    }
    const parsed = PlanEntrySchema.safeParse(raw);
    if (parsed.success) out.push(parsed.data);
    else warn('plan entry dropped', { reason: z.prettifyError(parsed.error) });
  }
  return out;
}

function toCommands(items: readonly unknown[], warn: Diagnostic): AvailableCommand[] {
  const out: AvailableCommand[] = [];
  for (const raw of items) {
    const parsed = AcpCommandSchema.safeParse(raw);
    if (!parsed.success) {
      warn('available command dropped', { reason: z.prettifyError(parsed.error) });
      continue;
    }
    out.push({
      name: parsed.data.name,
      description: parsed.data.description,
      ...(parsed.data.input != null && { input: { hint: parsed.data.input.hint } }),
    });
  }
  return out;
}

function toSelectOptions(items: readonly unknown[], warn: Diagnostic): ConfigOption['options'] {
  const out: ConfigOption['options'] = [];
  for (const raw of items) {
    const option = AcpConfigSelectOptionSchema.safeParse(raw);
    if (option.success) {
      out.push({
        value: option.data.value,
        name: option.data.name,
        ...(option.data.description != null && { description: option.data.description }),
      });
      continue;
    }
    const group = AcpConfigSelectGroupSchema.safeParse(raw);
    if (group.success) {
      out.push(...toSelectOptions(group.data.options, warn));
      continue;
    }
    warn('config option choice dropped', { reason: z.prettifyError(option.error) });
  }
  return out;
}

function toConfigOptions(items: readonly unknown[], warn: Diagnostic): ConfigOption[] {
  const out: ConfigOption[] = [];
  for (const raw of items) {
    const parsed = AcpConfigOptionSchema.safeParse(raw);
    if (!parsed.success) {
      warn('config option dropped', { reason: z.prettifyError(parsed.error) });
      continue;
    }
    const option = parsed.data;
    const isBoolean = typeof option.currentValue === 'boolean' || option.type === 'boolean';
    out.push({
      id: option.id,
      name: option.name,
      ...(option.description != null && { description: option.description }),
      ...(option.category != null && { category: option.category }),
      currentValue: String(option.currentValue),
      options: isBoolean
        ? [
            { value: 'true', name: 'On' },
            { value: 'false', name: 'Off' },
          ]
        : toSelectOptions(option.options ?? [], warn),
    });
  }
  return out;
}

export function toNoticeLevel(severity: string): NoticeLevel {
  switch (severity) {
    case 'warning':
    case 'error':
      return severity;
    default:
      return 'info';
  }
}

/** Options of a `session/request_permission`; unknown kinds are dropped. */
export function toPermissionOptions(
  items: readonly unknown[],
  warn: Diagnostic = () => undefined,
): PermissionOption[] {
  const out: PermissionOption[] = [];
  for (const raw of items) {
    const parsed = AcpPermissionOptionSchema.safeParse(raw);
    if (parsed.success) out.push(parsed.data);
    else warn('permission option dropped', { reason: z.prettifyError(parsed.error) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The mapper
// ---------------------------------------------------------------------------

export interface UpdateMapperOptions {
  /** Diagnostics (dropped items, unknown variants); the handle forwards them to `sink.log`. */
  readonly log?: Diagnostic;
  /** Injected for deterministic tests. */
  readonly newMessageId?: () => MessageId;
}

interface OpenMessage {
  readonly messageId: MessageId;
  readonly acpMessageId: string | null;
}

const CHUNK_ROLES: Readonly<Record<string, MessageRole>> = {
  user_message_chunk: 'user',
  agent_message_chunk: 'agent',
  agent_thought_chunk: 'thought',
  compaction_summary_chunk: 'compaction_summary',
};

export class UpdateMapper {
  readonly agentId: AgentId;
  /** Turn the next events belong to; the handle sets it around `session/prompt`. */
  turnId: TurnId | null = null;
  private readonly log: Diagnostic;
  private readonly newMessageId: () => MessageId;
  private readonly open = new Map<MessageRole, OpenMessage>();

  constructor(agentId: AgentId, options: UpdateMapperOptions = {}) {
    this.agentId = agentId;
    this.log = options.log ?? (() => undefined);
    this.newMessageId = options.newMessageId ?? (() => newId('msg'));
  }

  /** Ids of messages still streaming, per role. */
  get openMessageIds(): MessageId[] {
    return [...this.open.values()].map((m) => m.messageId);
  }

  /** Map one `session/update` payload (the `update` object). Never throws. */
  map(update: unknown): AgentEventInput[] {
    const envelope = AcpUpdateEnvelopeSchema.safeParse(update);
    if (!envelope.success) {
      this.log('session/update without a sessionUpdate discriminator; dropped', {
        reason: z.prettifyError(envelope.error),
      });
      return [this.notice('warning', 'Malformed session update ignored')];
    }
    const kind = envelope.data.sessionUpdate;
    try {
      return this.mapKnown(kind, envelope.data);
    } catch (error) {
      this.log('session/update mapping failed', {
        sessionUpdate: kind,
        err: error instanceof Error ? error.message : String(error),
      });
      return [this.notice('warning', `Session update ${kind} could not be processed`)];
    }
  }

  /** Complete every open message (turn ended, agent gone). */
  closeMessages(): AgentEventInput[] {
    const events: AgentEventInput[] = [];
    for (const message of this.open.values()) {
      events.push({ type: 'message.completed', payload: { messageId: message.messageId } });
    }
    this.open.clear();
    return events;
  }

  // --- internals ---------------------------------------------------------------

  private mapKnown(kind: string, update: Record<string, unknown>): AgentEventInput[] {
    const role = CHUNK_ROLES[kind];
    if (role !== undefined) return this.mapChunk(kind, role, update);
    switch (kind) {
      case 'tool_call':
        return this.mapToolCall(update);
      case 'tool_call_update':
        return this.mapToolCallUpdate(update);
      case 'plan': {
        const parsed = this.parse(AcpPlanSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [
          {
            type: 'agent.planReplaced',
            payload: { entries: toPlanEntries(parsed.entries, this.log) },
          },
        ];
      }
      case 'available_commands_update': {
        const parsed = this.parse(AcpCommandsUpdateSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [
          {
            type: 'agent.commandsReplaced',
            payload: { commands: toCommands(parsed.availableCommands, this.log) },
          },
        ];
      }
      case 'current_mode_update': {
        const parsed = this.parse(AcpModeUpdateSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [{ type: 'agent.modeChanged', payload: { currentModeId: parsed.currentModeId } }];
      }
      case 'config_option_update': {
        const parsed = this.parse(AcpConfigOptionsUpdateSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [
          {
            type: 'agent.configOptionsReplaced',
            payload: { configOptions: toConfigOptions(parsed.configOptions, this.log) },
          },
        ];
      }
      case 'session_info_update': {
        const parsed = this.parse(AcpSessionInfoSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [{ type: 'agent.infoUpdated', payload: { title: parsed.title ?? null } }];
      }
      case 'usage_update': {
        const parsed = this.parse(AcpUsageSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [
          {
            type: 'agent.usageUpdated',
            payload: {
              used: parsed.used,
              size: parsed.size,
              ...(parsed.cost != null && { cost: parsed.cost }),
            },
          },
        ];
      }
      case 'notice': {
        const parsed = this.parse(AcpNoticeSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        return [
          {
            type: 'agent.notice',
            payload: {
              level: toNoticeLevel(parsed.severity),
              message: parsed.title,
              ...(parsed.description != null && { data: { description: parsed.description } }),
            },
          },
        ];
      }
      case 'compaction_update': {
        const parsed = this.parse(AcpCompactionUpdateSchema, kind, update);
        if (parsed === null) return [this.malformed(kind)];
        const events: AgentEventInput[] = [
          {
            type: 'agent.compaction',
            payload: { phase: parsed.status === 'in_progress' ? 'started' : 'completed' },
          },
        ];
        if (parsed.status !== 'in_progress') {
          const summary = this.open.get('compaction_summary');
          if (summary !== undefined) {
            this.open.delete('compaction_summary');
            events.push({ type: 'message.completed', payload: { messageId: summary.messageId } });
          }
        }
        if (parsed.status === 'failed') {
          events.push(
            this.notice(
              'warning',
              `Context compaction failed${parsed.error == null ? '' : `: ${parsed.error}`}`,
            ),
          );
        }
        return events;
      }
      default:
        this.log('unknown session update variant', { sessionUpdate: kind });
        return [
          {
            type: 'agent.notice',
            payload: {
              level: 'info',
              message: `Unsupported session update: ${kind}`,
              data: { sessionUpdate: kind },
            },
          },
        ];
    }
  }

  private mapChunk(
    kind: string,
    role: MessageRole,
    update: Record<string, unknown>,
  ): AgentEventInput[] {
    let parsed: { content: AcpContentBlock; acpMessageId: string | null };
    if (role === 'compaction_summary') {
      const chunk = this.parse(AcpCompactionChunkSchema, kind, update);
      if (chunk === null) return [this.malformed(kind)];
      parsed = { content: chunk.content, acpMessageId: chunk.compactionId };
    } else {
      const chunk = this.parse(AcpChunkSchema, kind, update);
      if (chunk === null) return [this.malformed(kind)];
      parsed = { content: chunk.content, acpMessageId: chunk.messageId ?? null };
    }
    const { acpMessageId } = parsed;
    const events: AgentEventInput[] = [];
    // A chunk of role R completes open messages of other roles (turn-taking) and
    // a different ACP message id of the same role starts a new message.
    for (const [openRole, open] of [...this.open.entries()]) {
      if (openRole === role && open.acpMessageId === acpMessageId) continue;
      if (openRole === 'compaction_summary' && role !== 'compaction_summary') continue;
      this.open.delete(openRole);
      events.push({ type: 'message.completed', payload: { messageId: open.messageId } });
    }
    let current = this.open.get(role);
    if (current === undefined) {
      current = { messageId: this.newMessageId(), acpMessageId };
      this.open.set(role, current);
    }
    const block = toContentBlock(parsed.content);
    if (block.type === 'text') {
      events.push({
        type: 'message.appended',
        payload: {
          messageId: current.messageId,
          turnId: this.turnId,
          role,
          text: capText(block.text, MESSAGE_TEXT_MAX_CHARS),
        },
      });
    } else {
      events.push({
        type: 'message.blockAdded',
        payload: {
          messageId: current.messageId,
          turnId: this.turnId,
          role,
          block: capBlock(block),
        },
      });
    }
    return events;
  }

  private mapToolCall(update: Record<string, unknown>): AgentEventInput[] {
    const parsed = this.parse(AcpToolCallSchema, 'tool_call', update);
    if (parsed === null) return [this.malformed('tool_call')];
    const input = capRawIo(parsed.rawInput);
    const output = capRawIo(parsed.rawOutput);
    const upsert: ToolCallUpsert = {
      toolCallId: toolCallId(this.agentId, parsed.toolCallId),
      turnId: this.turnId,
      acpId: parsed.toolCallId,
      title: parsed.title,
      ...(parsed.name != null && { name: parsed.name }),
      kind: toToolKind(parsed.kind),
      status: toToolStatus(parsed.status) ?? 'pending',
      locations: toLocations(parsed.locations ?? [], this.log),
      content: toToolContent(parsed.content ?? [], this.log),
      ...(input.value !== undefined && { rawInput: input.value }),
      ...(output.value !== undefined && { rawOutput: output.value }),
      truncated: { rawInput: input.truncated, rawOutput: output.truncated },
    };
    return [
      ...this.closeMessagesExcept('compaction_summary'),
      { type: 'toolCall.upserted', payload: upsert },
    ];
  }

  private mapToolCallUpdate(update: Record<string, unknown>): AgentEventInput[] {
    const parsed = this.parse(AcpToolCallUpdateSchema, 'tool_call_update', update);
    if (parsed === null) return [this.malformed('tool_call_update')];
    return [
      {
        type: 'toolCall.updated',
        payload: {
          toolCallId: toolCallId(this.agentId, parsed.toolCallId),
          turnId: this.turnId,
          patch: toToolCallPatch(parsed, this.log),
        },
      },
    ];
  }

  private closeMessagesExcept(keep: MessageRole): AgentEventInput[] {
    const events: AgentEventInput[] = [];
    for (const [role, message] of [...this.open.entries()]) {
      if (role === keep) continue;
      this.open.delete(role);
      events.push({ type: 'message.completed', payload: { messageId: message.messageId } });
    }
    return events;
  }

  private parse<T>(schema: z.ZodType<T>, kind: string, update: unknown): T | null {
    const parsed = schema.safeParse(update);
    if (parsed.success) return parsed.data;
    this.log('malformed session update dropped', {
      sessionUpdate: kind,
      reason: z.prettifyError(parsed.error),
    });
    return null;
  }

  private malformed(kind: string): AgentEventInput {
    return this.notice('warning', `Malformed ${kind} update ignored`, { sessionUpdate: kind });
  }

  private notice(level: NoticeLevel, message: string, data?: JsonValue): AgentEventInput {
    return {
      type: 'agent.notice',
      payload: { level, message, ...(data !== undefined && { data }) },
    };
  }
}
