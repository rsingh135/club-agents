import type { Point } from '../geometry.js';

import { type Cell, isCellWalkable, type NavGrid } from './grid.js';

/**
 * Every grid cell a segment touches (supercover traversal, Amanatides–Woo with
 * corner handling), so a segment grazing the corner between two blocked cells
 * counts as crossing them.
 */
export const cellsOnSegment = (g: NavGrid, a: Point, b: Point): Cell[] => {
  const out: Cell[] = [];
  const s = g.cellSize;
  let x = Math.floor(a.x / s);
  let y = Math.floor(a.y / s);
  const endX = Math.floor(b.x / s);
  const endY = Math.floor(b.y / s);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tDeltaX = stepX === 0 ? Infinity : Math.abs(s / dx);
  const tDeltaY = stepY === 0 ? Infinity : Math.abs(s / dy);
  const nextBoundaryX = stepX > 0 ? (x + 1) * s : x * s;
  const nextBoundaryY = stepY > 0 ? (y + 1) * s : y * s;
  let tMaxX = stepX === 0 ? Infinity : (nextBoundaryX - a.x) / dx;
  let tMaxY = stepY === 0 ? Infinity : (nextBoundaryY - a.y) / dy;
  const EPS = 1e-9;

  out.push({ cx: x, cy: y });
  let guard = g.cols + g.rows + 4;
  while ((x !== endX || y !== endY) && guard-- > 0) {
    if (Math.abs(tMaxX - tMaxY) < EPS) {
      // Passing exactly through a corner: include both side cells too.
      out.push({ cx: x + stepX, cy: y }, { cx: x, cy: y + stepY });
      x += stepX;
      y += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      x += stepX;
      tMaxX += tDeltaX;
    } else {
      y += stepY;
      tMaxY += tDeltaY;
    }
    out.push({ cx: x, cy: y });
  }
  return out;
};

export const segmentClear = (g: NavGrid, a: Point, b: Point): boolean =>
  cellsOnSegment(g, a, b).every((c) => isCellWalkable(g, c.cx, c.cy));

/**
 * Greedy string pulling: from each kept waypoint, jump to the furthest later
 * waypoint with a clear straight line. Never introduces a segment that
 * crosses a blocked cell.
 */
export const pullString = (g: NavGrid, points: readonly Point[]): Point[] => {
  if (points.length <= 2) return [...points];
  const out: Point[] = [];
  let i = 0;
  const first = points[0];
  if (!first) return [];
  out.push(first);
  while (i < points.length - 1) {
    let j = points.length - 1;
    const from = points[i];
    if (!from) break;
    while (j > i + 1) {
      const to = points[j];
      if (to && segmentClear(g, from, to)) break;
      j--;
    }
    const next = points[j];
    if (!next) break;
    out.push(next);
    i = j;
  }
  return out;
};
