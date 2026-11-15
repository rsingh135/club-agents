import type { Graphics } from 'pixi.js';

/**
 * Cartoon-vector palette for the world: saturated flat fills, each with a
 * darker shade used for outlines and the shadow side of shapes.
 */
export const INK = {
  ocean: 0x2a86d0,
  oceanDeep: 0x1b6bb3,
  oceanLight: 0x63b6ea,
  foam: 0xffffff,
  shallows: 0x7fd0f2,
  iceCliff: 0x9fd5f2,
  iceCliffDark: 0x6aa8d8,
  snow: 0xf7fbff,
  snowShade: 0xe1edf8,
  snowLine: 0xc3dbef,
  path: 0xdde9f4,
  pathEdge: 0xcadcec,
  stone: 0xc4d0dc,
  stoneDark: 0xa4b4c4,
  stoneLight: 0xd8e1ea,
  pond: 0xbfe8fb,
  pondEdge: 0x86c6ea,
  wood: 0xb0763f,
  woodLight: 0xc98d52,
  woodDark: 0x7a4b22,
  window: 0xffd968,
  windowGlow: 0xfff3b0,
  frame: 0xffffff,
  pine: 0x2f8a4c,
  pineShade: 0x22703c,
  pineInk: 0x165230,
  trunk: 0x6e4422,
  rock: 0x8d9bb0,
  rockShade: 0x6f7d93,
  navy: 0x14325c,
  lampPost: 0x24395e,
  red: 0xd8413a,
  redDark: 0xa82e2a,
  carrot: 0xf28a1e,
  label: 0x0e3b70,
} as const;

/** Multiplies an RGB colour towards black (`f` < 1) or white (`f` > 1). */
export const shade = (color: number, f: number): number => {
  const ch = (shift: number): number => {
    const v = (color >> shift) & 0xff;
    const out = f <= 1 ? v * f : v + (255 - v) * (f - 1);
    return Math.max(0, Math.min(255, Math.round(out)));
  };
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

/** Outline stroke in a darker shade of the fill, the signature cartoon edge. */
export const ink = (fill: number, width = 3): { width: number; color: number; join: 'round' } => ({
  width,
  color: shade(fill, 0.62),
  join: 'round',
});

/** Fills and outlines the current path in one go. */
export const paint = (g: Graphics, fill: number, width = 3): Graphics =>
  g.fill(fill).stroke(ink(fill, width));

/**
 * Snow lying on a horizontal edge: flat top from (x, y) across `w`, with a
 * scalloped lower edge hanging down by `depth` (bumps alternate deep/shallow).
 */
export const snowCap = (
  g: Graphics,
  x: number,
  y: number,
  w: number,
  depth: number,
  bumps = Math.max(2, Math.round(w / 26)),
): void => {
  const top = y - depth * 0.45;
  g.moveTo(x - 4, y);
  g.quadraticCurveTo(x - 2, top, x + depth * 0.6, top);
  g.lineTo(x + w - depth * 0.6, top);
  g.quadraticCurveTo(x + w + 2, top, x + w + 4, y);
  const step = (w + 8) / bumps;
  for (let i = 0; i < bumps; i++) {
    const x1 = x + w + 4 - step * (i + 1);
    const d = i % 2 === 0 ? depth : depth * 0.55;
    g.quadraticCurveTo(x1 + step / 2, y + d, x1, y);
  }
  g.closePath();
  g.fill(INK.snow).stroke({ width: 2, color: INK.snowLine, join: 'round' });
};

/** Soft drift of snow banked against the foot of a wall. */
export const drift = (g: Graphics, x: number, y: number, w: number, h = 10): void => {
  const n = Math.max(2, Math.round(w / 34));
  const step = w / n;
  for (let i = 0; i < n; i++) {
    g.ellipse(x + step * (i + 0.5), y, step * 0.7, h * (i % 2 === 0 ? 1 : 0.75)).fill(INK.snow);
  }
};

/** Lit window with white frame, cross mullion and a highlight glint. */
export const litWindow = (g: Graphics, x: number, y: number, w: number, h: number): void => {
  g.roundRect(x - 4, y - 4, w + 8, h + 8, 4)
    .fill(INK.frame)
    .stroke(ink(INK.snowLine, 2));
  g.rect(x, y, w, h).fill(INK.window);
  g.rect(x, y, w, h * 0.45).fill(INK.windowGlow);
  g.rect(x + w / 2 - 1.5, y, 3, h).fill(INK.frame);
  g.rect(x, y + h / 2 - 1.5, w, 3).fill(INK.frame);
  g.roundRect(x - 7, y + h + 2, w + 14, 6, 3)
    .fill(INK.snow)
    .stroke(ink(INK.snowLine, 2));
};

/** Arched door with planks and a brass knob, bottom-centred on (cx, base). */
export const door = (
  g: Graphics,
  cx: number,
  base: number,
  w: number,
  h: number,
  color: number,
): void => {
  const x = cx - w / 2;
  const r = w / 2;
  g.moveTo(x, base)
    .lineTo(x, base - h + r)
    .arc(cx, base - h + r, r, Math.PI, 0)
    .lineTo(x + w, base)
    .closePath();
  paint(g, color);
  for (let i = 1; i < 3; i++) {
    g.moveTo(x + (w * i) / 3, base - h + r * 0.4)
      .lineTo(x + (w * i) / 3, base)
      .stroke({ width: 2, color: shade(color, 0.7) });
  }
  g.circle(x + w - 7, base - h * 0.45, 2.5).fill(0xffd34d);
};
