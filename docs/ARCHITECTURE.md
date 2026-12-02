# Architecture

What is built, package by package. [DESIGN.md](DESIGN.md) is the original design and stays the
reference for anything not implemented yet; the ADRs in [adr/](adr) record the decisions.

## Overview

```
┌──────────────────────────────── browser tab ────────────────────────────────┐
│  React 19 HUD (chat, permission cards, spawn, roster, inspector, toasts)    │
│        ▲ zustand `hub` slice (World via shared reduce)  ▲ `ui` slice        │
│        │                                                │                   │
│  net/HubSocket ──► state/batching (1 set() per frame) ──► game/Game (Pixi 8) │
│        ▲                                            SimState (pos, anim)    │
└────────┼────────────────────────────────────────────────────────────────────┘
         │ ws://127.0.0.1:<port>/ws   hello/welcome/snapshot/events/cmd/ack/err
┌────────┼────────────────────────── hub (Node) ──────────────────────────────┐
│  server/{http,ws,session}  ── token + Origin/Host checks, static SPA, CSP   │
│        │                                                                    │
│  core/{hub,command-handler,projector,coalescer,broadcaster,event-store}      │
│        │ serial command loop = race-free seq            ▲                   │
│        ▼                                                │                   │
│  agents/agent-manager ── stamps + persists ◄── adapters emit domain events  │
│        │           agents/catalog (registry → cache → builtins)             │
│  agents/acp/…  (ACP adapter, in progress)   persistence/{sqlite,snapshots}  │
│        │ stdio, JSON-RPC 2.0 (ACP)          <dataDir>/hub.db (WAL)          │
└────────┼────────────────────────────────────────────────────────────────────┘
         ▼
  claude-agent-acp · codex-acp · gemini --acp · test-agent (scripted, no API key)

  cli/  `club-agents start` → startHub(config, { adapters }) → prints URL → opens browser
```

## Packages

| Package      | Role                                                             | May import                           |
| ------------ | ---------------------------------------------------------------- | ------------------------------------ |
| `protocol`   | zod schemas, ids, limits, pure `reduce(world, event)`, selectors | `zod`, `ulid` only                   |
| `hub`        | daemon; agent manager; catalog; event log; WS/HTTP               | `protocol`, `test-agent` (dev)       |
| `web`        | SPA; HUD in React, world in PixiJS                               | `protocol`; `hub` (e2e harness only) |
| `test-agent` | scripted ACP agent over stdio                                    | ACP SDK, `zod`                       |
| `cli`        | `club-agents` bin                                                | `hub`; `web` for its `dist/` path    |

Workspace packages resolve from source during typecheck, lint, tests and Vite via the
`@club-agents/source` export condition (`tsconfig.base.json` → `customConditions`,
`vite.shared.ts`); Node at runtime resolves `dist/`. Cross-package and intra-hub layering is
enforced by `.dependency-cruiser.cjs`; web layers by `eslint-plugin-boundaries` in
`eslint.config.js`.

## Key decisions

1. **ACP is the agent integration** ([ADR 0001](adr/0001-acp-as-agent-protocol.md)). One adapter
   covers every agent; `session/update` streams map 1:1 onto domain events; permission prompts are
   `session/request_permission`.
2. **Local hub daemon + browser tab** ([ADR 0002](adr/0002-local-hub-plus-browser.md)). Agents must
   run on the user's machine; the hub binds `127.0.0.1`, serves the SPA and the WebSocket. The same
   protocol later serves a hosted hub.
3. **Event-sourced WebSocket protocol** ([ADR 0003](adr/0003-event-sourced-ws-protocol.md)).
   Append-only `HubEvent` log in SQLite (`node:sqlite`), `snapshot` then `events`, resume by `seq`,
   one pure reducer shared by hub and browser, commands with `commandId` idempotency.
4. **PixiJS driven imperatively from one React component**
   ([ADR 0004](adr/0004-pixi-imperative-no-pixi-react.md)). The world is a per-frame simulation;
   React owns the HUD; a `Game` class owns `Application`; bubbles and nameplates are a DOM overlay.

## Protocol (`packages/protocol`)

