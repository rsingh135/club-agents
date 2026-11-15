# ADR 0002: Local hub daemon plus a browser tab

- Status: Accepted
- Date: 2026-11-03

## Context

Agents run on the user's machine, in the user's repositories, with the user's logins. Something
local has to spawn and supervise them. Options: a desktop app (Electron/Tauri), a pure CLI/TUI, or a
local daemon with a web UI. The world is a rich 2D canvas, so a TUI is out; a desktop install adds
friction and release overhead for v1.

## Decision

Ship a Node 26 daemon (`@club-agents/hub`) started by `npx club-agents`. It binds `127.0.0.1`
explicitly, serves the built SPA, exposes a WebSocket, and opens the browser. State lives in
`~/.club-agents` (SQLite, logs, run tokens).

Security posture of a localhost daemon that spawns shells: per-launch 32-byte token delivered in
the URL fragment and checked with `timingSafeEqual`; unauthenticated sockets closed after 5 s;
`Origin` and `Host` headers must match `http://127.0.0.1:<port>` (DNS rebinding); strict CSP;
data dir `0700`, DB and token `0600`.

## Consequences

- No install step, works on every OS with Node.
- Only one human per hub in v1. A hosted/multi-user mode later reuses the same hub↔browser protocol
  with the hub on a server and local agents connecting through a relay (tracked as a roadmap
  issue).
- The browser never talks to agents directly; everything goes through the hub, which is the single
  place to enforce auth and limits.
