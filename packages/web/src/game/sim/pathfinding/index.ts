import type { Point } from '../geometry.js';

import { findCellPath } from './astar.js';
import {
  bakeGrid,
  cellCenter,
  cellOf,
  type GridSource,
  isCellWalkable,
  isWalkablePoint,
  type NavGrid,
  nearestWalkableCell,
} from './grid.js';
import { pullString } from './stringPull.js';

export interface NavMesh {
  readonly grid: NavGrid;
  isWalkable(p: Point): boolean;
  /** `p` itself when walkable, else the centre of the closest walkable cell. */
  nearestWalkable(p: Point): Point;
  /**
   * Waypoints from `from` (exclusive) to `to` (inclusive when reachable; otherwise
   * to the nearest reachable spot). Empty when already there or nothing is walkable.
   */
  findPath(from: Point, to: Point): Point[];
}

export const createNavMesh = (src: GridSource): NavMesh => createNavMeshFromGrid(bakeGrid(src));

export const createNavMeshFromGrid = (grid: NavGrid): NavMesh => {
  const nearestWalkable = (p: Point): Point => {
    if (isWalkablePoint(grid, p)) return p;
    const c = nearestWalkableCell(grid, cellOf(grid, p));
    return c ? cellCenter(grid, c) : p;
  };

  const findPath = (from: Point, to: Point): Point[] => {
    const startCell = nearestWalkableCell(grid, cellOf(grid, from));
    if (!startCell) return [];
    const start = isCellWalkable(grid, cellOf(grid, from).cx, cellOf(grid, from).cy)
      ? from
      : cellCenter(grid, startCell);
    const goalCell = nearestWalkableCell(grid, cellOf(grid, to)) ?? startCell;
    const goalExact = isWalkablePoint(grid, to) ? to : cellCenter(grid, goalCell);

    const cp = findCellPath(grid, startCell, goalCell);
    if (!cp) return [];
    if (cp.cells.length === 1) {
      // Same cell: still walk the few px to the exact point (the generic path
      // below would overwrite `start` with the goal and then drop it).
      if (!cp.reachedGoal) return [];
      return Math.hypot(goalExact.x - start.x, goalExact.y - start.y) > 0.5 ? [goalExact] : [];
    }
    const pts: Point[] = cp.cells.map((c) => cellCenter(grid, c));
    pts[0] = start;
    if (cp.reachedGoal) pts[pts.length - 1] = goalExact;
    const pulled = pullString(grid, pts);
    pulled.shift();
    return pulled.filter((p, i, arr) => {
      const prev = i === 0 ? start : arr[i - 1];
      return !prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.5;
    });
  };

  return { grid, isWalkable: (p) => isWalkablePoint(grid, p), nearestWalkable, findPath };
};

export {
  bakeGrid,
  cellCenter,
  cellOf,
  gridFromAscii,
  isCellWalkable,
  isWalkablePoint,
} from './grid.js';
export type { Cell, GridSource, NavGrid } from './grid.js';
export { findCellPath, octile } from './astar.js';
export type { CellPath } from './astar.js';
export { cellsOnSegment, pullString, segmentClear } from './stringPull.js';
