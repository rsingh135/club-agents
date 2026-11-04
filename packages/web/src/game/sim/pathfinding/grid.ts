import { type Point, type Polygon, pointInPolygon, polygonBounds } from '../geometry.js';

export interface Cell {
  cx: number;
  cy: number;
}

/** Baked occupancy grid: 1 = walkable, 0 = blocked. Row-major, origin (0,0). */
export interface NavGrid {
  cols: number;
  rows: number;
  cellSize: number;
  walkable: Uint8Array;
}

export interface GridSource {
  width: number;
  height: number;
  cellSize: number;
  walkable: readonly Polygon[];
  obstacles: readonly Polygon[];
}

/**
 * Rasterises walkable polygons minus obstacle polygons. A cell is walkable
 * when its centre lies inside any walkable polygon and inside no obstacle.
 */
export const bakeGrid = (src: GridSource): NavGrid => {
  const cols = Math.ceil(src.width / src.cellSize);
  const rows = Math.ceil(src.height / src.cellSize);
  const walkable = new Uint8Array(cols * rows);
  const obstacles = src.obstacles.map((poly) => ({ poly, bounds: polygonBounds(poly) }));
  const half = src.cellSize / 2;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const p: Point = { x: cx * src.cellSize + half, y: cy * src.cellSize + half };
      if (!src.walkable.some((poly) => pointInPolygon(p, poly))) continue;
      const blocked = obstacles.some(
        ({ poly, bounds }) =>
          p.x >= bounds.x &&
          p.x <= bounds.x + bounds.w &&
          p.y >= bounds.y &&
          p.y <= bounds.y + bounds.h &&
          pointInPolygon(p, poly),
      );
      if (!blocked) walkable[cy * cols + cx] = 1;
    }
  }
  return { cols, rows, cellSize: src.cellSize, walkable };
};

/** Builds a grid from an ASCII picture ('#' blocked, anything else walkable). Test helper. */
export const gridFromAscii = (rows: readonly string[], cellSize = 16): NavGrid => {
  const h = rows.length;
  const w = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const walkable = new Uint8Array(w * h);
  rows.forEach((row, cy) => {
    for (let cx = 0; cx < w; cx++) {
      if (row[cx] !== '#') walkable[cy * w + cx] = 1;
    }
  });
  return { cols: w, rows: h, cellSize, walkable };
};

export const inBounds = (g: NavGrid, cx: number, cy: number): boolean =>
  cx >= 0 && cy >= 0 && cx < g.cols && cy < g.rows;

export const isCellWalkable = (g: NavGrid, cx: number, cy: number): boolean =>
  inBounds(g, cx, cy) && g.walkable[cy * g.cols + cx] === 1;

export const cellOf = (g: NavGrid, p: Point): Cell => ({
  cx: Math.floor(p.x / g.cellSize),
  cy: Math.floor(p.y / g.cellSize),
});

export const cellCenter = (g: NavGrid, c: Cell): Point => ({
  x: c.cx * g.cellSize + g.cellSize / 2,
  y: c.cy * g.cellSize + g.cellSize / 2,
});

export const isWalkablePoint = (g: NavGrid, p: Point): boolean => {
  const c = cellOf(g, p);
  return isCellWalkable(g, c.cx, c.cy);
};

/** Closest walkable cell (by Euclidean centre distance) to `c`, or null if the grid has none. */
export const nearestWalkableCell = (g: NavGrid, c: Cell): Cell | null => {
  if (isCellWalkable(g, c.cx, c.cy)) return c;
  let best: Cell | null = null;
  let bestD = Infinity;
  for (let cy = 0; cy < g.rows; cy++) {
    for (let cx = 0; cx < g.cols; cx++) {
      if (g.walkable[cy * g.cols + cx] !== 1) continue;
      const d = (cx - c.cx) ** 2 + (cy - c.cy) ** 2;
      if (d < bestD) {
        bestD = d;
        best = { cx, cy };
      }
    }
  }
  return best;
};
