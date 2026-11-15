import type { Graphics } from 'pixi.js';

import { ink, INK, paint, shade, snowCap } from './paint.js';

/** Small props, same convention as buildings: origin = footprint top-left. */

/** Three-tier snowy pine; the drawing rises well above its small footprint. */
export const drawPine = (g: Graphics, w: number, h: number, scale = 1): void => {
  const cx = w / 2;
  const s = scale;
  g.rect(cx - 5 * s, h - 14 * s, 10 * s, 14 * s)
    .fill(INK.trunk)
    .stroke(ink(INK.trunk, 2));
  const tiers = [
    { y: h - 12 * s, half: 34 * s, tall: 40 * s },
    { y: h - 38 * s, half: 27 * s, tall: 36 * s },
    { y: h - 62 * s, half: 19 * s, tall: 32 * s },
  ];
  for (const t of tiers) {
    g.moveTo(cx - t.half, t.y)
      .quadraticCurveTo(cx, t.y + 7 * s, cx + t.half, t.y)
      .lineTo(cx, t.y - t.tall)
      .closePath()
      .fill(INK.pine)
      .stroke({ width: 2.5, color: INK.pineInk, join: 'round' });
    // Shadow side.
    g.moveTo(cx, t.y - t.tall + 3)
      .lineTo(cx + t.half - 3, t.y - 1)
      .quadraticCurveTo(cx + t.half / 2, t.y + 4 * s, cx + 3, t.y + 3 * s)
      .closePath()
      .fill(INK.pineShade);
    // Snow resting on the tier.
    const sy = t.y - t.tall * 0.55;
    const sh = t.half * 0.5;
    g.moveTo(cx - sh, sy)
      .lineTo(cx, t.y - t.tall - 1)
      .lineTo(cx + sh, sy)
      .quadraticCurveTo(cx + sh * 0.5, sy + 6 * s, cx + sh * 0.1, sy + 1)
      .quadraticCurveTo(cx - sh * 0.4, sy + 7 * s, cx - sh, sy)
      .closePath()
      .fill(INK.snow);
  }
};

export const drawRock = (g: Graphics, w: number, h: number): void => {
  g.moveTo(0, h)
    .quadraticCurveTo(-2, h * 0.2, w * 0.35, -h * 0.25)
    .quadraticCurveTo(w * 0.8, -h * 0.4, w, h * 0.4)
    .quadraticCurveTo(w + 2, h, w * 0.8, h)
    .closePath();
  paint(g, INK.rock);
  g.moveTo(w * 0.55, -h * 0.2)
    .quadraticCurveTo(w * 0.9, -h * 0.2, w, h * 0.5)
    .quadraticCurveTo(w + 1, h, w * 0.8, h)
    .lineTo(w * 0.6, h)
    .closePath()
    .fill(INK.rockShade);
  g.moveTo(w * 0.08, h * 0.25)
    .quadraticCurveTo(w * 0.3, -h * 0.35, w * 0.7, -h * 0.25)
    .quadraticCurveTo(w * 0.85, h * 0.05, w * 0.6, h * 0.12)
    .quadraticCurveTo(w * 0.35, h * 0.35, w * 0.08, h * 0.25)
    .closePath()
    .fill(INK.snow);
};

export const drawSnowman = (g: Graphics, w: number, h: number): void => {
  const cx = w / 2;
  g.circle(cx, h - 14, 18)
    .fill(INK.snow)
    .stroke(ink(INK.snowLine, 2.5));
  g.circle(cx, h - 40, 13)
    .fill(INK.snow)
    .stroke(ink(INK.snowLine, 2.5));
  // Stick arms.
  g.moveTo(cx - 12, h - 20)
    .lineTo(cx - 28, h - 32)
    .stroke({ width: 3, color: INK.trunk, cap: 'round' });
  g.moveTo(cx + 12, h - 20)
    .lineTo(cx + 28, h - 34)
    .stroke({ width: 3, color: INK.trunk, cap: 'round' });
  // Scarf.
  g.roundRect(cx - 13, h - 30, 26, 6, 3).fill(INK.red);
  g.roundRect(cx + 3, h - 28, 6, 14, 3).fill(INK.redDark);
  // Face.
  g.circle(cx - 4.5, h - 43, 2).fill(0x1b2333);
  g.circle(cx + 4.5, h - 43, 2).fill(0x1b2333);
  g.poly([cx, h - 39, cx + 12, h - 37, cx, h - 35]).fill(INK.carrot);
  // Hat.
  g.rect(cx - 9, h - 64, 18, 14).fill(0x1b2333);
  g.roundRect(cx - 14, h - 52, 28, 4, 2).fill(0x1b2333);
  g.rect(cx - 9, h - 56, 18, 3).fill(INK.red);
  g.circle(cx, h - 3, 1).fill(INK.snowLine);
};

