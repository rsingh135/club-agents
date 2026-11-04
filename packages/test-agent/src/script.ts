/**
 * Script schema for the scripted ACP test agent.
 *
 * A script is a list of prompt-matching turns, each a list of steps the agent
 * executes in order while answering `session/prompt`. Every boundary object
 * is validated with zod; `Script` is the inferred type.
 */
import { z } from 'zod';

const regexSource = z.string().refine(
  (source) => {
    try {
      new RegExp(source);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'match must be a valid JavaScript regular expression' },
);

export const ToolKindSchema = z.enum([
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
]);
export type ToolKind = z.infer<typeof ToolKindSchema>;

export const StopReasonSchema = z.enum([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
]);
export type StopReason = z.infer<typeof StopReasonSchema>;

export const PlanEntrySchema = z.object({
  content: z.string(),
  priority: z.enum(['high', 'medium', 'low']).default('medium'),
  status: z.enum(['pending', 'in_progress', 'completed']).default('pending'),
});

/** Tool-call content emitted on completion; paths are resolved against the session cwd. */
export const ToolContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('diff'),
    path: z.string().min(1),
    oldText: z.string().nullable().optional(),
    newText: z.string(),
  }),
]);
export type ToolContent = z.infer<typeof ToolContentSchema>;

export const ToolLocationSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().nonnegative().optional(),
});

const delayMs = z.number().int().nonnegative().default(0);

const streamedText = {
  text: z.string(),
  /** Characters per `*_chunk` notification. */
  chunkSize: z.number().int().positive().default(12),
  /** Pause between chunks. */
  delayMs,
  /** ACP `messageId`; omitted means the client coalesces by turn. */
  messageId: z.string().min(1).optional(),
};

// Steps are a recursive union (`tool` nests `onAllow` / `onReject` step lists),
// so the type is declared explicitly and the schema uses z.lazy.

export type Step =
  | { type: 'update'; update: Record<string, unknown> }
  | {
      type: 'text';
      text: string;
      chunkSize: number;
      delayMs: number;
      messageId?: string | undefined;
    }
  | {
      type: 'thought';
      text: string;
      chunkSize: number;
      delayMs: number;
      messageId?: string | undefined;
    }
  | {
      type: 'tool';
      id?: string | undefined;
      title: string;
      kind: ToolKind;
      name?: string | undefined;
      rawInput?: unknown;
      rawOutput?: unknown;
      locations: Array<z.infer<typeof ToolLocationSchema>>;
      content: ToolContent[];
      permission: 'ask' | 'none';
      onAllow: Step[];
      onReject: Step[];
      status: 'completed' | 'failed';
      delayMs: number;
    }
  | { type: 'plan'; entries: Array<z.infer<typeof PlanEntrySchema>> }
  | { type: 'usage'; used: number; size: number }
  | {
      type: 'fsRead';
      path: string;
      line?: number | undefined;
      limit?: number | undefined;
      echo: boolean;
    }
  | { type: 'fsWrite'; path: string; content: string; echo: boolean }
  | { type: 'wait'; ms: number }
  | { type: 'end'; stopReason: StopReason }
  | { type: 'crash'; exitCode: number }
  | { type: 'garbage'; line: string };

/** Input shape of a step before defaults are applied (what the JSON files contain). */
export type StepInput =
  | { type: 'update'; update: Record<string, unknown> }
  | {
      type: 'text';
      text: string;
      chunkSize?: number | undefined;
      delayMs?: number | undefined;
      messageId?: string | undefined;
    }
  | {
      type: 'thought';
      text: string;
      chunkSize?: number | undefined;
      delayMs?: number | undefined;
      messageId?: string | undefined;
    }
  | {
      type: 'tool';
      id?: string | undefined;
      title: string;
      kind?: ToolKind | undefined;
      name?: string | undefined;
      rawInput?: unknown;
      rawOutput?: unknown;
      locations?: Array<z.input<typeof ToolLocationSchema>> | undefined;
      content?: ToolContent[] | undefined;
      permission?: 'ask' | 'none' | undefined;
      onAllow?: StepInput[] | undefined;
      onReject?: StepInput[] | undefined;
      status?: 'completed' | 'failed' | undefined;
      delayMs?: number | undefined;
    }
  | { type: 'plan'; entries: Array<z.input<typeof PlanEntrySchema>> }
  | { type: 'usage'; used: number; size: number }
  | {
      type: 'fsRead';
      path: string;
      line?: number | undefined;
      limit?: number | undefined;
      echo?: boolean | undefined;
    }
  | { type: 'fsWrite'; path: string; content: string; echo?: boolean | undefined }
  | { type: 'wait'; ms: number }
  | { type: 'end'; stopReason: StopReason }
  | { type: 'crash'; exitCode: number }
  | { type: 'garbage'; line?: string | undefined };

