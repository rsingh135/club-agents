# Development

Everything here was run against this tree; if a command stops working, fix the command or the docs.

## Prerequisites

- Node >= 22.16 (`node:sqlite` is built in; no native modules), pnpm >= 12 (`corepack enable` picks the
  version from `package.json#packageManager`).
- `pnpm exec playwright install chromium` once for e2e.
- For real agents: the agent's own login (`claude login`, `codex login`, ...). `club-agents doctor`
  lists what is on your PATH.

## Dev loop

```sh
pnpm install
pnpm build                                   # all packages, topological order (web before cli)
pnpm dev                                     # hub: tsx watch src/main.ts on :4400; web: vite on :5173
```

`pnpm dev` prints `club-agents hub ready → http://127.0.0.1:4400/#t=<token>`. Open
`http://127.0.0.1:5173/#t=<token>` (same token) for hot reload: Vite proxies `/ws` and `/api` to
the hub, and the web app stores the token in `sessionStorage`, so a plain reload keeps working.
Opening the hub URL on `:4400` directly serves the last `pnpm --filter @club-agents/web build`.

Everything the CLI does is also available per package:

```sh
pnpm --filter @club-agents/hub dev                       # hub only
pnpm --filter @club-agents/web dev                       # Vite only
pnpm --filter @club-agents/cli start --no-open           # built CLI (run `pnpm build` first)
node packages/cli/dist/main.js doctor                    # environment check
CLUB_AGENTS_DATA_DIR=/tmp/ca node packages/cli/dist/main.js start --port 0 --no-open
```

Use `--data-dir` / `CLUB_AGENTS_DATA_DIR` to keep experiments out of `~/.club-agents`. The data dir
holds `hub.db` (+ `-wal`/`-shm`), `logs/`, `run/<port>.token` (removed on clean shutdown),
`registry.json` (cached ACP registry), `confirmed-kinds.json` and `bin/` (installed registry
binaries). `club-agents db compact` reclaims space after retention or `agent.remove`.

Run the scripted agent by hand to see raw ACP on stdio:

```sh
node packages/test-agent/dist/bin.js --script packages/test-agent/scripts/demo.json
```

It waits for `initialize` on stdin; `packages/test-agent/scripts/README.md` documents the script
format and bundled scripts (`demo`, `cancel`, `crash`, `load`, `garbage`).

## Checks

Per package (`pnpm --filter @club-agents/<name> <script>`) or for the whole workspace:

```sh
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm e2e
pnpm depcruise
```

```sh
pnpm smoke             # boot the built CLI, check /healthz and the web app, clean Ctrl-C exit
pnpm smoke:package     # pack the npm package, npm-install it in a temp dir, smoke the installed bin
```

CI (`.github/workflows/ci.yml`) runs build, typecheck, lint, format:check, depcruise, test, both
smokes and e2e on every PR, plus test and both smokes on every supported Node (22.16.0, 22, 24 on
macOS, 26).

Conventions: TypeScript strict ESM, named exports, zod at every boundary (config, scripts,
registry, frames), no `any`, no non-null assertions without a comment, tests colocated as
`*.test.ts(x)`, Prettier via `pnpm format`.

## End-to-end tests

```sh
pnpm exec playwright install chromium        # once
pnpm e2e                                     # = pnpm --filter @club-agents/web e2e
```

`packages/web/playwright.config.ts` boots the real hub itself: its `webServer` runs
`e2e/hub-server.ts`, which builds the SPA (`vite build --mode e2e`; set
`CLUB_AGENTS_E2E_SKIP_BUILD=1` to reuse the last build), starts the hub in-process on
`127.0.0.1:4499` with a throw-away data dir, a catalog that only offers `test-agent` and a scripted
adapter, and exposes a control endpoint on `:4498` (`/ready`, `/token`, `/stop`, `/start`) so specs
can read the launch token and restart the hub for reconnect tests. Specs are serial (they share
one hub) and live in `packages/web/e2e/*.spec.ts`; `world.spec.ts` covers spawn, prompt with tool
zones and a permission round-trip, cancel, stop (boat), reload mid-stream and hub restart.

Specs and the browser console reach the app through `window.__clubAgents` (`{ store, game }`,
`packages/web/src/state/devHooks.ts`), installed in dev builds, `--mode e2e` builds and whenever
`?debug=1` is in the URL; `game.debug.entities()` lists penguin positions, zones and animations.

Specs open the app with `?fast=1`, which runs the world at 10x real time so penguins reach zones
quickly; the sim clock follows real elapsed time, so a slow CI runner does not slow the world down.
Headless Chromium has no GPU and rasterises WebGL on the CPU (SwiftShader). On such renderers the
world turns MSAA off and bakes the island background into one texture
(`game/softwareRenderer.ts`), which is what keeps the frame rate, and so every Playwright action,
fast enough on CI.
Specs share one hub and Playwright retries re-run them against it, so earlier agents are still
there: find things by agent id (`rosterRow`, `permissionCard`, `entityOf`), never by display name
or a page-wide selector.

## Contract tests (real agents)

Contract tests pin down how a real ACP agent behaves (capabilities, `session/new`, a text reply, a
file-edit tool call with a permission prompt we reject). They need the agent installed and logged
in, so they are opt-in:

```sh
CLUB_AGENTS_CONTRACT=claude-code pnpm test:contract
```

This runs `vitest run --dir src/agents/acp --testNamePattern contract` in `packages/hub`; without
the environment variable the suites skip. The ACP adapter is still being completed, so this
command passes trivially until its contract specs exist. Advertised capabilities per kind are
snapshotted so drift shows up in PRs.

## Adding an ACP agent kind

Kinds (`AgentKind` in `packages/protocol/src/schemas/world.ts`) come from three places, in
`packages/hub/src/agents/catalog/`:

1. **The ACP registry** (default). Any agent in
   `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` with an `npx`
   distribution, or a `binary` distribution for the current platform
   (`darwin-aarch64`, `linux-x86_64`, ...), appears automatically after `kinds.refresh` /
   hub start. Nothing to code; to test a registry change locally point `--registry-url` at a file
   served over HTTP, or edit the cached `<dataDir>/registry.json`.
2. **Builtin fallbacks** (`builtin.ts` → `fallbackBuiltinKinds`). Shown only when the registry is
   unreachable and nothing is cached. Add an entry with `launch: { type: 'npx' | 'binary' |
'command', ... }` if an agent must work offline. `test-agent` is always present and resolves its
   bin through `@club-agents/test-agent/bin`.
3. **Install gate.** The first launch of a kind needs `confirmInstall: true` on `agent.spawn`
   (`npx` runs third-party code); the decision is remembered in `confirmed-kinds.json`.
   `installedProbe` decides the `installed` badge: command on PATH for `binary`/`command`, a
   confirmed id for `npx`.

Then add a contract spec under `packages/hub/src/agents/acp/` named `... contract ...` that spawns
the kind through the adapter and asserts the capability snapshot, so `pnpm test:contract` covers
it. Catalog behaviour itself is tested in `catalog.test.ts` against
`__fixtures__/registry.json`.

## Adding a zone

Zones are data plus one pure mapping; the renderer and nav grid pick them up automatically.

1. **Id.** Add it to `ZONE_IDS` in `packages/web/src/game/maps/types.ts`. TypeScript then forces
   the next step.
2. **Map.** Define it in `ISLAND_ZONES` (`packages/web/src/game/maps/island.ts`) with a centroid,
   standing `slots` (the `grid(...)` / `ring(...)` helpers) and a label position. Centroid and
   slots must lie on walkable land and be reachable from the spawn and the dock;
   `island.test.ts` enforces that, so run `pnpm --filter @club-agents/web test` early. Add props
   to `ISLAND_PROPS` (a blocking prop becomes a hole in the nav grid; add a `PropKind` and its
   drawing in `game/scene/PropView.ts` if it is a new kind). `game/scene/Background.ts` paints the
   zone marker, the path to the plaza and the label from `map.zones`.
3. **Semantics.** Route penguins there in `deriveIntent` (`packages/web/src/game/sim/semantics.ts`)
   with `workIntent(zoneId, anim, emote)` keyed on the dominant `ToolKind` or agent status. A new
   cue needs an `EmoteKind` plus a glyph in `EMOTE_GLYPH` (`game/overlay/BubbleOverlay.ts`); a new
   animation needs a name in `game/sim/anims.ts` and a pose in `PenguinView.pose`
   (`game/scene/PenguinView.ts`).
4. **Tests.** Extend `semantics.test.ts` (facts → intent) and, if the hysteresis matters,
   `Scheduler.test.ts` (fake clock). Update the zone table in `docs/DESIGN.md` only if the product
   behaviour changed.

## The npm package

`npx club-agents` installs `packages/club-agents`, the only published package; the workspace
packages stay private. Its `build.mjs` (run by `prepack`, or `pnpm --filter club-agents bundle`)
bundles the CLI, hub and protocol into `dist/main.js` and the scripted agent into
`dist/test-agent.js` with esbuild, builds the web app in production mode into `dist/web/`, and
copies the test agent's scripts, `README.md` and `LICENSE`. Third-party packages are not bundled:
they are `dependencies` of `club-agents`, and the build fails if a new import would be bundled
instead, so add it there. Code that finds files beside itself (`packages/cli/src/packaged.ts`,
`cliVersion`, the test agent's scripts) relies on every chunk sitting directly in `dist/`.

`pnpm smoke:package` is the check that matters for a release: it is what a user installs.

## Releasing

1. Bump `version` in `packages/club-agents/package.json` and merge to `main`.
2. Tag that commit `v<version>` and push the tag. `.github/workflows/release.yml` checks the tag
   matches the version, runs the checks and the package smoke, publishes to npm with provenance
   and creates the GitHub release with generated notes.

Publishing authenticates with npm trusted publishing (configure this repository and `release.yml`
as a trusted publisher of `club-agents` on npmjs.com) or, until that exists, an `NPM_TOKEN`
repository secret. The job runs in the `npm` environment; add required reviewers there to gate
publishing. npm only lets you configure a trusted publisher for a package that exists, so the very
first version can be published by hand: `npm publish --access public` from `packages/club-agents`
(provenance needs CI, so that one version has none).
