import { Container, Graphics, Text } from 'pixi.js';

import type { MapData } from '../maps/types.js';
import type { Point } from '../sim/geometry.js';
import type { Rng } from '../sim/rng.js';

import { ink, INK, shade } from './art/paint.js';

export const PALETTE = {
  water: INK.ocean,
} as const;

/** Zone markers sit slightly below the centroid, under the penguins' feet. */
export const MARKER_OFFSET_Y = 10;

/** Depth of the icy cliff face below the snow top. */
const CLIFF = 22;

const toFlat = (pts: readonly Point[], dy = 0): number[] => pts.flatMap((p) => [p.x, p.y + dy]);

const paintOcean = (g: Graphics, map: MapData, rng: Rng): void => {
  g.rect(0, 0, map.width, map.height).fill(INK.ocean);
  // Darker swells and light wave crests ("smiles").
  for (let i = 0; i < 26; i++) {
    g.ellipse(
      rng.range(0, map.width),
      rng.range(0, map.height),
      rng.range(120, 260),
      rng.range(30, 60),
    ).fill({
      color: INK.oceanDeep,
      alpha: 0.35,
    });
  }
  for (let i = 0; i < 90; i++) {
    const x = rng.range(0, map.width);
    const y = rng.range(0, map.height);
    const w = rng.range(14, 30);
    g.moveTo(x - w, y)
      .quadraticCurveTo(x, y + w * 0.35, x + w, y)
      .stroke({ width: 3, color: INK.oceanLight, alpha: 0.75, cap: 'round' });
  }
};

const paintIceberg = (g: Graphics, x: number, y: number, s: number): void => {
  g.ellipse(x, y + 10 * s, 46 * s, 10 * s).fill({ color: INK.shallows, alpha: 0.6 });
  g.poly([
    x - 40 * s,
    y + 8 * s,
    x - 22 * s,
    y - 20 * s,
    x + 4 * s,
    y - 28 * s,
    x + 30 * s,
    y - 12 * s,
    x + 42 * s,
    y + 8 * s,
  ])
    .fill(INK.snow)
    .stroke(ink(INK.iceCliff, 2.5));
  g.poly([
    x + 4 * s,
    y - 28 * s,
    x + 30 * s,
    y - 12 * s,
    x + 42 * s,
    y + 8 * s,
    x + 8 * s,
    y + 8 * s,
  ]).fill(INK.iceCliff);
};

const paintIsland = (g: Graphics, outline: readonly Point[], rng: Rng, map: MapData): void => {
  const top = toFlat(outline);
  const cliff = toFlat(outline, CLIFF);
  // Shallows glow and surf.
  g.poly(cliff).stroke({ width: 70, color: INK.shallows, alpha: 0.55, join: 'round' });
  g.poly(cliff).stroke({ width: 26, color: INK.foam, alpha: 0.85, join: 'round' });
  // Ice cliff face, then the snow top on it.
  g.poly(cliff).fill(INK.iceCliff).stroke({ width: 4, color: INK.iceCliffDark, join: 'round' });
  for (const p of outline) {
    if (rng.next() < 0.4) continue;
    g.moveTo(p.x, p.y + 6)
      .lineTo(p.x + rng.range(-6, 6), p.y + CLIFF - 2)
      .stroke({
        width: 3,
        color: INK.iceCliffDark,
        alpha: 0.6,
        cap: 'round',
      });
  }
  g.poly(top).fill(INK.snow).stroke({ width: 3, color: INK.snowLine, join: 'round' });
  // Soft drifts of shade across the snow.
  const c = { x: map.width / 2, y: map.height / 2 };
  for (let i = 0; i < 60; i++) {
    const p = outline[rng.int(outline.length)];
    if (!p) continue;
    const t = rng.range(0.12, 0.85);
    const x = p.x + (c.x - p.x) * t;
    const y = p.y + (c.y - p.y) * t;
    const rx = rng.range(30, 80);
    g.ellipse(x, y, rx, rx * 0.3).fill({ color: INK.snowShade, alpha: 0.55 });
  }
  // Sparkles.
  for (let i = 0; i < 40; i++) {
    const p = outline[rng.int(outline.length)];
    if (!p) continue;
    const t = rng.range(0.1, 0.9);
    g.circle(p.x + (c.x - p.x) * t, p.y + (c.y - p.y) * t, rng.range(1.2, 2.4)).fill(0xffffff);
  }
};

