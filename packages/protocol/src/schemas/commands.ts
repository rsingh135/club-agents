/**
 * `HubCommand`: what the browser asks the hub to do. Flat shape (`type` plus
 * fields); the `cmd` client frame adds `commandId` for idempotency.
 */
import { z } from 'zod';

import { AgentIdSchema, KindIdSchema, PermissionIdSchema, TurnIdSchema } from '../ids.js';
import { ColorSchema, ContentBlockSchema } from './world.js';

export const HubCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('agent.spawn'),
    kindId: KindIdSchema,
    cwd: z.string().min(1),
    displayName: z.string().min(1).optional(),
    /** Required `true` the first time a kind is launched (npx runs arbitrary code). */
    confirmInstall: z.boolean().optional(),
    /** Body colour (0xRRGGBB); the hub picks one when absent. */
    color: ColorSchema.optional(),
  }),
  z.object({
    type: z.literal('agent.prompt'),
    agentId: AgentIdSchema,
    blocks: z.array(ContentBlockSchema).min(1),
  }),
  z.object({ type: z.literal('agent.cancel'), agentId: AgentIdSchema }),
  z.object({ type: z.literal('agent.stop'), agentId: AgentIdSchema }),
  z.object({ type: z.literal('agent.revive'), agentId: AgentIdSchema }),
  z.object({ type: z.literal('agent.remove'), agentId: AgentIdSchema }),
  z.object({
    type: z.literal('agent.rename'),
    agentId: AgentIdSchema,
    displayName: z.string().min(1).max(64),
  }),
  z.object({ type: z.literal('agent.setMode'), agentId: AgentIdSchema, modeId: z.string().min(1) }),
  z.object({
    type: z.literal('permission.resolve'),
    permissionId: PermissionIdSchema,
    choice: z.discriminatedUnion('type', [
      z.object({ type: z.literal('option'), optionId: z.string().min(1) }),
      z.object({ type: z.literal('cancel') }),
    ]),
  }),
  z.object({
    type: z.literal('agent.getLogs'),
    agentId: AgentIdSchema,
    lines: z.int().min(1).max(200).optional(),
  }),
  z.object({ type: z.literal('kinds.refresh') }),
  z.object({ type: z.literal('hub.shutdown') }),
]);

export type HubCommand = z.infer<typeof HubCommandSchema>;
export type HubCommandType = HubCommand['type'];
export type HubCommandOf<T extends HubCommandType> = Extract<HubCommand, { type: T }>;

export const HUB_COMMAND_TYPES: readonly HubCommandType[] = HubCommandSchema.options.map(
  (option) => option.shape.type.value,
);

const noResult = z.object({});

/** `ack.result` per command type. */
export const HubCommandResultSchemas = {
  'agent.spawn': z.object({ agentId: AgentIdSchema }),
  'agent.prompt': z.object({ turnId: TurnIdSchema }),
  'agent.cancel': noResult,
  'agent.stop': noResult,
  'agent.revive': noResult,
  'agent.remove': noResult,
  'agent.rename': noResult,
  'agent.setMode': noResult,
  'permission.resolve': noResult,
  'agent.getLogs': z.object({ lines: z.array(z.string()) }),
  'kinds.refresh': z.object({ count: z.int().min(0) }),
  'hub.shutdown': noResult,
} as const satisfies Record<HubCommandType, z.ZodType>;

export type HubCommandResult<T extends HubCommandType> = z.infer<
  (typeof HubCommandResultSchemas)[T]
>;
