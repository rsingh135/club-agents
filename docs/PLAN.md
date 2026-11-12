# club-agents — Club Penguin-style world for your AI agents

## Context

Goal: a 2D virtual world (Club Penguin feel) where each penguin is an AI coding agent. Human has an avatar, can **watch** agents work, **chat** with them, **approve permission prompts**, and **spawn/stop** them. Must work with *any* agent (Claude Code, Codex, Grok Build, Gemini CLI, Muse Code...). Single human for v1; multi-human shared world is a tracked future issue.

Repo is empty (one initial commit). Branch `rsingh135/merfolk`. Name chosen: **club-agents** (npm `club-agents` and scope `@club-agents/*` both free; GitHub `rsingh135/club-agents` free, `gh` logged in).

## Key architecture decisions (verified 2026-11-03)

### 1. Agent integration = Agent Client Protocol (ACP)
- ACP (agentclientprotocol.com, by Zed + JetBrains) is the de-facto editor↔agent standard. JSON-RPC 2.0 over stdio; client spawns agent subprocess.
- Covers all four v1 interactions natively: `session/new` + `session/prompt` (chat/spawn), `session/update` stream with `tool_call`/`tool_call_update`/`agent_message_chunk`/`plan`/`usage_update` (watch), `session/request_permission` with `allow_once|allow_always|reject_once|reject_always` options (approve), `session/cancel` + process kill (stop).
- Registry (`cdn.agentclientprotocol.com/registry/v1/latest/registry.json`) gives launch specs (npx package+args or platform binary) for ~50 agents: `claude-acp` (`@agentclientprotocol/claude-agent-acp` 0.100.0, wraps Claude Agent SDK), `codex-acp` (`@zed-industries/codex-acp` 0.16.0), `grok-build` (native, `grok agent stdio`), `gemini` (native `--acp`), Copilot CLI, Goose, OpenCode... Muse Code only via unofficial community adapter.
- SDK: `@agentclientprotocol/sdk` 2.4.0. Default import = ACP v1 stable (`client({name})`, `onRequest/onNotification`, `connectWith(stream, ctx => ctx.request(methods.agent.session.new, …))`, `ndJsonStream(out, in)`). Avoid `/unstable` and `/experimental/v2`.
- Consequence: **one adapter covers every agent**. No per-vendor integration code in v1.

### 2. Deployment = local hub daemon + browser tab
- Agents run on the user's machine, so something local must spawn them. Hub = Node 26 daemon, binds 127.0.0.1, serves the SPA, exposes WebSocket. Start with `npx club-agents` → opens browser. No desktop install.
- Hosted/multi-user later reuses the same hub↔browser protocol (hub moves to a server, agents connect via a tunnel/relay). Not v1.

### 3. Hub↔browser = event-sourced WebSocket protocol
- Hub is source of truth. Append-only `HubEvent` log (seq, ts, type, payload) in SQLite via built-in `node:sqlite` (no native deps).
- Browser receives `snapshot` then events; resumes from last seq on reconnect. Pure reducer `reduce(world, event)` lives in shared `protocol` package, runs identically in hub (build snapshot) and browser (apply deltas). Deterministic, unit-testable, replayable.
- Commands (`prompt`, `cancel`, `resolvePermission`, `spawn`, `stop`) carry `commandId`; hub acks or errors.

### 4. Secondary adapter (post-v1): Claude Code hooks observer
- Claude Code has HTTP hooks (33 events incl. `PreToolUse`, `PermissionRequest`, `Stop`, payload has `session_id`, `cwd`, `tool_name`, `tool_input`) and `claude agents --json` (live session list). Lets terminal-started Claude sessions appear as penguins, with permission approval via hook response. Same `AgentAdapter` interface; v1 abstraction must not preclude it.

### 5. Frontend = Vite + React 19 + PixiJS 8 world viewport
- React owns HUD (chat, permission cards, spawn dialog, roster); Pixi renders world via one imperative `Game` class mounted from a single React component. No `@pixi/react` (declarative tree buys nothing for a per-frame sim), no Phaser 4 (own loop/input duplicates store). Details in web section below.
- Art: original cartoon-vector art drawn in Pixi Graphics (no Disney assets): a tinted penguin rig posed per animation, buildings and props as front elevations. (Superseded the v1 pixel sprite sheets.)