`World { schemaVersion, seq, kinds, agents, turns, messages, toolCalls, permissions }`.
Ids are branded strings (`ag_`/`tn_`/`msg_`/`pm_` + ULID; tool call id = `<agentId>:<acpId>`).
`AgentStatus` =
`starting | idle | busy | awaiting_permission | cancelling | stopping | stopped | crashed | error | detached`;
the transition table lives in `reducer/transitions.ts` and is property-tested. Invariants
(`world.ts` → `checkInvariants`): `busy|awaiting_permission|cancelling ⇔ currentTurnId ≠ null`;
`awaiting_permission ⇔ ∃ pending permission`. Per-agent bounds are pruned in `reducer/prune.ts`.
Stored payloads carry `SCHEMA_VERSION`; `schemas/upcast.ts` migrates old rows forward.
Penguin positions are **not** in `World`; the web derives them from status + seed. See
`packages/protocol/README.md` for the module map.

## Hub (`packages/hub`)

- **Entry points.** `startHub(config, { adapters, logger, fetch, dbPath, authTimeoutMs })`
  (`start.ts`) opens the data dir (`0700`) and database, builds the `KindCatalog` and `Hub`, binds
  HTTP + WebSocket, writes `<dataDir>/run/<port>.token` (`0600`) and returns
  `{ hub, port, token, url, close }`. `main.ts` is the `club-agents-hub` bin; the CLI calls
  `startHub` directly.
- **Config** (`config.ts`): zod `HubConfigSchema`; layers `resolveConfig(configFromEnv(), flags)`.
  Host is fixed to `127.0.0.1`. Fields: `port` (4400), `dataDir` (`~/.club-agents`), `autoResume`,
  `acp.fs.{read,write}`, `permissionTimeoutMs`, `registryUrl`, `webDist`, `logLevel`.
- **Core** (`core/`): `Hub` runs one serial command loop (`execute(commandId, cmd)` → `ack | err`,
  duplicates replay the stored result), stamps events with `seq`/`ts`, persists them
  (`event-store.ts`), folds them into the live `World` (`projector.ts`) and fans them out
  (`broadcaster.ts`). `coalescer.ts` merges text chunks (50 ms / 4 KB) and tool-call patches before
  persistence. Snapshots every 2000 events / 60 s, keep 2; boot = latest snapshot + replay.
- **Agents** (`agents/`): `AgentAdapter { id, spawn?, attach?, shutdown }` →
  `AgentHandle { prompt, cancel, resolvePermission, setMode?, stop }`, emitting un-sequenced
  events through an `AdapterSink`. `AgentManager` owns the lifecycle events
  (`agent.spawned/stopRequested/detached/removed/renamed`, `turn.*`) and drops adapter attempts to
  emit them; adapters own `agent.ready/error/exited/...`, `message.*`, `toolCall.*`,
  `permission.*`. `testing.ts` ships `InMemoryAdapter`/`InMemoryHandle` for tests.
- **Catalog** (`agents/catalog/`): `KindCatalog` = registry entries for this platform (fetched
  from `registryUrl`, cached at `<dataDir>/registry.json`) + builtins (`test-agent` always;
  `claude-code`, `codex`, `gemini-cli` only when no registry is available). `InstallGate` requires
  `confirmInstall: true` once per kind (`<dataDir>/confirmed-kinds.json`); `BinaryInstaller`
  downloads registry binaries into `<dataDir>/bin/<id>/<version>/`.
- **ACP adapter** (`agents/acp/`, in progress): `client-fs.ts` (sandboxed `fs/read_text_file` /
  `fs/write_text_file`, realpath-checked against the session cwd, 10 MB cap) and `permissions.ts`
  (pending permission map, `settleAll(reason)`) are in; adapter, handle, process supervision and
  the `session/update` → domain event mapper follow DESIGN.md "ACP adapter behaviour".
- **Persistence** (`persistence/`): `HubDatabase` over `node:sqlite` (WAL, `0600`), tables
  `meta`, `events`, `snapshots`, `commands`, `agent_runtime`; forward-only `migrations.ts`.
- **Server** (`server/`): `http.ts` serves the built SPA with a strict CSP, `/healthz` and
  `/api/healthz`, rejects foreign `Host` headers (403); `ws.ts` accepts `/ws` only with
  `Origin === http://127.0.0.1:<port>` (or no Origin), closes sockets that do not `hello` with the
  token within 5 s (close code 4408, so a page that was merely slow reconnects; a wrong token is
  `unauthorized` and final) and applies backpressure; `session.ts` runs the `hello → welcome → snapshot |
events` handshake and relays commands.

Layering (`.dependency-cruiser.cjs`): `server → core → agents/adapter`; `agents/acp → adapter +
protocol`; `core → persistence → protocol`; `agents/*` never import `server`, `core` or
`persistence`; ACP SDK types never leave `agents/acp/`.

