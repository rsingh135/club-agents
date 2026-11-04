/**
 * Packs composed frames into a Pixi spritesheet (TexturePacker "JSON hash" v1).
 * Layout: one row per animation, one column per frame, so the PNG is readable.
 */
import {
  ANIMS,
  ANIM_FRAME_COUNTS,
  FRAME_SIZE,
  type AnimName,
} from '../../src/assets/skins/contract.js';
import { Canvas } from './canvas.js';
import type { Frame, FrameSet } from './frames.js';

export interface SheetSize {
  readonly w: number;
  readonly h: number;
}

export interface SheetFrameJson {
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  readonly rotated: false;
  readonly trimmed: false;
  readonly spriteSourceSize: {
    readonly x: 0;
    readonly y: 0;
    readonly w: number;
    readonly h: number;
  };
  readonly sourceSize: SheetSize;
}

export interface SpritesheetJson {
  readonly frames: Readonly<Record<string, SheetFrameJson>>;
  readonly animations: Readonly<Record<AnimName, readonly string[]>>;
  readonly meta: {
    readonly image: string;
    readonly size: SheetSize;
    readonly scale: '1';
    readonly format: 'RGBA8888';
  };
}

export const SHEET_COLUMNS = Math.max(...ANIMS.map((anim) => ANIM_FRAME_COUNTS[anim]));
export const SHEET_SIZE: SheetSize = {
  w: SHEET_COLUMNS * FRAME_SIZE.w,
  h: ANIMS.length * FRAME_SIZE.h,
};

/** Top-left pixel of a frame on the sheet. */
export const framePosition = (frame: Frame): { x: number; y: number } => ({
  x: frame.index * FRAME_SIZE.w,
  y: ANIMS.indexOf(frame.anim) * FRAME_SIZE.h,
});

export type SheetKind = 'base' | 'accent';

export interface BuiltSheet {
  readonly json: SpritesheetJson;
  readonly png: Buffer;
}

export const buildSheet = (set: FrameSet, kind: SheetKind, imageName: string): BuiltSheet => {
  const canvas = new Canvas(SHEET_SIZE.w, SHEET_SIZE.h);
  const frames: Record<string, SheetFrameJson> = {};
  for (const frame of set.frames) {
    const { x, y } = framePosition(frame);
    canvas.drawGrid(kind === 'base' ? frame.base : frame.accent, x, y);
    frames[frame.name] = {
      frame: { x, y, w: FRAME_SIZE.w, h: FRAME_SIZE.h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: FRAME_SIZE.w, h: FRAME_SIZE.h },
      sourceSize: { w: FRAME_SIZE.w, h: FRAME_SIZE.h },
    };
  }
  return {
    json: {
      frames,
      animations: set.animations,
      meta: { image: imageName, size: SHEET_SIZE, scale: '1', format: 'RGBA8888' },
    },
    png: canvas.toPng(),
  };
};