### 6. Tooling
- pnpm workspaces, TS strict ESM, ESLint (typescript-eslint strict-type-checked) + Prettier, vitest, Playwright, GitHub Actions CI. Changesets optional later.

## Package layout

```
club-agents/
  package.json  pnpm-workspace.yaml  tsconfig.base.json  eslint.config.js
  packages/
    protocol/    zod schemas: domain, HubEvent, HubCommand; pure reducer; shared by hub+web
    hub/         Node daemon: ACP adapter, session manager, event log (sqlite), ws+http api, static serve
    web/         Vite+React+Pixi SPA
    test-agent/  scripted fake ACP agent (stdio) for tests + demo mode without API keys
    cli/         `club-agents` bin: starts hub, opens browser
  docs/          ARCHITECTURE.md, ADRs (docs/adr/0001-acp.md …), ROADMAP.md
  .github/workflows/ci.yml
```

## Domain model (`packages/protocol`)

Ids: branded strings. Hub-generated = `ag_`/`tn_`/`msg_`/`pm_` + ULID. ToolCall id = `${agentId}:${acpToolCallId}` (ACP ids only unique per session).

- `AgentKind` {id, name, version, source: registry|builtin|user, launch: npx{package,args} | binary{cmd,args} | command{cmd,args}, env?, installed}
- `Agent` {id, kindId, adapter: 'acp'|'claude-hooks', displayName, appearance{color,seed}, cwd, sessionId, status, statusSince, lastError?, currentTurnId, queuedPrompts, caps{prompt,cancel,setMode,loadSession,resume}, modes?, commands[], title?, plan[], usage?, turnIds[], messageIds[], toolCallIds[], pid?, restartCount}
- `AgentStatus` = starting | idle | busy | awaiting_permission | cancelling | stopping | stopped | crashed | error | detached
- `Turn` {id, agentId, startedAt, endedAt?, stopReason: end_turn|max_tokens|max_turn_requests|refusal|cancelled|error, error?}
- `Message` {id, agentId, turnId, role: user|agent|thought|compaction_summary, text (coalesced), blocks?, complete}
- `ToolCall` {id, agentId, turnId, acpId, title, name?, kind, status (+ client-side `cancelled`), locations[], content[] (capped), rawInput/rawOutput (capped, `truncated` flags), permissionId?}
- `PermissionRequest` {id, agentId, toolCallId, turnId, options[], state: pending|resolved, decision: selected{optionId} | cancelled{reason: user|turn_cancelled|agent_exited|hub_shutdown|timeout}}
- `World` {schemaVersion, seq, kinds, agents, turns, messages, toolCalls, permissions}. Penguin positions NOT in World (web derives from seed + status).

Status transitions (reducer-enforced, property-tested): spawned→starting; ready→idle; error→error; turn.started→busy; permission.requested→awaiting_permission; permission.resolved (none pending)→busy; turn.cancelRequested→cancelling; turn.ended→idle; stopRequested→stopping; exited→stopped (intended) | crashed; hub boot with process gone→detached; revive→starting; removed→deleted.
Invariants: `busy|awaiting_permission|cancelling ⇔ currentTurnId≠null`; `awaiting_permission ⇔ ∃ pending permission`.

Derived selector `activity(agent)`: thinking | typing | tool:<kind> | waiting | sleeping | ghost. Drives animation; not stored.

ACP `session/update` → domain events: `agent_message_chunk`/`agent_thought_chunk`/`user_message_chunk` → `message.appended` (coalesced); `tool_call` → `toolCall.upserted`; `tool_call_update` → `toolCall.updated` (patch; unknown id → stub + warn); `plan` → `agent.planReplaced`; `available_commands_update`/`current_mode_update`/`config_option_update`/`session_info_update`/`usage_update`/`notice`/`compaction_*` → corresponding `agent.*`; `session/request_permission` → `permission.requested`; prompt response → `turn.ended`; process exit → `agent.exited`. Unknown variant → `agent.notice` + debug log, never throw.

