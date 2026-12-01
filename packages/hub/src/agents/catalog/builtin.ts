/**
 * Built-in agent kinds: the fallback when the registry is unreachable and no
 * cache exists, plus `test-agent` (always present; the no-API-key demo).
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

import { asKindId, type AgentKind } from '@club-agents/protocol';

export const TEST_AGENT_KIND_ID = 'test-agent';
export const TEST_AGENT_BIN_SPECIFIER = '@club-agents/test-agent/bin';

/** Absolute path of the scripted test agent's bin, or `null` when the package is not resolvable. */
export function resolveTestAgentBin(): string | null {
  try {
    return createRequire(import.meta.url).resolve(TEST_AGENT_BIN_SPECIFIER);
  } catch {
    return null;
  }
}

/** `bin` overrides where the agent lives (the published CLI ships it bundled). */
export function testAgentKind(
  execPath: string = process.execPath,
  bin: string | null = resolveTestAgentBin(),
): AgentKind {
  return {
    id: asKindId(TEST_AGENT_KIND_ID),
    name: 'Test agent',
    version: '0.0.0',
    description: 'Scripted fake agent for demos and tests; needs no API key.',
    source: 'builtin',
    launch: { type: 'command', cmd: execPath, args: bin === null ? [] : [bin] },
    installed: bin !== null && existsSync(bin),
  };
}

/**
 * Pinned versions of the fallback npx kinds (docs/DESIGN.md: `npx -y <pkg>@<ver>`).
 * Never unpinned: after the one-time confirmation an unpinned spec would run
 * whatever npm serves as `latest` without asking again.
 */
export const CLAUDE_AGENT_ACP_VERSION = '0.100.0';
export const CODEX_ACP_VERSION = '0.16.0';

/** Kinds offered when the registry cannot be loaded. `installed` is filled by the catalog. */
export function fallbackBuiltinKinds(): AgentKind[] {
  return [
    {
      id: asKindId('claude-code'),
      name: 'Claude Code',
      version: CLAUDE_AGENT_ACP_VERSION,
      description: "ACP wrapper for Anthropic's Claude Code (needs `claude login`).",
      source: 'builtin',
      launch: {
        type: 'npx',
        package: `@agentclientprotocol/claude-agent-acp@${CLAUDE_AGENT_ACP_VERSION}`,
        args: [],
      },
      installed: false,
    },
    {
      id: asKindId('codex'),
      name: 'Codex',
      version: CODEX_ACP_VERSION,
      description: "ACP adapter for OpenAI's Codex.",
      source: 'builtin',
      launch: {
        type: 'npx',
        package: `@zed-industries/codex-acp@${CODEX_ACP_VERSION}`,
        args: [],
      },
      installed: false,
    },
    {
      id: asKindId('gemini-cli'),
      name: 'Gemini CLI',
      description: 'Google Gemini CLI in ACP mode (`gemini --acp`).',
      source: 'builtin',
      launch: { type: 'binary', cmd: 'gemini', args: ['--acp'] },
      installed: false,
    },
  ];
}
