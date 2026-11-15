/**
 * @club-agents/test-agent
 *
 * Library surface of the scripted ACP agent: the zod script schema and
 * `runAgent(stream, script)` so the hub can drive it in-process over
 * PassThrough streams. The stdio executable lives in `bin.ts`.
 */
export {
  createAgentApp,
  PERMISSION_OPTIONS,
  runAgent,
  TEST_AGENT_NAME,
  TEST_AGENT_VERSION,
  ulid,
  type RunAgentOptions,
} from './agent.js';
export {
  PlanEntrySchema,
  ScriptSchema,
  selectTurn,
  StepSchema,
  StopReasonSchema,
  ToolContentSchema,
  ToolKindSchema,
  ToolLocationSchema,
  TurnSchema,
  type Script,
  type ScriptInput,
  type Step,
  type StepInput,
  type StopReason,
  type ToolContent,
  type ToolKind,
  type Turn,
} from './script.js';

/** Resolved by the hub to spawn the agent: `import.meta.resolve('@club-agents/test-agent/bin')`. */
export const TEST_AGENT_BIN_SPECIFIER = '@club-agents/test-agent/bin' as const;

/** Bundled scripts, addressable as `@club-agents/test-agent/scripts/<name>.json`. */
export const BUNDLED_SCRIPTS = ['demo', 'cancel', 'crash', 'load', 'garbage'] as const;
export type BundledScript = (typeof BUNDLED_SCRIPTS)[number];
