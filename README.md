# club-agents

A Club Penguin-style 2D world where every penguin is an AI coding agent.

You get an avatar. Each agent you spawn (Claude Code, Codex, Gemini CLI, Grok Build, Goose, ...)
is a penguin on the island. Watch them walk to the Library when they read, to the Workshop when
they edit, to the Boiler Room when they run commands. When one needs permission it waddles over
and waves at you. Chat with any of them, approve or reject what they ask, spawn more, stop them.

Agents are integrated through the [Agent Client Protocol](https://agentclientprotocol.com) (ACP),
so one adapter works for every agent that speaks it; no per-vendor code.

## Quickstart

```sh
npx club-agents
```

That starts a local hub on `127.0.0.1`, opens your browser and drops you on the island. Agents run on
your machine with your existing logins (e.g. `claude login`); nothing leaves your computer except
whatever the agents themselves talk to.

Try it without any API keys: spawn the built-in `test-agent`, a scripted penguin.

## How it works

```
 browser (Vite + React 19 HUD, PixiJS 8 world)
        │  WebSocket: snapshot + event stream, commands with acks
        ▼
 hub (Node 26 daemon on 127.0.0.1) ── SQLite event log (node:sqlite)
        │  ACP over stdio (JSON-RPC 2.0)
        ▼
 agent subprocesses: claude-agent-acp, codex-acp, gemini --acp, ...
```

- The hub is the source of truth: an append-only `HubEvent` log; the browser applies the same pure
  reducer as the hub, so it can resume from any sequence number.
- Penguin positions are not state; the world derives them from agent status and tool activity.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), the [ADRs](docs/adr) and the
[roadmap](docs/ROADMAP.md).

## Development

Requirements: Node >= 26, pnpm >= 12.

```sh
pnpm install
pnpm exec playwright install chromium   # once, for e2e
pnpm build                              # all packages, topological order
pnpm dev                                # hub (tsx watch) + Vite dev server with /ws and /api proxied
```

Checks, all of which must pass before a PR merges (CI runs the same):

```sh
pnpm typecheck && pnpm lint && pnpm format:check && pnpm depcruise && pnpm test && pnpm e2e
```

Package layout (`pnpm` workspaces, scope `@club-agents/*`):

| Package               | Purpose                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `packages/protocol`   | zod schemas (domain, events, commands, frames) and the pure world reducer |
| `packages/hub`        | Node daemon: ACP adapter, agent manager, SQLite event store, WS/HTTP API  |
| `packages/web`        | Vite + React + PixiJS browser app                                         |
| `packages/test-agent` | Scripted fake ACP agent for tests and the no-key demo mode                |
| `packages/cli`        | `club-agents` bin: starts the hub and opens the browser                   |

Dependency direction is enforced: `dependency-cruiser` for the hub's internal layering and
cross-package rules, `eslint-plugin-boundaries` for the web app's layers.

## Disclaimer

club-agents is an independent open-source project. It is not affiliated with, endorsed by or
connected to The Walt Disney Company or Club Penguin. All art is original; no Club Penguin assets
are used.

## License

[MIT](LICENSE) © 2026 Ranveer Singh
