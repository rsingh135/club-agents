import { Texture } from 'pixi.js';

import { ANIM_FRAME_COUNTS, type AnimName, ANIMS, FRAME_SIZE } from './contract.js';
import type { AnimFrames, Skin, SkinProvider } from './SkinProvider.js';

export const PROCEDURAL_FPS = 6;

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
type Canvas = OffscreenCanvas | HTMLCanvasElement;

const makeCanvas = (): { canvas: Canvas; ctx: Ctx } => {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(FRAME_SIZE.w, FRAME_SIZE.h);
    const ctx = canvas.getContext('2d');
    if (ctx) return { canvas, ctx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_SIZE.w;
  canvas.height = FRAME_SIZE.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('ProceduralSkinProvider: 2D canvas unavailable');
  return { canvas, ctx };
};

type View = 'down' | 'up' | 'side';

interface Pose {
  view: View;
  /** Vertical bob applied to the body (px, negative = up). */
  bob: number;
  /** Foot x offsets (left, right) for walk cycles. */
  feet: readonly [number, number];
  /** Flipper tips relative to shoulders (dx, dy); null = tucked. */
  leftFlipper: readonly [number, number] | null;
  rightFlipper: readonly [number, number] | null;
  sitting: boolean;
  blink: boolean;
  lookUp: boolean;
  prop: 'book' | 'hammer' | 'thought' | null;
  propPhase: number;
}

const basePose = (view: View): Pose => ({
  view,
  bob: 0,
  feet: [0, 0],
  leftFlipper: null,
  rightFlipper: null,
  sitting: false,
  blink: false,
  lookUp: false,
  prop: null,
  propPhase: 0,
});

/** Frame-by-frame choreography for every animation in the contract. */
export const poseFor = (anim: AnimName, frame: number): Pose => {
  switch (anim) {
    case 'idle_down':
      return { ...basePose('down'), blink: frame === 1 };
    case 'idle_up':
      return { ...basePose('up'), bob: frame === 1 ? -1 : 0 };
    case 'idle_side':
      return { ...basePose('side'), blink: frame === 1 };
    case 'walk_down':
    case 'walk_up':
    case 'walk_side': {
      const view: View = anim === 'walk_down' ? 'down' : anim === 'walk_up' ? 'up' : 'side';
      const swing = [2, 0, -2, 0][frame] ?? 0;
      return { ...basePose(view), bob: frame % 2 === 1 ? -1 : 0, feet: [swing, -swing] };
    }
    case 'sit':
      return { ...basePose('down'), sitting: true };
    case 'wave': {
      const up = frame % 2 === 0;
      return { ...basePose('down'), rightFlipper: up ? [4, -12] : [6, -6] };
    }
    case 'typing': {
      const a = frame % 2 === 0 ? -2 : 1;
      return { ...basePose('down'), leftFlipper: [-2, 4 + a], rightFlipper: [2, 4 - a] };
    }
    case 'reading':
      return {
        ...basePose('down'),
        prop: 'book',
        propPhase: frame,
        leftFlipper: [0, 4],
        rightFlipper: [0, 4],
      };
    case 'hammer':
      return { ...basePose('side'), prop: 'hammer', propPhase: frame, bob: frame === 2 ? 1 : 0 };
    case 'think':
      return {
        ...basePose('down'),
        lookUp: true,
        prop: 'thought',
        propPhase: frame,
        rightFlipper: [-4, -4],
      };
  }
};

const BLACK = '#1b1b24';
const WHITE = '#f7f7fb';
const ORANGE = '#f2a33a';
const EYE = '#101018';

const ellipse = (ctx: Ctx, x: number, y: number, rx: number, ry: number, fill: string): void => {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
};

const rect = (ctx: Ctx, x: number, y: number, w: number, h: number, fill: string): void => {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
};

/** Draws the base penguin (no accent) for one pose into a 32x40 context. */
export const drawPenguin = (ctx: Ctx, pose: Pose): void => {
  const cx = 16;
  const bodyY = (pose.sitting ? 27 : 24) + pose.bob;
  const ry = pose.sitting ? 10 : 13;
  const rx = pose.sitting ? 11 : 10;
  const feetY = 38;

  // Feet (behind body when facing up).
  const drawFeet = (): void => {
    if (pose.sitting) {
      rect(ctx, 8, feetY - 2, 7, 3, ORANGE);
      rect(ctx, 17, feetY - 2, 7, 3, ORANGE);
      return;
    }
    const [l, r] = pose.feet;
    rect(ctx, 9 + l, feetY - 1, 6, 3, ORANGE);
    rect(ctx, 17 + r, feetY - 1, 6, 3, ORANGE);
  };
  if (pose.view === 'up') drawFeet();

  // Body.
  ellipse(ctx, cx, bodyY, rx, ry, BLACK);
  if (pose.view !== 'up') {
    const bellyX = pose.view === 'side' ? cx + 2 : cx;
    ellipse(ctx, bellyX, bodyY + 2, pose.view === 'side' ? 5 : 6, ry - 4, WHITE);
  }

  // Flippers.
  const shoulderY = bodyY - 2;
  const flipper = (sx: number, tip: readonly [number, number] | null, side: -1 | 1): void => {
    if (!tip) {
      ellipse(ctx, sx + side * 1, shoulderY + 3, 2, 6, BLACK);
      return;
    }
    ctx.strokeStyle = BLACK;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sx, shoulderY);
    ctx.lineTo(sx + side * tip[0], shoulderY + tip[1]);
    ctx.stroke();
  };
  if (pose.view === 'side') {
    flipper(cx + 2, pose.rightFlipper ?? [3, 6], 1);
  } else {
    flipper(cx - rx + 1, pose.leftFlipper, -1);
    flipper(cx + rx - 1, pose.rightFlipper, 1);
  }

  // Face.
  const eyeY = (pose.lookUp ? 14 : 16) + pose.bob;
  if (pose.view === 'down') {
    if (pose.blink) {
      rect(ctx, 11, eyeY, 3, 1, WHITE);
      rect(ctx, 18, eyeY, 3, 1, WHITE);
    } else {
      rect(ctx, 11, eyeY - 1, 3, 3, WHITE);
      rect(ctx, 18, eyeY - 1, 3, 3, WHITE);
      rect(ctx, 12, eyeY, 1, 1, EYE);
      rect(ctx, 19, eyeY, 1, 1, EYE);
    }
    ctx.fillStyle = ORANGE;
    ctx.beginPath();
    ctx.moveTo(cx - 3, eyeY + 3);
    ctx.lineTo(cx + 3, eyeY + 3);
    ctx.lineTo(cx, eyeY + 6);
    ctx.closePath();
    ctx.fill();
  } else if (pose.view === 'side') {
    if (pose.blink) rect(ctx, 20, eyeY, 3, 1, WHITE);
    else {
      rect(ctx, 20, eyeY - 1, 3, 3, WHITE);
      rect(ctx, 22, eyeY, 1, 1, EYE);
    }
    ctx.fillStyle = ORANGE;
    ctx.beginPath();
    ctx.moveTo(cx + 8, eyeY + 2);
    ctx.lineTo(cx + 14, eyeY + 4);
    ctx.lineTo(cx + 8, eyeY + 6);
    ctx.closePath();
    ctx.fill();
  }

  if (pose.view !== 'up') drawFeet();

  // Props.
  if (pose.prop === 'book') {
    const open = pose.propPhase === 1 ? 1 : 0;
    rect(ctx, 9, bodyY + 1, 14, 9, '#8b5a2b');
    rect(ctx, 10, bodyY + 2, 6, 7, WHITE);
    rect(ctx, 16 + open, bodyY + 2, 6 - open, 7, WHITE);
  } else if (pose.prop === 'hammer') {
    const angle = [-0.9, -0.3, 0.5, -0.3][pose.propPhase] ?? 0;
    const hx = cx + 6;
    const hy = shoulderY;
    const len = 12;
    const ex = hx + Math.cos(angle) * len;
    const ey = hy + Math.sin(angle) * len;
    ctx.strokeStyle = '#8b5a2b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    rect(ctx, ex - 3, ey - 3, 6, 5, '#9aa3ad');
  }
};

