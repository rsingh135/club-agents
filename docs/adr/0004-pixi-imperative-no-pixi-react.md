# ADR 0004: PixiJS 8 driven imperatively from one React component

- Status: Accepted
- Date: 2026-11-03

## Context

The HUD (chat, permission cards, roster, dialogs) is classic UI and belongs in React 19. The world is
a per-frame simulation: positions, paths, animations, camera, y-sorting, emotes. Candidates for the
world: `@pixi/react` (declarative Pixi tree), Phaser 4, plain DOM sprites, or an imperative PixiJS 8
`Game` class.

## Decision

Render the world with PixiJS 8 through a single ~200-line `Game` class that owns `Application`,
mounted from exactly one React component (`ui/WorldCanvas.tsx`). The store→game interface is the
narrow `GameBridge` (`src/game/bridge.ts`): coarse `AgentFacts` with shallow equality, selection,
settings, a throttled bubble selector; game→store only `select`, `openChat`, `setPlayerPos`.
Speech bubbles and nameplates are an HTML overlay positioned by a shared `worldToScreen`.

Rejected: `@pixi/react` (a declarative tree buys nothing for a sim whose every node mutates every
frame and fights StrictMode double-mount), Phaser 4 (owns its own loop/input/DOM and would need an
event bus to the store), DOM sprites (fall over past ~15 penguins with zoom and y-sort).

## Consequences

- `Game` is testable without React and immune to StrictMode; `destroy()` is idempotent.
- Zero React commits per frame while streaming with chat closed; message text never enters the game.
- Bubbles get wrapping, emoji, a11y and streaming for free from the DOM.
- Pixi is a direct dependency; upgrades are our responsibility, with no wrapper lagging behind.
