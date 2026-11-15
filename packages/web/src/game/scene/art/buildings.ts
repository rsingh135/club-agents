import type { Graphics } from 'pixi.js';

import { door, drift, ink, INK, litWindow, paint, shade, snowCap } from './paint.js';

/**
 * Buildings are drawn as front elevations standing on their footprint: origin
 * at the footprint's top-left, the facade's ground line at `h`, everything
 * else rising above it. Each returns nothing; it paints into `g`.
 */

/** Wooden sign plaque the zone label is printed on (see ZoneSigns). */
const plaqueBand = (g: Graphics, x: number, y: number, w: number, h: number): void => {
  g.roundRect(x, y, w, h, 6).fill(INK.woodDark);
  g.roundRect(x + 3, y + 3, w - 6, h - 6, 4).fill(INK.wood);
};

/** Classical library: blue walls, white columns, snowy pediment with a book. */
export const drawLibrary = (g: Graphics, w: number, h: number): void => {
  const wall = 0x4a90d9;
  const top = -70;
  // Steps.
  g.roundRect(-8, h - 10, w + 16, 14, 4)
    .fill(INK.stone)
    .stroke(ink(INK.stone, 2));
  // Walls.
  g.rect(0, top, w, h - top);
  paint(g, wall);
  g.rect(0, top, 14, h - top).fill(shade(wall, 0.85));
  g.rect(w - 14, top, 14, h - top).fill(shade(wall, 0.85));
  // Pediment.
  g.poly([-14, top + 4, w + 14, top + 4, w / 2, top - 58]);
  paint(g, 0x8a5cc8);
  g.poly([10, top - 2, w - 10, top - 2, w / 2, top - 44]).fill(shade(0x8a5cc8, 1.12));
  g.moveTo(-14, top + 2)
    .lineTo(w / 2, top - 60)
    .lineTo(w + 14, top + 2)
    .stroke({ width: 11, color: INK.snow, cap: 'round', join: 'round' });
  g.moveTo(-14, top + 8)
    .lineTo(w / 2, top - 54)
    .lineTo(w + 14, top + 8)
    .stroke({ width: 2, color: INK.snowLine, cap: 'round', join: 'round' });
  // Open book emblem.
  const bx = w / 2;
  const by = top - 20;
  g.moveTo(bx, by - 10)
    .quadraticCurveTo(bx - 10, by - 15, bx - 22, by - 10)
    .lineTo(bx - 22, by + 6)
    .quadraticCurveTo(bx - 10, by + 1, bx, by + 6)
    .quadraticCurveTo(bx + 10, by + 1, bx + 22, by + 6)
    .lineTo(bx + 22, by - 10)
    .quadraticCurveTo(bx + 10, by - 15, bx, by - 10)
    .closePath();
  paint(g, INK.frame, 2);
  g.moveTo(bx, by - 10)
    .lineTo(bx, by + 6)
    .stroke({ width: 2, color: INK.snowLine });
  // Cornice.
  g.rect(-10, top - 2, w + 20, 12)
    .fill(INK.frame)
    .stroke(ink(INK.snowLine, 2));
  // Columns.
  for (const cx of [26, 62, w - 62, w - 26]) {
    g.rect(cx - 7, top + 10, 14, h - top - 20)
      .fill(INK.frame)
      .stroke(ink(INK.snowLine, 2));
    g.rect(cx - 10, top + 10, 20, 6)
      .fill(INK.frame)
      .stroke(ink(INK.snowLine, 2));
    g.rect(cx - 10, h - 16, 20, 6)
      .fill(INK.frame)
      .stroke(ink(INK.snowLine, 2));
  }
  plaqueBand(g, w / 2 - 50, top + 16, 100, 26);
  door(g, w / 2, h - 10, 38, 50, 0x7a4b22);
  litWindow(g, 36, -4, 16, 22);
  litWindow(g, w - 52, -4, 16, 22);
  drift(g, 0, h + 2, w, 7);
};