## CLI (`packages/cli`)

`club-agents [start|doctor|db compact] [flags]`, see `src/args.ts` for the grammar and
`src/main.ts` for dispatch.

- `start` (`src/start.ts`): config = resolved web dist < `CLUB_AGENTS_*` env < flags; adapters from
  `src/adapters.ts`; `startHub`; prints `http://127.0.0.1:<port>/#t=<token>`; opens the browser
  with `open` unless `--no-open`; `SIGINT`/`SIGTERM` → `close()`, a second signal forces exit 130.
  Logs go to stderr, the URL to stdout.
- Web dist (`src/web-dist.ts`): `@club-agents/web` is a dependency of the CLI, so
  `createRequire(import.meta.url).resolve('@club-agents/web/package.json')` + `dist/` finds the
  build wherever the packages are installed; falls back to the hub's monorepo-relative default,
  then to the hub's placeholder page with a warning.
- `doctor` (`src/doctor.ts`): Node >= 22.16, `claude/codex/gemini/grok/goose/opencode` on PATH with
  `--version`, registry reachability (5 s timeout), data dir mode/writability, database size, stale
  run tokens, web build. Probes are injected, output is a fixed-width report; exit 1 on a `FAIL`.
- `db compact` (`src/db.ts`): `PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM` through `node:sqlite`;
  refuses while a `run/<port>.token` exists unless `--force`.

## Web (`packages/web`)

Three kinds of state kept apart: domain `World` (zustand `hub` slice fed by `net/HubSocket`
through `state/batching`, one `set()` per animation frame), UI state (`ui` slice: selection,
panels, pending commands, toasts, settings), sim/view state (mutable `SimState` owned by
`game/Game`). The game reads coarse `AgentFacts` through the `GameBridge` (`game/bridge.ts`);
message text reaches it only via the throttled bubble selector. `net/token.ts` moves the `#t=`
token into `sessionStorage` and strips it from the URL; `net/fixture/FixtureHub` fakes a hub for
component tests; `state/devHooks.ts` exposes `window.__clubAgents` for e2e and `?debug=1`.

One island map (`game/maps/island.ts`, 2400×1400) with eight zones (`dock`, `plaza`, `library`,
`workshop`, `boiler_room`, `lookout`, `lighthouse`, `gate`), walkable polygons baked onto a 16 px
grid → A\* + string pulling (`game/sim/pathfinding/`). `game/sim/semantics.ts` maps agent facts to
an intent (zone, animation, emote) and `Scheduler.ts` applies the 4 s dominance / 3 s dwell
hysteresis. Penguins are a vector rig (`game/scene/penguin/rig.ts`) tinted with the agent colour
and posed per animation (`game/sim/anims.ts`) in `PenguinView`; world art is vector Graphics in
`game/scene/art/`. HUD: `ChatPanel`, `PermissionCard`/`PermissionStack`, `SpawnDialog`, `Roster`,
`Inspector`, `ConnectionStatus`, `Toasts`; `ui/WorldCanvas.tsx` is the only React component that
touches the game.

Layering (`eslint-plugin-boundaries`): `protocol ← state ← net | game | ui`; `game` never imports
`net`/`ui`; `net` never imports `game`/`ui`; `ui` imports `game` only in `ui/WorldCanvas.tsx`.

## Testing

- protocol: fast-check properties (snapshot/replay equivalence, invariants, totality, bounds,
  transition table), golden fixtures, schema round-trips.
- hub: coalescer with fake timers, command handler and event store on `:memory:`, catalog against a
  fixture registry, `startHub` over real HTTP + WebSocket with the `InMemoryAdapter`; ACP
  `client-fs`/`permissions` units. Contract tests against real agents are opt-in
  (`pnpm test:contract`).
- test-agent: script schema, agent over crossed streams, bin.
- web: unit (Scheduler, semantics, A\*, Camera, HubSocket, CommandClient, store, token), component
  tests (ChatPanel, PermissionCard, Roster, SpawnDialog) in jsdom; Playwright e2e
  (`packages/web/e2e`) against a real hub booted in-process with a scripted adapter: spawn, prompt
  with tool zones and permission round-trip, cancel, stop, reload mid-stream, hub restart.
- cli: argument grammar, `start` flow with a fake hub, `doctor` with injected probes (inline
  snapshot of the report), `db compact` on a real temp database, web-dist resolution.

See [DEVELOPMENT.md](DEVELOPMENT.md) for how to run all of it.