/** Gently curved trodden-snow path from a to b. */
const paintPath = (g: Graphics, a: Point, b: Point, bend: number): void => {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const cx = mx + (-(b.y - a.y) / len) * bend;
  const cy = my + ((b.x - a.x) / len) * bend;
  const stroke = (width: number, color: number): void => {
    g.moveTo(a.x, a.y).quadraticCurveTo(cx, cy, b.x, b.y).stroke({ width, color, cap: 'round' });
  };
  stroke(50, INK.pathEdge);
  stroke(42, INK.path);
};

const paintPlaza = (g: Graphics, c: Point): void => {
  const rx = 225;
  const ry = 128;
  g.ellipse(c.x, c.y + 8, rx + 8, ry + 8).fill(INK.stoneDark);
  g.ellipse(c.x, c.y + 4, rx, ry).fill(INK.stone);
  // Paving rings and spokes.
  for (const k of [0.78, 0.52]) {
    g.ellipse(c.x, c.y + 4, rx * k, ry * k).stroke({ width: 3, color: INK.stoneDark });
  }
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    g.moveTo(c.x + Math.cos(a) * rx * 0.52, c.y + 4 + Math.sin(a) * ry * 0.52)
      .lineTo(c.x + Math.cos(a) * rx * 0.98, c.y + 4 + Math.sin(a) * ry * 0.98)
      .stroke({ width: 2, color: INK.stoneDark, alpha: 0.7 });
  }
  // Snowflake mosaic in the middle.
  g.ellipse(c.x, c.y + 4, rx * 0.3, ry * 0.3)
    .fill(INK.stoneLight)
    .stroke(ink(INK.stoneLight, 3));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const ex = c.x + Math.cos(a) * rx * 0.24;
    const ey = c.y + 4 + Math.sin(a) * ry * 0.24;
    g.moveTo(c.x, c.y + 4)
      .lineTo(ex, ey)
      .stroke({ width: 5, color: 0x8fc3ea, cap: 'round' });
    g.circle(ex, ey, 4).fill(0x8fc3ea);
  }
  // Snow piled at the paving's edge.
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + 0.1;
    g.ellipse(c.x + Math.cos(a) * (rx + 6), c.y + 8 + Math.sin(a) * (ry + 6), 18, 6).fill(INK.snow);
  }
};

const paintPond = (g: Graphics, hole: readonly Point[]): void => {
  g.poly(toFlat(hole, 6)).fill(INK.pondEdge);
  g.poly(toFlat(hole)).fill(INK.pond).stroke({ width: 4, color: INK.pondEdge, join: 'round' });
  const xs = hole.map((p) => p.x);
  const ys = hole.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  for (const [dx, dy, w] of [
    [-40, -14, 36],
    [10, 4, 50],
    [-10, 18, 24],
  ] as const) {
    g.moveTo(cx + dx, cy + dy)
      .lineTo(cx + dx + w, cy + dy - 8)
      .stroke({ width: 3, color: 0xffffff, alpha: 0.85, cap: 'round' });
  }
};