## Wire protocol (hub ↔ browser)

```ts
ClientFrame = hello{token, afterSeq|null, clientId} | cmd{commandId, cmd} | ping
ServerFrame = welcome{hubId, protocolVersion, headSeq, defaultCwd?} | snapshot{seq, world} | events{events[]} | ack{commandId, result?} | err{commandId?, code, message} | pong
HubEvent = {seq, ts, agentId?, causationId?, type, payload}
```
- Handshake: `hello` → if `afterSeq` within retained window, send `events` delta (≤500/frame) else `snapshot`. Client asserts `seq === world.seq+1`; gap → reconnect with `afterSeq:null`.
- Events: `kinds.replaced`; `agent.{spawned,ready,error,stopRequested,exited,detached,removed,renamed,modeChanged,commandsReplaced,configOptionsReplaced,infoUpdated,planReplaced,usageUpdated,notice,compaction}`; `turn.{queued,started,cancelRequested,ended}`; `message.{appended,blockAdded,completed}`; `toolCall.{upserted,updated,cancelledByClient}`; `permission.{requested,resolved}`; `hub.{started,stopping}`.
- Commands: `agent.spawn{kindId,cwd,displayName?,confirmInstall?,color?}`→{agentId}; `agent.prompt{agentId,blocks}`→{turnId}; `agent.cancel`; `agent.stop`; `agent.revive`; `agent.remove`; `agent.rename`; `agent.setMode`; `permission.resolve{permissionId, optionId|'cancel'}`; `agent.getLogs`; `kinds.refresh`; `hub.shutdown`.
- Idempotency: `commandId` (client UUID) stored in SQLite `commands` table + LRU; duplicates replay stored ack. Single serial command loop = race-free seq assignment.
- Flood control (`core/coalescer.ts`, before persistence): per (agent, messageId, role) text buffer flushed on 50ms / 4KB / any non-chunk event for same agent; `toolCall.updated` patches merged per tick; `usage_update` last-wins. Size caps in `protocol/limits.ts`: rawInput/rawOutput 32KB, diff text 256KB, tool text 64KB, message 1MB. World bounds per agent (pure, in reducer): 500 messages, 1000 tool calls, 200 turns. WS backpressure: `bufferedAmount > 8MB` → close 1013, client reconnects with `afterSeq`.

## Hub (`packages/hub`)

### AgentAdapter contract (`agents/adapter.ts`)
```ts
interface AgentAdapter { id: 'acp'|'claude-hooks'; spawn?(req, sink): Promise<AgentHandle>; attach?(req & {sessionId}, sink): Promise<AgentHandle>; shutdown(): Promise<void> }
interface AdapterSink { emit(ev: AgentEventInput): void; log(level, msg, data?): void }
interface AgentHandle { agentId; caps; prompt(turnId, blocks): Promise<TurnOutcome>; cancel(): Promise<void>; resolvePermission(id, decision): boolean; setMode?(id); stop({graceMs}): Promise<void> }
```
Adapters emit un-sequenced domain events; `AgentManager` stamps + persists. Adapters never touch persistence or sockets. Hooks observer later implements only `attach` with `caps.prompt=false` etc.; nothing else special-cases adapters.

### ACP adapter behaviour
- spawn: resolve launch (`npx -y <pkg>@<ver> …` or binary), `child_process.spawn` with `cwd`, `ndJsonStream(stdin, stdout)`, `client({name:'club-agents'})` + `connectWith`; `initialize` (advertise `fs:{read,write:true}, terminal:false`), `session/new {cwd, mcpServers:[]}` → `agent.ready`. Pre-ready failure → `agent.error{code}` (auth failures → `auth_required`, UI says "run `claude login`").
- prompt: one in flight per handle (manager queues above). cancel: `session/cancel`, settle pending permissions `cancelled`, 10s escalation to stop. stop: cancel → `session/close` if advertised → close stdin → SIGTERM → SIGKILL; `intended=true`.
- Crash: exit or stream close while not intended → `agent.exited{intended:false}`; in-flight turn → `turn.ended{error:'agent_exited'}`; permissions settled. **No auto-restart** (ghost penguin + "Revive" action). stderr → `~/.club-agents/logs/<agentId>.log` rotating + 200-line ring for `agent.getLogs`.
- Permissions (`acp/permissions.ts`): pending map keyed by `pm_` id; single `settleAll(reason)` called from cancel/crash/stop/shutdown/timeout paths; response to agent always sent before `permission.resolved` emitted. No default timeout (configurable).
- Client fs (`acp/client-fs.ts`): implement read/write sandboxed to session cwd (realpath check, 10MB, UTF-8, `-32602` on violation). Terminal capability `false` in v1 (agents fall back to own shell, still report `kind:'execute'`).
- Hub restart: live agents → `agent.detached`; if kind advertised `loadSession` (or `resume`) and `autoResume`, respawn + `session/load`; **drop all updates during replay** (history already captured), then `agent.ready`. Failure → `agent.error{resume_failed}` + "Respawn" action.

