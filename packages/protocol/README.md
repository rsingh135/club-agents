# @club-agents/protocol

The contract shared by the hub and the browser: zod schemas for the domain, the
`HubEvent` log entry, `HubCommand`s and WebSocket frames, plus the pure
`reduce(world, event)` reducer and the derived selectors. It imports only `zod`
and `ulid`, has no I/O, and runs identically in Node and the browser.

```ts
import { emptyWorld, reduce, HubEventSchema, agentFacts } from '@club-agents/protocol';

let world = emptyWorld();
for (const raw of log) world = reduce(world, HubEventSchema.parse(raw));
const facts = agentFacts(world); // what the Pixi game renders
```

## Module map

| File                                                       | Contents                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `ids.ts`                                                   | Branded ids (`AgentId`, `TurnId`, `MessageId`, `PermissionId`, `ToolCallId`, `KindId`), `newId`, `toolCallId` |
| `limits.ts`                                                | Size caps shared with the hub mapper/coalescer, `WORLD_BOUNDS`                                                |
| `world.ts`                                                 | `SCHEMA_VERSION`, `emptyWorld()`, `checkInvariants()`                                                         |
| `selectors.ts`                                             | `agentFacts`, `activity`, `pendingPermissions`, `messagesForAgent`, `toolCallsForTurn`, `latestUtterance`     |
| `schemas/world.ts`                                         | Entities: `AgentKind`, `Agent`, `Turn`, `Message`, `ToolCall`, `PermissionRequest`, `World`                   |
| `schemas/events.ts`                                        | `HubEventSchema` (discriminated on `type`), `HubEventInput`, `sequenceEvent`                                  |
| `schemas/commands.ts`                                      | `HubCommandSchema`, `HubCommandResultSchemas`                                                                 |
| `schemas/frames.ts`                                        | `ClientFrameSchema`, `ServerFrameSchema`, `PROTOCOL_VERSION`, `HubErrorCode`                                  |
| `schemas/upcast.ts`                                        | Forward-only migrations of persisted worlds/events (`upcastWorld`, `upcastEvent`)                             |
| `reducer/reduce.ts`                                        | `reduce`, `replay`, `SeqGapError`                                                                             |
| `reducer/transitions.ts`                                   | `TRANSITIONS` table, `transition`, `triggerOf`                                                                |
| `reducer/{agents,messages,toolcalls,permissions,prune}.ts` | Per-aggregate handlers and bounded pruning                                                                    |

## Ids

Hub-generated ids are `<prefix>_<ULID>` (`ag_`, `tn_`, `msg_`, `pm_`), monotonic
within a process. A tool call's id is `${agentId}:${acpToolCallId}` because ACP
ids are only unique per session (`toolCallId()` / `parseToolCallId()`).

## Event taxonomy

Every event is `{ seq, ts, type, payload, agentId?, causationId? }`. Agent-scoped
events carry `agentId` in the envelope; `kinds.*` and `hub.*` must not. Payload
shapes below are abbreviated; the schemas are the source of truth.

