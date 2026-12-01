# Roadmap

## M0 Scaffold

Monorepo, tooling, CI, `protocol` schemas + reducer + tests, ADRs. GitHub repo created,
multi-human issue opened.

## M1 Hub + fake agent

ACP adapter, agent manager, SQLite event log, WebSocket API, `test-agent`. Integration test spawns
the test agent, runs a turn with a tool call and a permission round-trip. Then verified against real
`claude-agent-acp`.

## M2 World (watch)

`state/` + `net/` against the hub; Pixi `Game` with the flat island, A\*, click-to-walk player,
camera, y-sort; hand-made pixel penguin sheet through `SheetSkinProvider`; zones, emotes and DOM
bubbles driven by `Scheduler`; Roster. Playwright e2e against hub + test-agent.

## M3 Interact

Chat panel with streaming transcript, permission cards, spawn/stop flows.

## M4 Harden

Reconnect/resume, persistence across restarts (`session/load`), error states, performance, a11y,
docs.

## Later

- Claude Code hooks observer adapter (terminal-started sessions appear as penguins).
- Codex / Grok contract tests.
- Multi-human shared world: server-authoritative world state, presence, auth, hosted hub, relay so
  locally running agents connect to a remote hub (tracked in GitHub issue "Multi-human shared
  world").
- Hosted mode.
- Windows: verify agent spawning and the CLI, then add `windows-latest` to the CI matrix.
- Several penguins awaiting permission at once stand on the same spot next to the player and their
  nameplates overlap; give each its own slot.
