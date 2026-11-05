import { ellipsePolygon, type Point, rectToPolygon } from '../sim/geometry.js';

import type { MapData, PropDef, Zone, ZoneId } from './types.js';

/**
 * The one scrolling island (see docs/PLAN.md "World semantics"). All navigation
 * data lives here, so art swaps never break pathfinding.
 *
 * Layout (2400x1400, y down):
 *   Lookout (N) · Library (NW) · Workshop (NE) · Plaza (centre) · Gate (just
 *   south of Plaza) · Boiler Room (E) · Lighthouse (SW) · Dock (S, pier into
 *   open water where the boat berths).
 */
export const ISLAND_WIDTH = 2400;
export const ISLAND_HEIGHT = 1400;
export const CELL_SIZE = 16;

/** Land outline, clockwise from the north tip. */
export const ISLAND_OUTLINE: readonly Point[] = [
  { x: 1200, y: 90 },
  { x: 1550, y: 120 },
  { x: 1900, y: 190 },
  { x: 2180, y: 330 },
  { x: 2280, y: 560 },
  { x: 2260, y: 820 },
  { x: 2120, y: 1000 },
  { x: 1850, y: 1110 },
  { x: 1500, y: 1160 },
  { x: 1250, y: 1150 },
  { x: 1150, y: 1150 },
  { x: 900, y: 1160 },
  { x: 600, y: 1120 },
  { x: 380, y: 1050 },
  { x: 250, y: 850 },
  { x: 180, y: 620 },
  { x: 250, y: 380 },
  { x: 480, y: 220 },
  { x: 800, y: 130 },
];

/** Wooden pier from the south shore out into the water. */
export const PIER_RECT = { x: 1168, y: 1130, w: 64, h: 120 } as const;

/** Frozen pond east of the Plaza (decorative hole). */
export const POND = { cx: 1560, cy: 820, rx: 90, ry: 48 } as const;

const grid = (cx: number, cy: number, cols: number, rows: number, step = 40): Point[] => {
  const pts: Point[] = [];
  const x0 = cx - ((cols - 1) * step) / 2;
  const y0 = cy - ((rows - 1) * step) / 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) pts.push({ x: x0 + c * step, y: y0 + r * step });
  }
  return pts;
};

const ring = (cx: number, cy: number, radius: number, n: number): Point[] => {
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    pts.push({
      x: Math.round(cx + Math.cos(a) * radius),
      y: Math.round(cy + Math.sin(a) * radius),
    });
  }
  return pts;
};

const DEFAULT_MARKER = { rx: 120, ry: 56 } as const;
/** Gate and Dock sit 110px apart: flatter markers keep them from overlapping. */
const NARROW_MARKER = { rx: 110, ry: 38 } as const;

const zone = (
  id: ZoneId,
  name: string,
  centroid: Point,
  slots: Point[],
  label?: Point,
  marker: Zone['marker'] = DEFAULT_MARKER,
): Zone => ({
  id,
  name,
  centroid,
  slots,
  label: label ?? { x: centroid.x, y: centroid.y - 110 },
  marker,
});

export const ISLAND_ZONES: Readonly<Record<ZoneId, Zone>> = {
  lookout: zone('lookout', 'Lookout', { x: 1200, y: 270 }, grid(1200, 275, 5, 1, 36), {
    x: 1200,
    y: 170,
  }),
  library: zone('library', 'Library', { x: 560, y: 440 }, grid(560, 440, 4, 2, 44), {
    x: 560,
    y: 290,
  }),
  workshop: zone('workshop', 'Workshop', { x: 1840, y: 450 }, grid(1840, 450, 4, 2, 44), {
    x: 1840,
    y: 290,
  }),
  plaza: zone(
    'plaza',
    'Plaza',
    { x: 1200, y: 690 },
    [...ring(1200, 690, 80, 8), ...ring(1200, 690, 150, 8)],
    { x: 1200, y: 480 },
  ),
  gate: zone(
    'gate',
    'Gate',
    { x: 1200, y: 975 },
    grid(1200, 975, 5, 1, 44),
    // Between the gate posts, like a sign: below would sit under Dock penguins.
    { x: 1200, y: 900 },
    NARROW_MARKER,
  ),
  boiler_room: zone('boiler_room', 'Boiler Room', { x: 1990, y: 800 }, grid(1990, 805, 3, 2, 44), {
    x: 1990,
    y: 660,
  }),
  lighthouse: zone('lighthouse', 'Lighthouse', { x: 520, y: 1000 }, grid(530, 1005, 3, 2, 40), {
    x: 450,
    y: 850,
  }),
  dock: zone(
    'dock',
    'Dock',
    { x: 1200, y: 1085 },
    grid(1200, 1085, 5, 1, 40),
    { x: 1200, y: 1200 },
    NARROW_MARKER,
  ),
};

