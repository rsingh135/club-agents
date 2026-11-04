# Architecture

Condensed from [PLAN.md](PLAN.md); the plan stays the detailed reference until each section is
implemented and documented in place.

## Overview

```
┌──────────────────────────────── browser tab ────────────────────────────────┐
│  React 19 HUD (chat, permission cards, spawn, roster, inspector)            │
│        ▲ zustand `hub` slice (World via shared reduce)  ▲ `ui` slice        │
│        │                                                │                   │
│  net/HubSocket ──► state/batching (1 set() per frame) ──► game/Game (Pixi 8) │
│        ▲                                            SimState (pos, anim)    │
└────────┼────────────────────────────────────────────────────────────────────┘
         │ ws://127.0.0.1:<port>/ws   hello/snapshot/events/cmd/ack
┌────────┼────────────────────────── hub (Node 26) ───────────────────────────┐
│  server/{http,ws,session}  ── token + Origin/Host checks, static SPA, CSP   │
│        │                                                                    │
│  core/{hub,command-handler,projector,coalescer,broadcaster,event-store}      │
│        │ serial command loop = race-free seq            ▲                   │
│        ▼                                                │                   │
│  agents/agent-manager ── stamps + persists ◄── adapters emit domain events  │
│        │                                                                    │
│  agents/acp/{acp-adapter,acp-handle,process,update-mapper,permissions,fs}   │
│        │                               persistence/{sqlite,snapshots}       │
│        │ stdio, JSON-RPC 2.0 (ACP)     ~/.club-agents/hub.db (WAL)          │
└────────┼────────────────────────────────────────────────────────────────────┘
         ▼
  claude-agent-acp · codex-acp · gemini --acp · grok agent stdio · test-agent
```

## Packages

| Package      | Role                                                             | May import                     |
| ------------ | ---------------------------------------------------------------- | ------------------------------ |
| `protocol`   | zod schemas, ids, limits, pure `reduce(world, event)`, selectors | `zod`, `ulid` only             |
| `hub`        | daemon; ACP adapter; event log; WS/HTTP                          | `protocol`, `test-agent` (dev) |
| `web`        | SPA; HUD in React, world in PixiJS                               | `protocol`                     |
| `test-agent` | scripted ACP agent over stdio                                    | ACP SDK, `zod`                 |
| `cli`        | `club-agents` bin                                                | `hub`                          |

Workspace packages resolve from source during typecheck, lint, tests and Vite via the
`@club-agents/source` export condition (`tsconfig.base.json` → `customConditions`); Node at
runtime resolves `dist/`.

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

## Domain model (protocol)

`World { schemaVersion, seq, kinds, agents, turns, messages, toolCalls, permissions }`.
Ids are branded strings (`ag_`/`tn_`/`msg_`/`pm_` + ULID). `AgentStatus` =
`starting | idle | busy | awaiting_permission | cancelling | stopping | stopped | crashed | error | detached`,
transitions enforced by the reducer and property-tested. Invariants:
`busy|awaiting_permission|cancelling ⇔ currentTurnId ≠ null`; `awaiting_permission ⇔ ∃ pending permission`.
Penguin positions are **not** in `World`; the web derives them from status + seed.

## Hub

- `AgentAdapter { spawn?, attach?, shutdown }` → `AgentHandle { prompt, cancel, resolvePermission, setMode?, stop }`,
  emitting un-sequenced events through an `AdapterSink`. Adapters never touch persistence or sockets.
- ACP adapter: spawn via registry launch spec, `initialize` (fs read/write, no terminal),
  `session/new`; crash → ghost penguin + "Revive" (no auto-restart); permissions settled on every
  cancel/crash/stop path, response to agent always precedes `permission.resolved`.
- Flood control before persistence: text chunks coalesced (50 ms / 4 KB), tool patches merged per
  tick, caps from `protocol/limits.ts`, per-agent world bounds pruned in the reducer.
- Persistence: `events`, `snapshots` (every 2000 events / 60 s, keep 2), `commands` (idempotency),
  `agent_runtime`. Boot = latest snapshot + replay.
- Security: per-launch token in URL fragment, `timingSafeEqual`; `Origin`/`Host` checked; strict CSP;
  first install of an agent kind requires explicit confirmation.

Layering (enforced by `.dependency-cruiser.cjs`):
`server → core → agents/adapter`; `agents/acp → adapter + protocol`; `core → persistence → protocol`.
ACP SDK types never leak outside `agents/acp/`.

## Web

Three kinds of state kept apart: domain `World` (zustand `hub` slice), UI state (`ui` slice),
sim/view state (mutable `SimState` owned by `Game`). The game reads coarse `AgentFacts` through the
`GameBridge` (`src/game/bridge.ts`); message text never enters the game except via the throttled
bubble selector. One island map with zones (Dock, Plaza, Library, Workshop, Boiler Room, Lookout,
Lighthouse, Gate), walkable polygons → 16 px grid → A\*. Sprites follow the contract in
`src/assets/skins/contract.ts`; a procedural skin is the fallback.

Layering (enforced by `eslint-plugin-boundaries`): `protocol ← state ← net | game | ui`;
`game` never imports `net`/`ui`; `net` never imports `game`/`ui`; `ui` imports `game` only in
`ui/WorldCanvas.tsx`.

## Testing

- protocol: fast-check properties (snapshot/replay equivalence, invariants, totality, bounds),
  golden fixtures, schema round-trips.
- hub: table-driven `update-mapper`, coalescer with fake timers, `AcpHandle` against an in-memory
  agent, sqlite on `:memory:`, in-process integration against `test-agent` over real `ws`.
- contract (opt-in): `CLUB_AGENTS_CONTRACT=claude-code pnpm test:contract` against real agents.
- web: unit (Scheduler, A\*, HubSocket, CommandClient), component tests, Playwright e2e against
  hub + test-agent.