### Persistence (`node:sqlite`, `~/.club-agents/hub.db`, WAL)
Tables: `meta`, `events(seq PK, ts, agent_id, type, payload JSON)`, `snapshots(seq, ts, world)`, `commands(command_id PK, ts, result)`, `agent_runtime(agent_id PK, adapter, kind_id, cwd, session_id, last_status, updated_at)`. Snapshot every 2000 events / 60s, keep 2; boot = latest snapshot + replay. Retention: events older than `snapshot.seq − 50_000` deleted; commands >7d. Forward-only migrations; stored payload versioning via `protocol/schemas/upcast.ts`. Graceful shutdown: `hub.stopping` → stop all handles (5s grace) → snapshot → close.

### Security (localhost daemon that spawns shells)
Bind `127.0.0.1` explicitly (not `localhost`). Per-launch 32-byte token in `<dataDir>/run/<port>.token` (0600), delivered via URL fragment `#t=…`, sent in `hello`, `timingSafeEqual`; unauthenticated sockets closed after 5s. `Origin` must equal `http://127.0.0.1:<port>`; `Host` header checked (DNS rebinding). CSP `default-src 'self'; connect-src ws://127.0.0.1:<port>`. First launch of a kind requires `confirmInstall:true` (npx executes arbitrary code). DB 0600 / data dir 0700; `agent.remove` deletes its events (privacy > append-only).

### Module layout
```
packages/protocol/src: index.ts ids.ts world.ts limits.ts selectors.ts
  schemas/{world,events,commands,frames,upcast}.ts
  reducer/{reduce,agents,messages,toolcalls,permissions,prune}.ts
packages/hub/src: main.ts config.ts log.ts
  server/{http,ws,session}.ts
  core/{hub,event-store,projector,command-handler,coalescer,broadcaster}.ts
  agents/adapter.ts agents/agent-manager.ts
  agents/catalog/{registry,builtin,install}.ts
  agents/acp/{acp-adapter,acp-handle,process,update-mapper,permissions,client-fs}.ts
  persistence/{sqlite,migrations,snapshots}.ts
```
Dependency rules (enforced via `dependency-cruiser`): `server → core → agents/adapter`; `agents/acp → adapter, protocol`; `core → persistence → protocol`; `protocol` imports only `zod`. ACP types never leak past `update-mapper.ts`.

### test-agent (`packages/test-agent`)
Scripted ACP agent over stdio; JSON script (zod): `{capabilities?{loadSession}, onLoad?: Step[], turns: [{match?: regex, steps: Step[]}]}`; steps: `update` (raw ACP), `text` (chunked stream), `tool` (with `permission:'ask'|'none'`, onAllow/onReject), `fsRead`/`fsWrite`, `wait`, `end{stopReason}`, `crash{exitCode}`, `garbage`. Honours `session/cancel`. Doubles as no-API-key demo mode.

## Web (`packages/web`)

### Rendering: PixiJS 8 driven imperatively from ONE React component. No `@pixi/react`, no Phaser.
World is a per-frame simulation fed by a store; nothing in the scene is declarative. A ~200-line `Game` class owning `Application` is testable without React and immune to StrictMode double-mount. Phaser would own loop/input/DOM and need an EventBus bridge. Pure DOM sprites fall over past ~15 penguins with zoom + y-sort. Bubbles/nameplates ARE rendered as an HTML overlay (wrap, emoji, a11y, streaming text).

