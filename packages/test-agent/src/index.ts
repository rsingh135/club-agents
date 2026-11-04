/**
 * @club-agents/test-agent
 *
 * Library surface of the scripted ACP agent: the zod script schema and a
 * `runTestAgent(script, io)` entry used by `bin.ts` and by hub tests.
 *
 * Scaffold placeholder: the test-agent agent replaces this file.
 */

export const TEST_AGENT_NAME = 'club-agents-test-agent' as const;

/** Resolved by the hub to spawn the agent: `import.meta.resolve('@club-agents/test-agent/bin')`. */
export const TEST_AGENT_BIN_SPECIFIER = '@club-agents/test-agent/bin' as const;
