# ADR 0001: Agent Client Protocol (ACP) as the agent integration

- Status: Accepted
- Date: 2026-11-03

## Context

club-agents must work with any coding agent (Claude Code, Codex, Gemini CLI, Grok Build, Goose,
Copilot CLI, ...) and needs four interactions: spawn/chat, watch activity, approve permission
prompts, stop. Each vendor has its own SDK, hooks or TUI; integrating them one by one is unbounded
work and brittle.

ACP (agentclientprotocol.com, Zed + JetBrains) is the de-facto editor↔agent standard: JSON-RPC 2.0
over stdio, client spawns the agent subprocess. Its surface maps exactly onto our needs:
`session/new` + `session/prompt` (spawn/chat), `session/update` stream with `tool_call`,
`tool_call_update`, `agent_message_chunk`, `plan`, `usage_update` (watch),
`session/request_permission` (approve), `session/cancel` + process kill (stop). A public registry
lists launch specs for ~50 agents, including `claude-agent-acp` and `codex-acp`.

## Decision

Integrate agents exclusively through ACP v1 stable via `@agentclientprotocol/sdk` (default import;
no `/unstable`, no `/experimental/v2`). One `AcpAdapter` behind an `AgentAdapter` interface. ACP
types never leak past `agents/acp/update-mapper.ts`; the rest of the system speaks domain events.

The `AgentAdapter` abstraction leaves room for a second, observe-only adapter (Claude Code HTTP
hooks) so terminal-started sessions can appear as penguins later.

## Consequences

- No per-vendor integration code in v1; new agents work as soon as they appear in the registry.
- We inherit ACP's limits: agents that do not speak ACP (or only via community adapters) are out of
  scope until they do.
- Spawning via `npx` executes third-party code, so the first launch of a kind requires explicit
  user confirmation.
- Contract tests against real agents (`pnpm test:contract`) guard against drift between vendors.
