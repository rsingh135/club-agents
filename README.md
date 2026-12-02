# Club Agents

A 2D penguin island where every penguin is an AI coding agent. Inspired by Club Penguin.

![The Club Agents island: four penguins in the plaza, one asking permission to edit a file, with its chat transcript on the right](docs/assets/screenshot.png)

You get an avatar. Each agent you spawn (Claude Code, Codex, Gemini CLI, Grok Build, Goose, ...)
is a penguin on the island. Watch them walk to the Library when they read, to the Workshop when
they edit, to the Boiler Room when they run commands. When one needs permission it waddles over
and waves at you. Chat with any of them, approve or reject what they ask, spawn more, stop them.

Agents are integrated through the [Agent Client Protocol](https://agentclientprotocol.com) (ACP),
so one adapter works for every agent that speaks it; no per-vendor code.

## Quickstart

Requires Node >= 22.16 (22 LTS, 24 LTS or newer) on macOS or Linux; Windows is untested. Run it
from your project folder:

```sh
npx club-agents
```

or install the `club-agents` command globally with `npm install -g club-agents`.

`start` (the default command) boots the hub on `127.0.0.1:4400`, prints `http://127.0.0.1:4400/#t=<token>` and opens it
in your browser. The token in the URL fragment is minted per launch; keep the tab, or copy the URL
from the terminal. Everything (agents, event log, logs) stays on your machine under
`~/.club-agents`.

Click **+ Add penguin**: pick a colour and an agent, check the project folder (it defaults to your
last one, else the folder you started `club-agents` in, so start it from your project) and
optionally give it a first task. Pick the built-in **Test agent** to see a scripted penguin without
any API key. Real agents run with your existing logins (for example `claude login`); the first
launch of an agent asks you to confirm the download because `npx` executes third-party code.

### The `club-agents` command

```
club-agents [start] [--port n] [--data-dir path] [--web-dist path] [--no-open]
                    [--no-auto-resume] [--permission-timeout-ms n] [--registry-url url]
                    [--log-level trace|debug|info|warn|error|fatal|silent]
club-agents doctor        # Node version, agent CLIs on PATH, registry reachability, data dir, web build
club-agents db compact    # checkpoint + VACUUM ~/.club-agents/hub.db (stop the hub first)
club-agents --version | --help
```

Flags beat `CLUB_AGENTS_*` environment variables (`CLUB_AGENTS_PORT`, `CLUB_AGENTS_DATA_DIR`,
`CLUB_AGENTS_WEB_DIST`, `CLUB_AGENTS_LOG_LEVEL`, ...), which beat defaults.

```
$ club-agents doctor
club-agents doctor

  ok    Node.js       v26.0.0 (>= 22.16 required)
  ok    claude        /Users/me/.local/bin/claude — 2.1.318 (Claude Code)
  ok    codex         /opt/homebrew/bin/codex — codex-cli 0.162.1
  --    gemini        not on PATH
  ...
  ok    ACP registry  https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json — 44 agents
  --    Data dir      /Users/me/.club-agents does not exist yet (created 0700 on start)
  ok    Web app       .../node_modules/club-agents/dist/web
```

### From a checkout

```sh
pnpm install
pnpm build                          # protocol, hub, web, test-agent, cli
node packages/cli/dist/main.js      # = `club-agents start`
```

## Status

Early (0.x) and under active development: expect rough edges and breaking changes between minor
versions. Spawning, chatting with, approving and stopping any ACP agent works end to end; see
[docs/ROADMAP.md](docs/ROADMAP.md) for what is next.

## How it works

```
 browser (Vite + React 19 HUD, PixiJS 8 world)
        │  WebSocket: snapshot + event stream, commands with acks
        ▼
 hub (Node daemon on 127.0.0.1) ── SQLite event log (node:sqlite)
        │  ACP over stdio (JSON-RPC 2.0)
        ▼
 agent subprocesses: claude-agent-acp, codex-acp, gemini --acp, test-agent, ...
```

- The hub is the source of truth: an append-only `HubEvent` log; the browser applies the same pure
  reducer as the hub, so it can resume from any sequence number.
- Penguin positions are not state; the world derives them from agent status and tool activity.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), the
[ADRs](docs/adr) and the [roadmap](docs/ROADMAP.md).

## Development

```sh
pnpm install
pnpm exec playwright install chromium   # once, for e2e
pnpm dev                                # hub (tsx watch, :4400) + Vite (:5173, proxies /ws and /api)
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm e2e
```

[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) has the full loop, e2e and contract tests, and how to
add an agent kind or a zone. See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request,
and [SECURITY.md](SECURITY.md) to report a vulnerability.

Package layout (`pnpm` workspaces, scope `@club-agents/*`):

| Package               | Purpose                                                                           |
| --------------------- | --------------------------------------------------------------------------------- |
| `packages/protocol`   | zod schemas (domain, events, commands, frames) and the pure world reducer         |
| `packages/hub`        | Node daemon: agent manager, catalog, ACP adapter, SQLite event store, WS/HTTP API |
| `packages/web`        | Vite + React + PixiJS browser app                                                 |
| `packages/test-agent` | Scripted fake ACP agent for tests and the no-key demo mode                        |
| `packages/cli`        | `club-agents` bin: `start`, `doctor`, `db compact`                                |

Dependency direction is enforced: `dependency-cruiser` for the hub's internal layering and
cross-package rules, `eslint-plugin-boundaries` for the web app's layers.

## Disclaimer

Club Agents is an independent open-source project. It is not affiliated with, endorsed by or
connected to The Walt Disney Company or Club Penguin. All art is original; no Club Penguin assets
are used.

## License

[MIT](LICENSE) © 2026 Ranveer Singh
