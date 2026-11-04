/**
 * Sprite-sheet contract shared by the art pipeline (`assets/sprites/*`), the
 * `SkinProvider`s and the game's `PenguinView`.
 *
 * Sheets are Pixi spritesheet JSON (TexturePacker/Aseprite "JSON hash" v1):
 *   { frames: { "<name>": { frame, sourceSize, ... } }, animations: { "<anim>": ["<name>", ...] }, meta }
 *
 * Requirements:
 *  - `animations` MUST contain every key in `ANIMS` (providers validate and
 *    fall back to the procedural skin otherwise).
 *  - Frame naming: `<anim>_<index>` with a zero-based index, e.g. `walk_side_0`.
 *  - Frame counts: walk_* 4 frames; idle_* 2 frames; sit 1; wave 4; typing 4;
 *    reading 2; hammer 4; think 2. Looping anims loop, `sit` holds its last frame.
 *  - Every frame is exactly FRAME_SIZE (32x40), feet at the bottom-centre
 *    (anchor 0.5 / 1). "side" anims face RIGHT; the view flips scale.x for left.
 *  - The accent sheet has the SAME frame names and layout as the base sheet and
 *    contains only the tintable parts (scarf/hat) drawn in pure white, so the
 *    view can tint it per agent. Everything else is transparent.
 *  - Author at 1x; the renderer uses nearest-neighbour scaling (no mipmaps).
 */

export const ANIMS = [
  'idle_down',
  'idle_up',
  'idle_side',
  'walk_down',
  'walk_up',
  'walk_side',
  'sit',
  'wave',
  'typing',
  'reading',
  'hammer',
  'think',
] as const;

export type AnimName = (typeof ANIMS)[number];

export const FRAME_SIZE = { w: 32, h: 40 } as const;

/** Served from `packages/web/public/sprites/` by Vite and by the hub's static handler. */
export const SPRITE_PATHS = {
  base: '/sprites/penguin.json',
  accent: '/sprites/penguin-accent.json',
} as const;

/** Frames per animation, kept next to ANIMS so validators and artists agree. */
export const ANIM_FRAME_COUNTS: Readonly<Record<AnimName, number>> = {
  idle_down: 2,
  idle_up: 2,
  idle_side: 2,
  walk_down: 4,
  walk_up: 4,
  walk_side: 4,
  sit: 1,
  wave: 4,
  typing: 4,
  reading: 2,
  hammer: 4,
  think: 2,
};

export const isAnimName = (value: string): value is AnimName =>
  (ANIMS as readonly string[]).includes(value);