/** Workshop: warm yellow barn with a striped roller door and a red roof. */
export const drawWorkshop = (g: Graphics, w: number, h: number): void => {
  const wall = 0xf2b53d;
  const roof = INK.red;
  const top = -70;
  g.rect(0, top, w, h - top);
  paint(g, wall);
  // Planks.
  for (let x = 18; x < w; x += 18) {
    g.moveTo(x, top + 4)
      .lineTo(x, h)
      .stroke({ width: 2, color: shade(wall, 0.85) });
  }
  // Roof.
  g.poly([-18, top + 6, w + 18, top + 6, w - 24, top - 46, 24, top - 46]);
  paint(g, roof);
  for (let i = 1; i < 4; i++) {
    const y = top + 6 - i * 12;
    const inset = -18 + (42 * i * 12) / 52;
    g.moveTo(inset, y)
      .lineTo(w - inset, y)
      .stroke({ width: 2, color: shade(roof, 0.8) });
  }
  snowCap(g, 20, top - 46, w - 40, 18);
  // Roller door with hazard trim.
  const dw = 116;
  const dx = (w - dw) / 2;
  g.rect(dx - 6, -24, dw + 12, h + 24).fill(shade(wall, 0.7));
  g.rect(dx, -18, dw, h + 18)
    .fill(0x9aa8b8)
    .stroke(ink(0x9aa8b8, 2));
  for (let y = -10; y < h; y += 9) {
    g.moveTo(dx, y)
      .lineTo(dx + dw, y)
      .stroke({ width: 2, color: 0x7d8b9c });
  }
  for (let i = 0; i < 8; i++) {
    const x = dx - 6 + i * ((dw + 12) / 8);
    g.poly([x, -30, x + 8, -30, x + 15, -24, x + 7, -24]).fill(0x1f2937);
  }
  g.rect(dx - 6, -30, dw + 12, 6).stroke({ width: 2, color: 0x1f2937 });
  plaqueBand(g, w / 2 - 56, top + 8, 112, 26);
  litWindow(g, 16, -40, 20, 22);
  litWindow(g, w - 36, -40, 20, 22);
  // Gear emblem on the gable.
  const gx = w / 2;
  const gy = top - 18;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.circle(gx + Math.cos(a) * 11, gy + Math.sin(a) * 11, 4).fill(0xe6e9ee);
  }
  g.circle(gx, gy, 11).fill(0xe6e9ee).stroke(ink(0xe6e9ee, 2));
  g.circle(gx, gy, 4).fill(roof);
  drift(g, 0, h + 2, dx - 6, 7);
  drift(g, dx + dw + 6, h + 2, w - dx - dw - 6, 7);
};

/** Boiler house: brick walls, slate roof, a smoking chimney and pipes. */
export const drawBoilerHouse = (g: Graphics, w: number, h: number): void => {
  const brick = 0xb6573e;
  const slate = 0x4d5d78;
  const top = -60;
  // Chimney (behind roof).
  g.rect(w - 54, top - 92, 30, 100);
  paint(g, shade(brick, 0.9));
  for (let y = top - 84; y < top; y += 12) {
    g.moveTo(w - 54, y)
      .lineTo(w - 24, y)
      .stroke({ width: 2, color: shade(brick, 0.7) });
  }
  g.rect(w - 58, top - 98, 38, 10)
    .fill(0x3a3f4b)
    .stroke(ink(0x3a3f4b, 2));
  snowCap(g, w - 58, top - 98, 38, 8, 2);
  for (const [dx, dy, r, a] of [
    [-38, -112, 11, 0.75],
    [-30, -132, 15, 0.55],
    [-16, -156, 19, 0.35],
  ] as const) {
    g.circle(w + dx, top + dy, r).fill({ color: 0xe8edf3, alpha: a });
  }
  // Walls with brick courses.
  g.rect(0, top, w, h - top);
  paint(g, brick);
  for (let row = 0, y = top + 10; y < h; y += 10, row++) {
    g.moveTo(0, y)
      .lineTo(w, y)
      .stroke({ width: 1.5, color: shade(brick, 0.75) });
    for (let x = row % 2 === 0 ? 14 : 4; x < w; x += 20) {
      g.moveTo(x, y - 10)
        .lineTo(x, y)
        .stroke({ width: 1.5, color: shade(brick, 0.75) });
    }
  }
  // Roof.
  g.poly([-14, top + 6, w + 14, top + 6, w - 20, top - 34, 20, top - 34]);
  paint(g, slate);
  snowCap(g, 18, top - 34, w - 36, 16);
  plaqueBand(g, w / 2 - 58, top + 8, 116, 26);
  // Pipes along the front.
  g.rect(-10, -14, 14, h + 14)
    .fill(0x9aa8b8)
    .stroke(ink(0x9aa8b8, 2));
  g.rect(-14, -2, 22, 6).fill(0x7d8b9c);
  g.rect(-14, h - 14, 22, 6).fill(0x7d8b9c);
  // Pressure gauge.
  g.circle(36, 4, 12).fill(INK.frame).stroke(ink(0x5a6577, 3));
  g.moveTo(36, 4).lineTo(43, -2).stroke({ width: 2.5, color: INK.red, cap: 'round' });
  door(g, w / 2, h, 40, 52, 0x55627a);
  litWindow(g, w - 52, -10, 22, 20);
  drift(g, 0, h + 2, w, 7);
};

