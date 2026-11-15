# test-agent scripts

JSON scripts replayed by `club-agents-test-agent --script <file.json>` (default: `demo.json`).
Validated with the zod `ScriptSchema` exported from `@club-agents/test-agent`; `script.test.ts`
checks every file in this folder.

```jsonc
{
  "capabilities": { "loadSession": false }, // advertised in `initialize`
  "onLoad": [/* Step[] replayed as session/update on session/load */],
  "turns": [
    // First turn whose `match` regex accepts the prompt text wins; a turn without
    // `match` accepts anything; the last turn is the fallback.
    {
      "match": "^ping",
      "steps": [
        { "type": "text", "text": "PONG" },
        { "type": "end", "stopReason": "end_turn" },
      ],
    },
  ],
}
```

Steps (`type` discriminated; relative paths resolve against the session `cwd`):

| type      | fields                                                                                                                                                                                         | effect                                                                                                                                                                                               |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update`  | `update` (raw `SessionUpdate` object)                                                                                                                                                          | sends it verbatim as `session/update` with `sessionId` injected                                                                                                                                      |
| `text`    | `text`, `chunkSize=12`, `delayMs=0`, `messageId?`                                                                                                                                              | streams `agent_message_chunk`s                                                                                                                                                                       |
| `thought` | same as `text`                                                                                                                                                                                 | streams `agent_thought_chunk`s                                                                                                                                                                       |
| `tool`    | `title`, `id?`, `kind=other`, `name?`, `rawInput?`, `rawOutput?`, `locations[]`, `content[]` (`text` or `diff`), `permission=none`, `onAllow[]`, `onReject[]`, `status=completed`, `delayMs=0` | `tool_call pending` → (`permission:"ask"`: `session/request_permission` with the 4 standard options → `onAllow` / `onReject`) → `in_progress` → `delayMs` → `status` with content; reject ⇒ `failed` |
| `plan`    | `entries[{content, priority=medium, status=pending}]`                                                                                                                                          | `plan` update                                                                                                                                                                                        |
| `usage`   | `used`, `size`                                                                                                                                                                                 | `usage_update`                                                                                                                                                                                       |
| `fsRead`  | `path`, `line?`, `limit?`, `echo=false`                                                                                                                                                        | `fs/read_text_file` if the client advertised it; `echo` streams the result as agent text                                                                                                             |
| `fsWrite` | `path`, `content`, `echo=false`                                                                                                                                                                | `fs/write_text_file` if advertised                                                                                                                                                                   |
| `wait`    | `ms`                                                                                                                                                                                           | sleeps (cancellable)                                                                                                                                                                                 |
| `end`     | `stopReason`                                                                                                                                                                                   | ends the turn; the prompt response carries `stopReason` (a turn that runs out of steps ends with `end_turn`)                                                                                         |
| `crash`   | `exitCode`                                                                                                                                                                                     | the process exits mid-turn without answering the prompt                                                                                                                                              |
| `garbage` | `line?`                                                                                                                                                                                        | writes a non-JSON line to stdout                                                                                                                                                                     |

`session/cancel` aborts the running step loop: a pending permission request is abandoned
(the client answers it `cancelled`), nothing further is sent and the prompt responds with
`stopReason: "cancelled"`.

Bundled: `demo.json` (full happy path incl. permission ask; `ping` → `PONG`), `cancel.json`
(long wait; `permission` prompt blocks on a permission request), `crash.json` (exit code 3
mid-turn), `load.json` (`loadSession: true` with an `onLoad` replay), `garbage.json`.