export const StepSchema: z.ZodType<Step, StepInput> = z.lazy(() =>
  z.discriminatedUnion('type', [
    // Raw `session/update` payload (the `update` object); `sessionId` is injected.
    z.object({
      type: z.literal('update'),
      update: z
        .record(z.string(), z.unknown())
        .refine((u) => typeof u['sessionUpdate'] === 'string', {
          message: 'update.sessionUpdate must be a string',
        }),
    }),
    z.object({ type: z.literal('text'), ...streamedText }),
    z.object({ type: z.literal('thought'), ...streamedText }),
    z.object({
      type: z.literal('tool'),
      id: z.string().min(1).optional(),
      title: z.string().min(1),
      kind: ToolKindSchema.default('other'),
      name: z.string().min(1).optional(),
      rawInput: z.unknown().optional(),
      rawOutput: z.unknown().optional(),
      locations: z.array(ToolLocationSchema).default([]),
      content: z.array(ToolContentSchema).default([]),
      permission: z.enum(['ask', 'none']).default('none'),
      onAllow: z.array(StepSchema).default([]),
      onReject: z.array(StepSchema).default([]),
      /** Final status after the tool "runs"; a rejected permission always yields `failed`. */
      status: z.enum(['completed', 'failed']).default('completed'),
      /** Pause between `in_progress` and the final status. */
      delayMs,
    }),
    z.object({ type: z.literal('plan'), entries: z.array(PlanEntrySchema) }),
    z.object({
      type: z.literal('usage'),
      used: z.number().int().nonnegative(),
      size: z.number().int().positive(),
    }),
    z.object({
      type: z.literal('fsRead'),
      path: z.string().min(1),
      line: z.number().int().nonnegative().optional(),
      limit: z.number().int().positive().optional(),
      /** Stream the file contents (or the error) back as agent text. */
      echo: z.boolean().default(false),
    }),
    z.object({
      type: z.literal('fsWrite'),
      path: z.string().min(1),
      content: z.string(),
      echo: z.boolean().default(false),
    }),
    z.object({ type: z.literal('wait'), ms: z.number().int().nonnegative() }),
    z.object({ type: z.literal('end'), stopReason: StopReasonSchema }),
    z.object({ type: z.literal('crash'), exitCode: z.number().int().min(0).max(255) }),
    z.object({ type: z.literal('garbage'), line: z.string().default('this is not json {') }),
  ]),
);

export const TurnSchema = z.object({
  /** JavaScript regex source tested against the prompt text; absent = matches anything. */
  match: regexSource.optional(),
  steps: z.array(StepSchema),
});
export type Turn = z.infer<typeof TurnSchema>;

export const ScriptSchema = z.object({
  capabilities: z
    .object({ loadSession: z.boolean().default(false) })
    .default({ loadSession: false }),
  /** Replayed as `session/update`s when the client calls `session/load`. */
  onLoad: z.array(StepSchema).default([]),
  /** First turn whose `match` accepts the prompt wins; the last turn is the fallback. */
  turns: z.array(TurnSchema).min(1),
});
export type Script = z.infer<typeof ScriptSchema>;
export type ScriptInput = z.input<typeof ScriptSchema>;

/** Picks the turn for a prompt: first match in order, else the last turn. */
export function selectTurn(script: Script, promptText: string): Turn {
  for (const turn of script.turns) {
    if (turn.match === undefined || new RegExp(turn.match).test(promptText)) {
      return turn;
    }
  }
  const fallback = script.turns.at(-1);
  if (!fallback) throw new Error('script has no turns'); // unreachable: schema requires min(1)
  return fallback;
}
