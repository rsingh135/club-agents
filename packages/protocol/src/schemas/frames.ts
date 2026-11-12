/**
 * WebSocket frames. One JSON object per message, `type`-discriminated.
 *
 * Handshake: client `hello` → server `welcome` then either `snapshot` or an
 * `events` delta (when `afterSeq` is within the retained window). The client
 * must see `event.seq === world.seq + 1` for every event; on a gap it
 * reconnects with `afterSeq: null`.
 */
import { z } from 'zod';

import { HubCommandSchema } from './commands.js';
import { HubEventSchema } from './events.js';
import { JsonValueSchema, SeqSchema, WorldSchema } from './world.js';

/** Bumped whenever the hub <-> browser wire protocol changes incompatibly. */
export const PROTOCOL_VERSION = 1 as const;

export const CommandIdSchema = z.string().min(1).max(128);
export const ClientIdSchema = z.string().min(1).max(128);

export const ClientFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    token: z.string().min(1),
    /** Last seq the client has applied, or `null` for a fresh snapshot. */
    afterSeq: SeqSchema.nullable(),
    clientId: ClientIdSchema,
  }),
  z.object({ type: z.literal('cmd'), commandId: CommandIdSchema, cmd: HubCommandSchema }),
  z.object({ type: z.literal('ping') }),
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;

export const HubErrorCodeSchema = z.enum([
  'unauthorized',
  'bad_frame',
  'bad_command',
  'unknown_agent',
  'unknown_kind',
  'unknown_permission',
  'invalid_state',
  'install_confirmation_required',
  'spawn_failed',
  'not_supported',
  'rate_limited',
  'shutting_down',
  'internal',
]);
export type HubErrorCode = z.infer<typeof HubErrorCodeSchema>;

export const ServerFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    hubId: z.string().min(1),
    protocolVersion: z.int().min(1),
    headSeq: SeqSchema,
    /** Suggested working directory for new agents (where the hub was started). */
    defaultCwd: z.string().min(1).optional(),
  }),
  z.object({ type: z.literal('snapshot'), seq: SeqSchema, world: WorldSchema }),
  z.object({ type: z.literal('events'), events: z.array(HubEventSchema) }),
  z.object({
    type: z.literal('ack'),
    commandId: CommandIdSchema,
    result: JsonValueSchema.optional(),
  }),
  z.object({
    type: z.literal('err'),
    commandId: CommandIdSchema.optional(),
    code: HubErrorCodeSchema,
    message: z.string(),
  }),
  z.object({ type: z.literal('pong') }),
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;
export type ServerFrameOf<T extends ServerFrame['type']> = Extract<ServerFrame, { type: T }>;
export type ClientFrameOf<T extends ClientFrame['type']> = Extract<ClientFrame, { type: T }>;