/** Lookout: a wooden watch cabin on stilts with a pointed snowy roof. */
export const drawLookoutTower = (g: Graphics, w: number, h: number): void => {
  const deck = -60;
  const cabinTop = -132;
  // Stilts and bracing.
  for (const x of [8, w - 20])
    g.rect(x, deck, 12, h - deck)
      .fill(INK.woodDark)
      .stroke(ink(INK.woodDark, 2));
  g.moveTo(14, deck + 10)
    .lineTo(w - 14, h - 6)
    .stroke({ width: 5, color: INK.woodDark, cap: 'round' });
  g.moveTo(w - 14, deck + 10)
    .lineTo(14, h - 6)
    .stroke({ width: 5, color: INK.woodDark, cap: 'round' });
  // Ladder.
  g.rect(w / 2 - 12, deck, 4, h - deck).fill(INK.wood);
  g.rect(w / 2 + 8, deck, 4, h - deck).fill(INK.wood);
  for (let y = deck + 10; y < h; y += 12) g.rect(w / 2 - 12, y, 24, 3).fill(INK.wood);
  // Cabin.
  g.rect(10, cabinTop, w - 20, deck - cabinTop);
  paint(g, INK.woodLight);
  for (let y = cabinTop + 12; y < deck; y += 12) {
    g.moveTo(10, y)
      .lineTo(w - 10, y)
      .stroke({ width: 2, color: INK.wood });
  }
  litWindow(g, 26, cabinTop + 14, 22, 20);
  litWindow(g, w - 48, cabinTop + 14, 22, 20);
  // Roof.
  g.poly([-4, cabinTop + 4, w + 4, cabinTop + 4, w / 2, cabinTop - 50]);
  paint(g, INK.pine);
  g.moveTo(-4, cabinTop + 2)
    .lineTo(w / 2, cabinTop - 52)
    .lineTo(w + 4, cabinTop + 2)
    .stroke({ width: 10, color: INK.snow, cap: 'round', join: 'round' });
  g.circle(w / 2, cabinTop - 54, 5)
    .fill(INK.red)
    .stroke(ink(INK.red, 2));
  // Deck with railing (the sign hangs here).
  g.rect(-8, deck - 4, w + 16, 10);
  paint(g, INK.wood);
  snowCap(g, -8, deck - 4, w + 16, 6, 4);
  plaqueBand(g, w / 2 - 50, deck + 6, 100, 24);
};

/** Red-and-white lighthouse on a rocky base with a glowing lantern. */
export const drawLighthouse = (g: Graphics, w: number, h: number): void => {
  const cx = w / 2;
  const base = h - 10;
  const top = -150;
  const halfBase = 30;
  const halfTop = 20;
  const xAt = (y: number, side: -1 | 1): number => {
    const t = (base - y) / (base - top);
    return cx + side * (halfBase + (halfTop - halfBase) * t);
  };
  // Rocks.
  g.ellipse(cx - 18, h - 6, 26, 14);
  paint(g, INK.rock);
  g.ellipse(cx + 20, h - 4, 24, 12);
  paint(g, INK.rock);
  // Tower with stripes.
  g.poly([xAt(base, -1), base, xAt(base, 1), base, xAt(top, 1), top, xAt(top, -1), top]);
  paint(g, INK.frame);
  const bands = [
    [base - 46, base - 76],
    [base - 122, base - 152],
    [base - 198, top],
  ] as const;
  for (const [y0, y1] of bands) {
    g.poly([xAt(y0, -1), y0, xAt(y0, 1), y0, xAt(y1, 1), y1, xAt(y1, -1), y1]).fill(INK.red);
  }
  g.poly([xAt(base, -1), base, xAt(base, 1), base, xAt(top, 1), top, xAt(top, -1), top]).stroke(
    ink(INK.snowLine, 3),
  );
  door(g, cx, base, 18, 28, INK.navy);
  // Gallery, lantern, dome.
  g.rect(cx - 30, top - 8, 60, 10);
  paint(g, INK.navy);
  for (let x = cx - 26; x <= cx + 26; x += 8) g.rect(x, top - 20, 2, 12).fill(INK.navy);
  g.rect(cx - 30, top - 22, 60, 3).fill(INK.navy);
  g.circle(cx, top - 32, 34).fill({ color: INK.windowGlow, alpha: 0.25 });
  g.rect(cx - 16, top - 44, 32, 36)
    .fill(INK.window)
    .stroke(ink(INK.navy, 3));
  g.rect(cx - 16, top - 44, 32, 14).fill(INK.windowGlow);
  g.moveTo(cx - 22, top - 44)
    .quadraticCurveTo(cx, top - 76, cx + 22, top - 44)
    .closePath();
  paint(g, INK.red);
  g.circle(cx, top - 62, 4).fill(INK.navy);
};