| Type                          | Scope  | Payload                                                   | Reducer effect                                                                                                                                                                                         |
| ----------------------------- | ------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kinds.replaced`              | global | `{ kinds: AgentKind[] }`                                  | Replaces `world.kinds`                                                                                                                                                                                 |
| `agent.spawned`               | agent  | `{ kindId, adapter, displayName, appearance, cwd, pid? }` | New agent → `starting`. Existing terminal agent → revive: `starting`, `restartCount+1`, session fields reset, history kept                                                                             |
| `agent.ready`                 | agent  | `{ sessionId, caps, modes?, title? }`                     | `starting\|detached → idle`; stores session data, clears `lastError`                                                                                                                                   |
| `agent.error`                 | agent  | `{ code, message }`                                       | `→ error`; closes open turns (`stopReason: error`), cancels pending permissions, sets `lastError`                                                                                                      |
| `agent.stopRequested`         | agent  | `{}`                                                      | `→ stopping`; closes open turns (`cancelled`), cancels pending permissions                                                                                                                             |
| `agent.exited`                | agent  | `{ exitCode, signal, intended }`                          | `intended → stopped`, else `→ crashed`; closes open turns, cancels permissions, drops `pid`                                                                                                            |
| `agent.detached`              | agent  | `{}`                                                      | `→ detached` (hub restarted, process gone); closes open turns                                                                                                                                          |
| `agent.removed`               | agent  | `{}`                                                      | Deletes the agent and all its turns/messages/tool calls/permissions                                                                                                                                    |
| `agent.renamed`               | agent  | `{ displayName }`                                         | Sets `displayName`                                                                                                                                                                                     |
| `agent.modeChanged`           | agent  | `{ currentModeId, availableModes? }`                      | Updates `modes` (keeps known `availableModes` when omitted)                                                                                                                                            |
| `agent.commandsReplaced`      | agent  | `{ commands }`                                            | Replaces `commands`                                                                                                                                                                                    |
| `agent.configOptionsReplaced` | agent  | `{ configOptions }`                                       | Replaces `configOptions`                                                                                                                                                                               |
| `agent.infoUpdated`           | agent  | `{ title: string \| null }`                               | Sets or clears `title`                                                                                                                                                                                 |
| `agent.planReplaced`          | agent  | `{ entries: PlanEntry[] }`                                | Replaces `plan` (capped at `MAX_PLAN_ENTRIES`)                                                                                                                                                         |
| `agent.usageUpdated`          | agent  | `{ used, size, cost? }`                                   | Sets `usage`                                                                                                                                                                                           |
| `agent.notice`                | agent  | `{ level, message, data? }`                               | None (clients toast / log it)                                                                                                                                                                          |
| `agent.compaction`            | agent  | `{ phase: started \| completed }`                         | Sets `compacting`                                                                                                                                                                                      |
| `turn.queued`                 | agent  | `{ turnId, blocks }`                                      | Creates a queued `Turn`, appends to `queuedPrompts` and `turnIds` (ignored once the agent is stopping/terminal)                                                                                        |
| `turn.started`                | agent  | `{ turnId }`                                              | `idle → busy`; sets `currentTurnId`, dequeues, creates the turn if it was never queued                                                                                                                 |
| `turn.cancelRequested`        | agent  | `{ turnId }`                                              | `busy\|awaiting_permission → cancelling` for the current turn; cancels its pending permissions                                                                                                         |
| `turn.ended`                  | agent  | `{ turnId, stopReason, error? }`                          | Ends the turn (idempotent). Current turn: `→ idle`, completes open messages, cancels pending permissions; `cancelled\|error` also cancels live tool calls. Queued turn: dequeued                       |
| `message.appended`            | agent  | `{ messageId, turnId, role, text }`                       | Creates or appends coalesced text (capped at `MESSAGE_TEXT_MAX_CHARS`, sets `truncated`)                                                                                                               |
| `message.blockAdded`          | agent  | `{ messageId, turnId, role, block }`                      | Creates if needed, appends a non-text block (capped at `MAX_MESSAGE_BLOCKS`)                                                                                                                           |
| `message.completed`           | agent  | `{ messageId }`                                           | `complete = true`, `completedAt = ts`                                                                                                                                                                  |
| `toolCall.upserted`           | agent  | `ToolCall` minus `agentId`/`permissionId`                 | Creates or replaces the call (keeps `permissionId`, `createdAt`)                                                                                                                                       |
| `toolCall.updated`            | agent  | `{ toolCallId, turnId?, patch }`                          | Applies the patch (`content`/`locations` replace); unknown id → stub titled "Unknown tool call"                                                                                                        |
| `toolCall.cancelledByClient`  | agent  | `{ toolCallId }`                                          | `pending\|in_progress → cancelled`                                                                                                                                                                     |
| `permission.requested`        | agent  | `{ permissionId, toolCallId, turnId, options }`           | `busy → awaiting_permission`; stubs the tool call if unknown; links `toolCall.permissionId`. If the agent is not `busy`/`awaiting_permission` the request is stored already `cancelled/turn_cancelled` |
| `permission.resolved`         | agent  | `{ permissionId, decision }`                              | Resolves (idempotent); `awaiting_permission → busy` once no permission is pending                                                                                                                      |
| `hub.started`                 | global | `{ hubId, protocolVersion }`                              | None                                                                                                                                                                                                   |
| `hub.stopping`                | global | `{ reason? }`                                             | None                                                                                                                                                                                                   |

## Status machine

`TRANSITIONS[trigger][from] = to` in `reducer/transitions.ts`; `agent.exited` is
split into `agent.exited:intended` / `agent.exited:unintended` by `triggerOf`.
Pairs without an edge leave the status unchanged and the reducer ignores the
event (or applies only its data). State-dependent guards (current turn, no
permission still pending) live in the reducer.

```
spawned  : stopped|crashed|error|detached → starting           (new agent → starting)
ready    : starting|detached → idle
error    : starting|idle|busy|awaiting_permission|cancelling|stopping|detached → error
turn.started          : idle → busy
permission.requested  : busy → awaiting_permission
permission.resolved   : awaiting_permission → busy             (when none pending)
turn.cancelRequested  : busy|awaiting_permission → cancelling  (current turn only)
turn.ended            : busy|awaiting_permission|cancelling → idle (current turn only)
stopRequested         : starting|idle|busy|awaiting_permission|cancelling|error|detached → stopping
exited:intended       : live|error|detached → stopped
exited:unintended     : live|error → crashed
detached              : live|error → detached
```

Invariants (checked by `checkInvariants`, property-tested after every step):

- `status ∈ {busy, awaiting_permission, cancelling} ⇔ currentTurnId ≠ null`
- `status = awaiting_permission ⇔ ∃ pending permission for the agent`
- every id listed on an agent exists and points back to it; record keys equal ids
- queued turns are unstarted; the current turn is running

The reducer keeps these under _any_ order of hub events by closing turns and
settling permissions itself when an agent errors, exits, detaches or is asked to
stop; the hub's later `turn.ended` / `permission.resolved` are then no-ops.

## Bounds and pruning

Per-agent bounds (`WORLD_BOUNDS`: 500 messages, 1000 tool calls, 200 turns) are
enforced deterministically after every event, oldest first. The current and
queued turns and tool calls with a pending permission are protected, so the hard
cap is `max + protected`. A pruned tool call takes its resolved permission along.
Bounds are independent: a message may outlive its turn's record. Tests pass
smaller bounds through `reduce(world, event, { bounds })`.

Per-event size caps (`RAW_IO_MAX_CHARS`, `DIFF_TEXT_MAX_CHARS`, `TOOL_TEXT_MAX_CHARS`,
`MAX_TOOL_CONTENT_ITEMS`, ...) are applied by the hub before persistence; the
reducer only caps what spans events (message text and block count).

## Reducer guarantees

- **Pure**: no clock, no ids minted; all timestamps come from `event.ts`.
- **Total**: never throws for any `HubEvent`, including ones that do not apply
  (unknown agent, inadmissible transition, already-ended turn). The single
  exception is `SeqGapError`, thrown iff `event.seq !== world.seq + 1`; a client
  that sees it reconnects with `afterSeq: null`.
- **Structurally sharing**: untouched entities and collections keep identity.
- **Replayable**: `replay(parse(json(worldAt(k))), events[k..]) deepEquals replay(events)` for all `k`.

## Wire protocol

```ts
ClientFrame = hello{token, afterSeq|null, clientId} | cmd{commandId, cmd: HubCommand} | ping
ServerFrame = welcome{hubId, protocolVersion, headSeq, defaultCwd?} | snapshot{seq, world} | events{events[]}
            | ack{commandId, result?} | err{commandId?, code: HubErrorCode, message} | pong
```

Commands are flat (`{ type: 'agent.prompt', agentId, blocks }`); `permission.resolve`
takes `choice: { type: 'option', optionId } | { type: 'cancel' }`. `HubCommandResultSchemas`
gives the `ack.result` shape per command type.

## Testing

`pnpm --filter @club-agents/protocol test` runs unit tests, golden fixtures
(`src/__fixtures__/golden/*.json`: event log → expected world) and fast-check
properties driven by `src/__fixtures__/scenario.ts`, a model-based generator that
turns an integer array into a plausible (and occasionally out-of-order) hub log.
Properties: never throws, invariants after every step, snapshot/replay
equivalence for every `k`, transitions only along table edges, structural
sharing, and bounds with tiny limits.
