# test-agent scripts

JSON scripts replayed by `club-agents-test-agent <script.json>`. Validated with zod on load.

Shape (see `docs/PLAN.md`, "test-agent"):

```jsonc
{
  "capabilities": { "loadSession": false },
  "onLoad": [/* Step[] replayed on session/load */],
  "turns": [
    { "match": "^ping", "steps": [{ "text": "PONG" }, { "end": { "stopReason": "end_turn" } }] },
  ],
}
```

Steps: `update` (raw ACP `session/update`), `text` (chunked `agent_message_chunk`), `tool`
(`permission: "ask" | "none"`, `onAllow` / `onReject` sub-steps), `fsRead`, `fsWrite`, `wait`,
`end { stopReason }`, `crash { exitCode }`, `garbage`. The agent honours `session/cancel`.

Add scripts here; the hub integration tests and the demo mode reference them by file name.
