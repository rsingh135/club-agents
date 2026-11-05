/**
 * Every pose a penguin can be in. The sim picks one per entity per frame; the
 * scene's PenguinView knows how to pose the vector rig for each.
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

export const isAnimName = (value: string): value is AnimName =>
  (ANIMS as readonly string[]).includes(value);
