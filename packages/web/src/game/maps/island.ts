import { ellipsePolygon, type Point, rectToPolygon } from '../sim/geometry.js';

import type { MapData, PropDef, Zone, ZoneId } from './types.js';

/**
 * The one scrolling island (see docs/DESIGN.md "World semantics"). All navigation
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

/** Horizontal / vertical distance two standing penguins need so neither nameplate is covered. */
export const SLOT_GAP = { x: 72, y: 84 } as const;

/**
 * Staggered rows of standing slots centred on (cx, cy), `counts[i]` slots in
 * row i, spaced `SLOT_GAP` apart so bodies and nameplates never overlap.
 * Ordered nearest-centre first, so a quiet zone fills from the middle out.
 * Slots within `SLOT_GAP` of any point in `avoid` are dropped.
 */
const rows = (
  cx: number,
  cy: number,
  counts: readonly number[],
  avoid: readonly Point[] = [],
): Point[] => {
  const pts: Point[] = [];
  const y0 = cy - ((counts.length - 1) * SLOT_GAP.y) / 2;
  counts.forEach((n, r) => {
    const x0 = cx - ((n - 1) * SLOT_GAP.x) / 2;
    for (let c = 0; c < n; c++) pts.push({ x: x0 + c * SLOT_GAP.x, y: y0 + r * SLOT_GAP.y });
  });
  const clear = (p: Point): boolean =>
    avoid.every((a) => Math.abs(a.x - p.x) >= SLOT_GAP.x || Math.abs(a.y - p.y) >= SLOT_GAP.y);
  return pts
    .filter(clear)
    .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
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

/** Where the player's penguin starts; no agent slot sits on it. */
const PLAYER_SPAWN: Point = { x: 1200, y: 780 };
/** The four plaza lamp posts; no slot stands on one. */
const PLAZA_LAMPS: readonly Point[] = [
  { x: 1055, y: 790 },
  { x: 1333, y: 790 },
  { x: 1055, y: 560 },
  { x: 1333, y: 560 },
];

export const ISLAND_ZONES: Readonly<Record<ZoneId, Zone>> = {
  lookout: zone('lookout', 'Lookout', { x: 1200, y: 270 }, rows(1180, 300, [3, 2]), {
    x: 1200,
    y: 148,
  }),
  library: zone('library', 'Library', { x: 560, y: 440 }, rows(560, 440, [3, 2]), {
    x: 560,
    y: 271,
  }),
  workshop: zone('workshop', 'Workshop', { x: 1840, y: 450 }, rows(1840, 450, [3, 2]), {
    x: 1840,
    y: 269,
  }),
  plaza: zone(
    'plaza',
    'Plaza',
    { x: 1200, y: 690 },
    rows(1200, 690, [3, 4, 5], [PLAYER_SPAWN, ...PLAZA_LAMPS]),
    {
      x: 1200,
      y: 480,
    },
  ),
  gate: zone(
    'gate',
    'Gate',
    { x: 1200, y: 975 },
    rows(1200, 1000, [5]),
    // Between the gate posts, like a sign: below would sit under Dock penguins.
    { x: 1200, y: 900 },
    NARROW_MARKER,
  ),
  boiler_room: zone('boiler_room', 'Boiler Room', { x: 1990, y: 800 }, rows(1990, 805, [3, 2]), {
    x: 1990,
    y: 641,
  }),
  lighthouse: zone('lighthouse', 'Lighthouse', { x: 520, y: 1000 }, rows(570, 1005, [3, 2]), {
    x: 340,
    y: 905,
  }),
  dock: zone(
    'dock',
    'Dock',
    { x: 1200, y: 1085 },
    rows(1200, 1085, [5]),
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
  extra: Pick<PropDef, 'text' | 'scale'> = {},
): PropDef => ({ id, kind, rect: { x, y, w, h }, blocks, ...extra });

/** Pine with a small trunk footprint; the art rises ~100px above it. */
const pine = (id: string, x: number, y: number, scale = 1): PropDef =>
  prop(id, 'tree', x, y, 22, 14, true, { scale });

export const ISLAND_PROPS: readonly PropDef[] = [
  // Zone buildings (front elevations rising from their footprints).
  prop('library', 'library', 460, 312, 200, 60, true),
  prop('workshop', 'workshop', 1730, 318, 220, 60, true),
  prop('boiler-house', 'boiler_house', 1900, 680, 180, 56, true),
  prop('lookout-tower', 'lookout_tower', 1140, 190, 120, 40, true),
  prop('lighthouse', 'lighthouse', 410, 880, 80, 80, true),
  prop('lighthouse-sign', 'sign', 334, 940, 12, 6, true),
  // Workshop yard
  prop('crate-w1', 'crate', 1962, 398, 30, 24, true),
  prop('crate-w2', 'crate', 1996, 404, 26, 20, true),
  // Lookout
  prop('telescope', 'telescope', 1292, 230, 20, 18, true),
  // Gate
  prop('gate-l', 'gate_post', 1140, 910, 20, 50, true),
  prop('gate-r', 'gate_post', 1240, 910, 20, 50, true),
  prop('gate-arch', 'gate_arch', 1140, 910, 120, 50, false),
  // Plaza
  prop('snowman', 'snowman', 1026, 548, 30, 30, true),
  ...PLAZA_LAMPS.map((p, i) => prop(`lamp-${String(i + 1)}`, 'lamp', p.x, p.y, 12, 10, false)),
  prop('plaza-bench', 'bench', 1290, 520, 64, 12, false),
  // Dock
  prop('crate-d', 'crate', 990, 1115, 30, 24, true),
  prop('lamp-d', 'lamp', 1250, 1130, 12, 10, false),
  // Scenery
  pine('tree-1', 820, 300),
  pine('tree-2', 1480, 250, 1.1),
  pine('tree-3', 2060, 580),
  pine('tree-4', 760, 820, 1.15),
  pine('tree-5', 1620, 960),
  pine('tree-6', 940, 1020, 1.1),
  pine('tree-7', 400, 560, 1.2),
  pine('tree-8', 700, 230, 0.9),
  pine('tree-9', 960, 200, 1.05),
  pine('tree-10', 1010, 340, 0.85),
  pine('tree-11', 1420, 160, 0.9),
  pine('tree-12', 1640, 250, 1.2),
  pine('tree-13', 2020, 300, 1.1),
  pine('tree-14', 2160, 470, 0.95),
  pine('tree-15', 2180, 650, 1.15),
  pine('tree-16', 2040, 1000, 1),
  pine('tree-17', 1800, 1060, 1.1),
  pine('tree-18', 1460, 1060, 0.9),
  pine('tree-19', 720, 1060, 1.05),
  pine('tree-20', 300, 800, 1.1),
  pine('tree-21', 380, 360, 1),
  pine('tree-22', 290, 470, 0.9),
  pine('tree-23', 1560, 400, 1),
  pine('tree-24', 1680, 640, 0.9),
  pine('tree-25', 860, 690, 0.85),
  prop('rock-1', 'rock', 330, 720, 34, 24, true),
  prop('rock-2', 'rock', 2140, 920, 34, 24, true),
  prop('rock-3', 'rock', 1700, 160, 34, 24, true),
  prop('rock-4', 'rock', 1900, 940, 28, 18, true),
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
  spawn: PLAYER_SPAWN,
  dockLanding: { x: 1200, y: 1232 },
  boatPath: [
    { x: 2200, y: 1380 },
    { x: 1700, y: 1330 },
    { x: 1260, y: 1300 },
  ],
};

export const ZONE_LIST: readonly Zone[] = Object.values(ISLAND_ZONES);