const paintPier = (g: Graphics, pier: readonly Point[]): void => {
  const xs = pier.map((p) => p.x);
  const ys = pier.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  // Pilings first (they stand in the water).
  for (const x of [x0 - 6, x1 - 6]) {
    for (let y = y0 + 20; y <= y1 + 10; y += 40) {
      g.roundRect(x, y, 12, 26, 4).fill(INK.woodDark).stroke(ink(INK.woodDark, 2));
    }
  }
  g.rect(x0, y0, x1 - x0, y1 - y0 + 8).fill(shade(INK.woodDark, 0.9));
  for (let y = y0, i = 0; y < y1; y += 12, i++) {
    g.rect(x0, y, x1 - x0, 11).fill(i % 2 === 0 ? INK.wood : INK.woodLight);
  }
  g.rect(x0, y0, x1 - x0, y1 - y0).stroke(ink(INK.wood, 3));
  // Life ring on the side.
  g.circle(x1 + 4, y0 + 62, 11).stroke({ width: 7, color: INK.red });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    g.moveTo(x1 + 4 + Math.cos(a) * 8, y0 + 62 + Math.sin(a) * 8)
      .lineTo(x1 + 4 + Math.cos(a) * 14, y0 + 62 + Math.sin(a) * 14)
      .stroke({ width: 4, color: INK.frame });
  }
};

/**
 * The island ground: ocean, icy cliffs, snow, paths, plaza paving, pond, pier.
 * Live vector Graphics, so it stays crisp at every zoom; `Game` bakes it to a
 * texture only where WebGL runs on the CPU.
 */
export const createBackground = (map: MapData, rng: Rng): Container => {
  const root = new Container({ label: 'background-root' });
  const g = new Graphics();
  paintOcean(g, map, rng);
  paintIceberg(g, 140, 1260, 1);
  paintIceberg(g, 2280, 180, 0.8);
  paintIceberg(g, 1900, 1320, 0.6);

  const outline = map.walkable[0];
  if (outline) paintIsland(g, outline, rng, map);

  const z = map.zones;
  const links: ReadonlyArray<readonly [keyof typeof z, keyof typeof z, number]> = [
    ['plaza', 'library', 30],
    ['plaza', 'workshop', -30],
    ['plaza', 'lookout', 0],
    ['plaza', 'boiler_room', 24],
    ['plaza', 'gate', 0],
    ['gate', 'dock', 0],
    ['plaza', 'lighthouse', -36],
  ];
  for (const [a, b, bend] of links) paintPath(g, z[a].centroid, z[b].centroid, bend);

  // Packed-snow clearings where agents gather (the plaza gets paving).
  for (const zone of Object.values(z)) {
    if (zone.id === 'plaza') continue;
    const { rx, ry } = zone.marker;
    const y = zone.centroid.y + MARKER_OFFSET_Y;
    g.ellipse(zone.centroid.x, y, rx, ry).fill(INK.pathEdge);
    g.ellipse(zone.centroid.x, y - 3, rx - 5, ry - 5).fill(INK.path);
  }
  paintPlaza(g, z.plaza.centroid);

  const pond = map.obstacles[0];
  if (pond) paintPond(g, pond);
  const pier = map.walkable[1];
  if (pier) paintPier(g, pier);

  root.addChild(g);
  return root;
};

/**
 * Zone name plaques: wooden boards with chunky white lettering. They live on a
 * layer above the entities so a sign on a building facade is never hidden.
 */
export const createZoneSigns = (map: MapData): Container => {
  const root = new Container({ label: 'zone-signs' });
  for (const zone of Object.values(map.zones)) {
    const sign = new Container({ label: `sign:${zone.id}` });
    const text = new Text({
      text: zone.name.toUpperCase(),
      style: {
        fontFamily: '"Fredoka Variable", "Fredoka", "Arial Rounded MT Bold", sans-serif',
        fontSize: 15,
        fontWeight: '700',
        letterSpacing: 1,
        fill: 0xffffff,
        stroke: { color: INK.woodDark, width: 4, join: 'round' },
      },
      resolution: 3,
    });
    text.anchor.set(0.5);
    const w = Math.max(84, text.width + 22);
    const board = new Graphics()
      .roundRect(-w / 2, -13, w, 26, 6)
      .fill(INK.woodDark)
      .roundRect(-w / 2 + 3, -10, w - 6, 20, 4)
      .fill(INK.wood)
      .rect(-w / 2 + 6, -6, w - 12, 2)
      .fill({ color: INK.woodLight, alpha: 0.7 });
    sign.addChild(board, text);
    sign.position.set(zone.label.x, zone.label.y);
    root.addChild(sign);
  }
  return root;
};