export const drawLamp = (g: Graphics, w: number, h: number): void => {
  const cx = w / 2;
  g.circle(cx, -58, 26).fill({ color: INK.windowGlow, alpha: 0.18 });
  g.roundRect(cx - 7, h - 6, 14, 8, 3).fill(INK.lampPost);
  g.rect(cx - 2.5, -46, 5, h + 46).fill(INK.lampPost);
  g.poly([cx - 11, -46, cx + 11, -46, cx + 8, -68, cx - 8, -68])
    .fill(INK.window)
    .stroke(ink(INK.lampPost, 3));
  g.rect(cx - 9, -60, 18, 7).fill(INK.windowGlow);
  g.poly([cx - 13, -68, cx + 13, -68, cx, -80])
    .fill(INK.lampPost)
    .stroke(ink(INK.lampPost, 2));
  g.circle(cx, -80, 3).fill(INK.lampPost);
  snowCap(g, cx - 12, -70, 24, 4, 2);
};

export const drawBench = (g: Graphics, w: number, h: number): void => {
  // Back rest.
  for (const y of [-22, -14]) g.roundRect(0, y, w, 6, 2).fill(INK.wood).stroke(ink(INK.wood, 1.5));
  snowCap(g, 0, -22, w, 4, Math.round(w / 22));
  // Seat and legs.
  g.roundRect(-2, -4, w + 4, 7, 2)
    .fill(INK.woodLight)
    .stroke(ink(INK.wood, 1.5));
  for (const x of [6, w - 10]) g.rect(x, 2, 4, h + 2).fill(INK.lampPost);
  for (const x of [6, w - 10]) g.rect(x, -22, 4, 20).fill(INK.lampPost);
};

export const drawCrate = (g: Graphics, w: number, h: number): void => {
  const top = -18;
  g.rect(0, top, w, h - top);
  paint(g, INK.woodLight, 2.5);
  g.rect(3, top + 3, w - 6, h - top - 6).stroke({ width: 2, color: INK.wood });
  g.moveTo(4, top + 4)
    .lineTo(w - 4, h - 4)
    .stroke({ width: 3, color: INK.wood });
  snowCap(g, 0, top, w, 5, 2);
};

export const drawTelescope = (g: Graphics, w: number, h: number): void => {
  const cx = w / 2;
  for (const dx of [-8, 0, 8]) {
    g.moveTo(cx, -18)
      .lineTo(cx + dx, h)
      .stroke({ width: 2.5, color: INK.lampPost, cap: 'round' });
  }
  g.moveTo(cx - 16, -10)
    .lineTo(cx + 14, -32)
    .stroke({ width: 9, color: 0xd4a640, cap: 'round' });
  g.moveTo(cx - 16, -10)
    .lineTo(cx + 14, -32)
    .stroke({ width: 3, color: shade(0xd4a640, 1.3), cap: 'round' });
  g.circle(cx + 16, -33, 5).fill(0x3a4a66);
};

/** Tall wooden gate post with a snow cap; the arch beam is its own prop. */
export const drawGatePost = (g: Graphics, w: number, h: number): void => {
  g.rect(0, -70, w, h + 70);
  paint(g, INK.wood);
  g.rect(w * 0.6, -70, w * 0.4, h + 70).fill(shade(INK.wood, 0.85));
  g.circle(w / 2, -76, w / 2 + 3);
  paint(g, INK.woodLight);
  snowCap(g, -2, -82, w + 4, 6, 2);
};

/** Curved beam spanning the two gate posts (footprint = the gap + posts). */
export const drawGateArch = (g: Graphics, w: number): void => {
  g.moveTo(-2, -56)
    .quadraticCurveTo(w / 2, -96, w + 2, -56)
    .lineTo(w + 2, -44)
    .quadraticCurveTo(w / 2, -82, -2, -44)
    .closePath();
  paint(g, INK.woodLight);
  g.moveTo(4, -56)
    .quadraticCurveTo(w / 2, -96, w - 4, -56)
    .stroke({ width: 7, color: INK.snow, cap: 'round' });
  // Ropes for the hanging sign.
  for (const x of [w / 2 - 34, w / 2 + 34]) {
    g.moveTo(x, -70).lineTo(x, -10).stroke({ width: 2, color: INK.woodDark });
  }
};

/** Bare post: the zone sign board (ZoneSigns) sits on top of it. */
export const drawSignPost = (g: Graphics, w: number, h: number): void => {
  g.rect(w / 2 - 3, -30, 6, h + 30);
  paint(g, INK.woodDark, 2);
  g.ellipse(w / 2, h, 10, 4).fill(INK.snowShade);
};

/** Red-and-white rowing boat; origin = waterline centre. */
export const drawBoat = (g: Graphics): void => {
  g.ellipse(0, 12, 42, 7).fill({ color: 0xffffff, alpha: 0.35 });
  g.moveTo(-40, -8)
    .lineTo(40, -8)
    .quadraticCurveTo(36, 12, 22, 12)
    .lineTo(-22, 12)
    .quadraticCurveTo(-36, 12, -40, -8)
    .closePath();
  paint(g, INK.red);
  g.moveTo(-38, -2).lineTo(38, -2).stroke({ width: 4, color: INK.frame });
  g.roundRect(-42, -12, 84, 6, 3).fill(INK.woodLight).stroke(ink(INK.wood, 2));
  // Mast and sail.
  g.rect(-2, -54, 4, 44).fill(INK.woodDark);
  g.moveTo(3, -52).quadraticCurveTo(28, -34, 26, -16).lineTo(3, -16).closePath();
  paint(g, INK.frame, 2);
  g.poly([-2, -54, -16, -50, -2, -46]).fill(0xf2b53d);
};