const prop = (
  id: string,
  kind: PropDef['kind'],
  x: number,
  y: number,
  w: number,
  h: number,
  blocks: boolean,
  text?: string,
): PropDef =>
  text === undefined
    ? { id, kind, rect: { x, y, w, h }, blocks }
    : {
        id,
        kind,
        rect: { x, y, w, h },
        blocks,
        text,
      };

export const ISLAND_PROPS: readonly PropDef[] = [
  // Library
  prop('shelf-1', 'bookshelf', 440, 330, 80, 36, true),
  prop('shelf-2', 'bookshelf', 530, 330, 80, 36, true),
  prop('shelf-3', 'bookshelf', 620, 330, 80, 36, true),
  prop('stool-1', 'stool', 470, 500, 14, 10, false),
  prop('stool-2', 'stool', 650, 500, 14, 10, false),
  // Workshop
  prop('bench', 'workbench', 1750, 340, 180, 40, true),
  prop('anvil', 'anvil', 1950, 410, 30, 22, true),
  prop('crate-w', 'crate', 1710, 420, 28, 24, true),
  // Boiler room
  prop('term-1', 'terminal', 1930, 710, 44, 40, true),
  prop('term-2', 'terminal', 1990, 710, 44, 40, true),
  prop('term-3', 'terminal', 2050, 710, 44, 40, true),
  prop('pipe-1', 'pipe', 2130, 700, 18, 180, true),
  prop('pipe-2', 'pipe', 1880, 700, 18, 180, true),
  // Lookout
  prop('lookout-bench', 'bench', 1120, 232, 160, 20, false),
  prop('telescope', 'telescope', 1310, 240, 20, 30, true),
  // Lighthouse
  prop('lighthouse', 'lighthouse', 420, 900, 70, 70, true),
  // Gate
  prop('gate-l', 'gate_post', 1140, 910, 20, 50, true),
  prop('gate-r', 'gate_post', 1240, 910, 20, 50, true),
  // Plaza
  prop('snowman', 'snowman', 1040, 560, 28, 40, true),
  prop('lamp-1', 'lamp', 1060, 790, 10, 10, false),
  prop('lamp-2', 'lamp', 1340, 790, 10, 10, false),
  // Dock
  prop('crate-d', 'crate', 1080, 1115, 30, 24, true),
  prop('lamp-d', 'lamp', 1250, 1130, 10, 10, false),
  // Scenery
  prop('tree-1', 'tree', 820, 300, 28, 28, true),
  prop('tree-2', 'tree', 1480, 250, 28, 28, true),
  prop('tree-3', 'tree', 2060, 580, 28, 28, true),
  prop('tree-4', 'tree', 760, 820, 28, 28, true),
  prop('tree-5', 'tree', 1620, 960, 28, 28, true),
  prop('tree-6', 'tree', 940, 1020, 28, 28, true),
  prop('tree-7', 'tree', 400, 560, 28, 28, true),
  prop('rock-1', 'rock', 330, 720, 34, 24, true),
  prop('rock-2', 'rock', 2140, 920, 34, 24, true),
  prop('rock-3', 'rock', 1700, 160, 34, 24, true),
];

export const ISLAND: MapData = {
  id: 'island',
  width: ISLAND_WIDTH,
  height: ISLAND_HEIGHT,
  cellSize: CELL_SIZE,
  walkable: [ISLAND_OUTLINE, rectToPolygon(PIER_RECT)],
  obstacles: [
    ellipsePolygon(POND.cx, POND.cy, POND.rx, POND.ry),
    ...ISLAND_PROPS.filter((p) => p.blocks).map((p) => rectToPolygon(p.rect)),
  ],
  zones: ISLAND_ZONES,
  props: ISLAND_PROPS,
  spawn: { x: 1200, y: 780 },
  dockLanding: { x: 1200, y: 1232 },
  boatPath: [
    { x: 2200, y: 1380 },
    { x: 1700, y: 1330 },
    { x: 1260, y: 1300 },
  ],
};

export const ZONE_LIST: readonly Zone[] = Object.values(ISLAND_ZONES);
