import type { Texture } from 'pixi.js';

import { ANIM_FRAME_COUNTS, type AnimName, ANIMS, FRAME_SIZE } from './contract.js';

export type AnimFrames = Record<AnimName, Texture[]>;

export interface Skin {
  /** Base penguin frames per animation. */
  base: AnimFrames;
  /** White tintable layer (scarf), same layout as `base`; null when none. */
  accent: AnimFrames | null;
  /** Playback rate for looping animations. */
  fps: number;
}

export interface SkinProvider {
  /** Whether this provider can skin agents of `kindId`. */
  has(kindId: string): boolean;
  /** Must only be called when `has(kindId)` is true. */
  getSkin(kindId: string, seed: number): Skin;
}

/** Minimal structural view of Pixi spritesheet JSON, enough to validate the contract. */
export interface SheetDataLike {
  frames: Record<string, { frame?: { w?: unknown; h?: unknown } } | undefined>;
  animations?: Record<string, readonly string[] | undefined>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Boundary check for untrusted sheet JSON (hand-written: zod is not a web dependency). */
export const asSheetData = (v: unknown): SheetDataLike | null => {
  if (!isRecord(v) || !isRecord(v['frames'])) return null;
  const animations = v['animations'];
  if (animations !== undefined && !isRecord(animations)) return null;
  const frames: SheetDataLike['frames'] = {};
  for (const [name, frame] of Object.entries(v['frames'])) {
    if (!isRecord(frame)) return null;
    const rect = frame['frame'];
    frames[name] = isRecord(rect) ? { frame: { w: rect['w'], h: rect['h'] } } : {};
  }
  const anims: NonNullable<SheetDataLike['animations']> = {};
  if (animations) {
    for (const [name, list] of Object.entries(animations)) {
      if (!Array.isArray(list) || !list.every((s) => typeof s === 'string')) return null;
      anims[name] = list;
    }
  }
  return { frames, animations: anims };
};

/**
 * Validates sheet JSON against `ANIMS` / `ANIM_FRAME_COUNTS` / `FRAME_SIZE`.
 * Returns human-readable problems; empty = valid.
 */
export const validateSheetData = (data: SheetDataLike): string[] => {
  const problems: string[] = [];
  const animations = data.animations ?? {};
  for (const anim of ANIMS) {
    const frames = animations[anim];
    if (!frames) {
      problems.push(`missing animation "${anim}"`);
      continue;
    }
    const expected = ANIM_FRAME_COUNTS[anim];
    if (frames.length !== expected) {
      problems.push(`"${anim}" has ${frames.length} frames, expected ${expected}`);
    }
    for (const name of frames) {
      const f = data.frames[name];
      if (!f) {
        problems.push(`"${anim}" references unknown frame "${name}"`);
        continue;
      }
      const w = f.frame?.w;
      const h = f.frame?.h;
      if (w !== FRAME_SIZE.w || h !== FRAME_SIZE.h) {
        problems.push(
          `frame "${name}" is ${String(w)}x${String(h)}, expected ${FRAME_SIZE.w}x${FRAME_SIZE.h}`,
        );
      }
    }
  }
  return problems;
};

/**
 * Picks the first provider that has a skin for the kind. Keeps the fallback
 * last so unknown kinds always render.
 */
export const composeSkinProviders = (providers: readonly SkinProvider[]): SkinProvider => ({
  has: (kindId) => providers.some((p) => p.has(kindId)),
  getSkin: (kindId, seed) => {
    const p = providers.find((x) => x.has(kindId)) ?? providers[providers.length - 1];
    if (!p) throw new Error('composeSkinProviders: no providers');
    return p.getSkin(kindId, seed);
  },
});