/** Draws only the tintable scarf, pure white, for the accent layer. */
export const drawAccent = (ctx: Ctx, pose: Pose): void => {
  const neckY = (pose.sitting ? 20 : 17) + pose.bob;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(16, neckY, pose.view === 'side' ? 7 : 9, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  const tailX = pose.view === 'side' ? 7 : 21;
  ctx.fillRect(tailX, neckY, 4, 8);
};

const textureFromCanvas = (canvas: Canvas): Texture => {
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  return tex;
};

/**
 * Canvas-drawn penguin used when no sheet is available for a kind, so an
 * unknown agent kind (or a missing sprite file) never breaks rendering.
 */
export class ProceduralSkinProvider implements SkinProvider {
  private cached: Skin | null = null;

  has(): boolean {
    return true;
  }

  getSkin(): Skin {
    this.cached ??= buildProceduralSkin();
    return this.cached;
  }
}

export const buildProceduralSkin = (): Skin => {
  const base: Partial<AnimFrames> = {};
  const accent: Partial<AnimFrames> = {};
  for (const anim of ANIMS) {
    const count = ANIM_FRAME_COUNTS[anim];
    const baseFrames: Texture[] = [];
    const accentFrames: Texture[] = [];
    for (let i = 0; i < count; i++) {
      const pose = poseFor(anim, i);
      const b = makeCanvas();
      drawPenguin(b.ctx, pose);
      baseFrames.push(textureFromCanvas(b.canvas));
      const a = makeCanvas();
      drawAccent(a.ctx, pose);
      accentFrames.push(textureFromCanvas(a.canvas));
    }
    base[anim] = baseFrames;
    accent[anim] = accentFrames;
  }
  return { base: base as AnimFrames, accent: accent as AnimFrames, fps: PROCEDURAL_FPS };
};