### Three kinds of state, kept apart
| State | Where | Readers |
|---|---|---|
| Domain `World` | zustand `hub` slice, produced by shared `reduce` | HUD, game via coarse selectors |
| UI (selection, panels, settings, pendingCommands, toasts) | zustand `ui` slice | HUD, game (highlight) |
| Sim/view (pos, path, anim, facing, zone slot, bubble timers) | mutable `SimState` owned by `Game` | game only |

Events batched once per animation frame → one `set()` per frame even at 300 events/s. Reducer must be structurally sharing (unit test: untouched agents keep identity). Game subscribes to `selectAgentFacts` (id, kind, name, status, activeToolKind, hasPlan, usagePct, pendingPermissionId) with shallow equality; message text never flows into the game. Bubble text via throttled selector (≤ every 300ms).

### World semantics (`game/sim/semantics.ts` + `Scheduler.ts`, pure, fake-clock tested)
One scrolling island map (~2400×1400) with zones, not door-separated rooms: monitoring many agents needs everything visible. Side-view 2D with painted background + walkable polygons (Club Penguin convention; isometric costs more art for nothing).

| Agent signal | Zone / behaviour | Cue |
|---|---|---|
| starting | Dock: boat arrives, hops off, walks to Plaza | splash |
| idle | Plaza: slow wander, sits after 20s | — |
| busy, text streaming | stays put, `typing` anim | speech bubble |
| tool read/search | Library: reading slot | book emote |
| tool edit/move/delete | Workshop: workbench, `hammer` | wrench; delete = red X puff |
| tool execute | Boiler Room: terminal prop, `typing` | terminal screen scrolls |
| tool think / thought chunks | Lookout bench, `sit` | thought cloud "…" |
| tool fetch | Lighthouse base | signal emote |
| awaiting_permission | walks to player (or Gate slot if far), stops 48px away, `wave` | pulsing "!" + HUD toast + PermissionCard |
| error / crashed | sits slumped | red x, smoke |
| stopping/stopped | walks to Dock, boards boat, removed after anim | — |
| detached | ghost tint in last position | "Revive" in roster |

Anti-noise: zone changes need dominant tool kind over last 4s AND ≥3s dwell (permission/error/stop bypass). Zone slots, overflow jittered around centroid. Emote queue: one visible, min 1.2s, cap 3, coalesce identical. Speech bubble: tail of current message cut at sentence boundary ≤120 chars, updated ≤ every 300ms, hides 6s after complete; text bubbles only for selected agent + agents within 350px of player (setting to show all). Plan → clipboard prop with `3/7`. Usage → thin bar under nameplate once >50%, green→amber→red. Nameplate: name + kind badge always.

### Engine internals
- Scene: `world` container (camera sets x/y/scale) → `background`, `props`, `entities` (sortableChildren, zIndex=y, feet anchor 0.5/1), `fx`, `debug`. DOM overlay sibling (`pointer-events:none`) for bubbles/nameplates/"!".
- Pathfinding: walkable polygons in `maps/island.ts` → baked 16px grid → A* (8-neighbour, no corner cut) + string pulling. Computed on target change only.
- Tick: Scheduler.update → Mover.step (110px/s, 60 wander; 4-dir facing via scale.x flip) → PenguinView.sync (swap anim only on change) → Camera.update (lerp, clamp, integer px at zoom 1) → BubbleOverlay.layout (single shared `worldToScreen`).
- Sprites: `Spritesheet` per skin with fixed animation contract `ANIMS = idle_{down,up,side}, walk_{…}, sit, wave, typing, reading, hammer, think`; `scaleMode:'nearest'`, `roundPixels`, `resolution: min(dpr,2)`, discrete zoom steps [0.5,0.75,1,1.5,2].
- Input: tap ground → walk player; tap penguin → select; double-tap → chat; `E`/Enter → interact; WASD moves player; wheel zooms.
- React bridge: `WorldCanvas.tsx` only; `Game.create(host, store)` async with `cancelled` guard + idempotent `destroy()`. Game → store only `ui.select`, `ui.setPlayerPos` (10Hz).

