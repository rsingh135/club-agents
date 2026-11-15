# ADR 0003: Event-sourced hub↔browser protocol

- Status: Accepted
- Date: 2026-11-03

## Context

The browser must mirror a world that changes hundreds of times per second while agents stream, must
survive reloads and hub restarts without losing history, and must stay consistent with what the hub
believes. Ad-hoc REST + "state push" protocols drift and are hard to test.

## Decision

The hub is the source of truth and keeps an append-only `HubEvent` log (`seq, ts, type, payload`)
in SQLite via built-in `node:sqlite`. The browser receives a `snapshot` followed by `events` and
resumes from its last `seq` on reconnect (delta if within the retained window, otherwise a fresh
snapshot). A pure, structurally-sharing `reduce(world, event)` lives in `@club-agents/protocol` and
runs identically in the hub (to build snapshots) and in the browser (to apply deltas).

Commands (`agent.spawn`, `agent.prompt`, `permission.resolve`, ...) carry a client-generated
`commandId`; the hub acks or errors, and duplicates replay the stored ack. A single serial command
loop assigns `seq`, so there are no races. Flood control (chunk coalescing, patch merging, size caps,
per-agent bounds) happens before persistence.

## Consequences

- Deterministic, replayable, property-testable: `fold(events) == fold(snapshotAt(k), events[k..])`.
- Reconnects and multiple tabs are trivial; two clients see identical streams.
- Storage grows with activity; mitigated by snapshots, retention (`snapshot.seq − 50 000`) and
  `agent.remove` deleting that agent's events (privacy beats append-only purity).
- Every new feature is an event + reducer case + schema, which keeps hub and web honest about the
  contract.