### Art (v1: hand-made pixel sprites; since replaced by the vector rig, see top)
`SkinProvider` interface: `getSheet(kindId, seed) → Spritesheet` validated against `ANIMS`. Primary: `SheetSkinProvider` loading Aseprite/TexturePacker JSON via Pixi `Assets` bundle `skins` (one base penguin sheet, per-agent body color via tint or palette variants, kind badge separate). Fallback: `ProceduralSkinProvider` (canvas-drawn) for kinds without a sheet so nothing breaks. Background/props start as flat SVG island → texture; zone/walkable polygons live in data, so art swaps never break navigation. Author sprites at 32×40, 4 walk frames. All original; no Disney assets.

### HUD (React DOM, CSS grid over canvas)
`ChatPanel` (turns, messages grouped by messageId streaming, thoughts collapsed, `ToolCallCard` with diff/terminal/text content + locations, prompt box Enter/Shift+Enter, cancel button; windowed after 300 items) · `PermissionCard` (`role="alertdialog"`, one button per ACP option, always-variants get confirm, Y/N keys, global pending count) · `SpawnDialog` (kind picker from `world.kinds` with installed badge + confirmInstall, cwd input + recent list, optional first prompt, themed name suggestion) · `Roster` (accessible twin of the world: status dot, kind badge, tool icon, usage bar, revive/stop menu) · `Inspector` (raw HubEvents ring 500 when open, plan entries, usage, agent logs, sim debug) · `ConnectionStatus` · `Toasts`. `useCommands()` records `pendingCommands` for spinners/tests.

### Module layout
```
packages/web/src: main.tsx App.tsx
  net/{HubSocket,CommandClient,index}.ts
  state/{store,selectors,batching}.ts state/slices/{hub,ui}.ts
  game/Game.ts game/sim/{SimState,semantics,Scheduler,Mover}.ts game/sim/pathfinding/
  game/scene/{Layers,PenguinView,PropView,Camera}.ts game/input/Pointer.ts game/overlay/BubbleOverlay.ts game/maps/island.ts
  assets/manifest.ts assets/skins/{SkinProvider,SheetSkinProvider,ProceduralSkinProvider}.ts assets/sprites/*.png|json
  ui/WorldCanvas.tsx ui/{ChatPanel,PermissionCard,SpawnDialog,Roster,Inspector,ConnectionStatus,Toasts}/ ui/hooks/useCommands.ts
```
Rules (`eslint-plugin-boundaries`): `protocol ← state ← net|game|ui`; `game` never imports `net`/`ui`; `ui` imports `game` only in `WorldCanvas.tsx`; `net` never imports `game`/`ui`.

### Budget / a11y
60fps with 20 agents (<6ms frame, <30 draw calls); 300 events/s no drops; zero React commits per frame while streaming with chat closed; heap <200MB/hour. Canvas `aria-hidden`; Roster + panels give full keyboard access; permission cards `aria-live="assertive"`, never auto-focus allow-always; `prefers-reduced-motion` disables easing/wander/particles.

## Docs
`docs/ARCHITECTURE.md` (diagram + the above condensed), `docs/adr/0001-acp-as-agent-protocol.md`, `0002-local-hub-plus-browser.md`, `0003-event-sourced-ws-protocol.md`, `0004-pixi-imperative-no-pixi-react.md`, `docs/ROADMAP.md`. README with `npx club-agents` quickstart.

## GitHub
During M0: `gh repo create rsingh135/club-agents --private --source . --push` (confirm with user before push), then open issue "Multi-human shared world" (server-authoritative world, presence, auth, hosted hub, relay for local agents) labelled `roadmap`. CI: `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` on PR.

## Milestones

- **M0 Scaffold**: monorepo, tooling, CI, `protocol` schemas + reducer + tests, ADRs. GitHub repo created, multi-human issue opened.
- **M1 Hub + fake agent**: ACP adapter, session manager, SQLite log, WS API, `test-agent`; integration test spawns test-agent, runs a turn with a tool call + permission round-trip. Then verified against real `claude-agent-acp`.
- **M2 World (watch)**: `state/` + `net/` against hub; Pixi `Game` with flat island, A*, click-to-walk player, camera, y-sort; hand-made pixel penguin sheet via `SheetSkinProvider`; semantics/Scheduler zones + emotes + DOM bubbles; Roster. Playwright e2e vs test-agent.
- **M3 Interact**: chat panel w/ streaming transcript, permission cards, spawn/stop flows.
- **M4 Harden**: reconnect/resume, persistence across restart (`session/load`), error states, perf, a11y, docs.
- **Later**: Claude hooks observer adapter, Codex/Grok contract tests, multi-human (issue), hosted mode.

## Testing strategy
- **protocol**: `fast-check` properties: snapshot/replay equivalence (`fold(events) == fold(snapshotAt(k), events[k..])` ∀k), invariants hold after every step, reducer total (never throws on any union member), bounds respected, status transition table encoded as data and asserted; golden fixture logs → world JSON; schema round-trips; identity preservation for untouched agents.
- **hub unit**: `update-mapper` table-driven per `sessionUpdate` variant incl. partial patches, unknown variant, oversize truncation; `coalescer` with fake timers (flush ordering vs non-chunk events); `AcpHandle` against in-memory ACP agent on crossed PassThrough streams (happy turn, permission allow, cancel mid-turn → pending permission gets `cancelled` + `stopReason:'cancelled'`, updates after cancel, exit mid-turn, `session/load` replay dropped); `client-fs` sandbox escapes (symlink, `..`, outside root); `event-store`/`snapshots` on `:memory:` (seq density, idempotency, retention).
- **hub integration**: boot hub in-process, temp dataDir, catalog = test-agent only, real `ws` client. Scenarios: spawn→prompt→tool_call→permission→approve→end_turn; cancel; crash→crashed→revive; hub restart with loadSession script → idle with no duplicate messages; reconnect with `afterSeq` yields delta, stale yields snapshot; two clients identical streams.
- **contract (opt-in)**: `CLUB_AGENTS_CONTRACT=claude-code pnpm test:contract` against real `claude-agent-acp` (then codex-acp): capabilities parse, `session/new`, "reply PONG" → `agent_message_chunk` + `end_turn`, file-create prompt in temp cwd → `tool_call kind:'edit'` + `request_permission` (reject). Snapshots advertised caps per kind so drift shows in PRs.
- **web**: unit (Scheduler hysteresis/dwell/slots with fake clock, A* + string pulling, HubSocket gap→resnapshot, CommandClient ack/timeout); component tests (ChatPanel grouping, PermissionCard disable-while-pending, SpawnDialog validation); Playwright e2e vs hub+test-agent (roster entry + penguin via `window.__game.debug` in dev, permission toast/card, resolve, stop → boat → removed; `?fast=1` ticker ×10); optional visual regression with `?freeze=1&seed=42`.

## Verification (end-to-end, as the user would)
1. `pnpm install && pnpm build && pnpm test` green; `pnpm lint`, `pnpm typecheck`, `pnpm depcruise` clean.
2. `pnpm dev` (hub + vite) → browser opens `http://127.0.0.1:<port>/#t=…`. Spawn `test-agent` penguin: boat arrives, walks to Plaza. Prompt it: walks to Library/Workshop per scripted tools, bubble shows text, permission request → penguin waves at player, card appears, approve → continues, `end_turn` → Plaza. Stop → boat leaves.
3. Spawn real **Claude Code** (`claude-agent-acp`, existing login) in a scratch repo cwd; prompt "create hello.txt containing hi" → see `edit` tool call in Workshop, permission card, approve, verify file exists. Cancel mid-turn works. Kill hub, restart → agent resumes via `session/load` or shows Revive.
4. Reload tab mid-stream → delta resume, no duplicates. Close hub → ConnectionStatus shows reconnecting, pending commands fail with toast.
5. Security spot-check: `curl -H 'Host: evil.com' http://127.0.0.1:<port>/` → 403; WebSocket without token closed within 5s; wrong Origin → 403.
6. Pick at UI per CLAUDE.md standard (pixel crispness at each zoom, bubble drift, focus rings, reduced-motion) via Chrome tools; fix or file follow-ups.
