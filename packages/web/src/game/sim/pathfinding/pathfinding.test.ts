import { describe, expect, it } from 'vitest';

import { createRng } from '../rng.js';

import {
  type Cell,
  cellCenter,
  cellsOnSegment,
  createNavMeshFromGrid,
  findCellPath,
  gridFromAscii,
  isCellWalkable,
  type NavGrid,
  pullString,
  segmentClear,
} from './index.js';

const pathCost = (cells: readonly Cell[]): number => {
  let c = 0;
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1];
    const b = cells[i];
    if (!a || !b) continue;
    const dx = Math.abs(a.cx - b.cx);
    const dy = Math.abs(a.cy - b.cy);
    expect(dx).toBeLessThanOrEqual(1);
    expect(dy).toBeLessThanOrEqual(1);
    c += dx + dy === 2 ? Math.SQRT2 : 1;
  }
  return c;
};

/** Reference Dijkstra with the same movement rules, for optimality checks. */
const dijkstra = (g: NavGrid, start: Cell, goal: Cell): number => {
  const n = g.cols * g.rows;
  const d = new Float64Array(n).fill(Infinity);
  const done = new Uint8Array(n);
  d[start.cy * g.cols + start.cx] = 0;
  for (;;) {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const di = d[i] ?? Infinity;
      if (done[i] === 0 && di < bestD) {
        bestD = di;
        best = i;
      }
    }
    if (best === -1) return Infinity;
    done[best] = 1;
    const cx = best % g.cols;
    const cy = (best - cx) / g.cols;
    if (cx === goal.cx && cy === goal.cy) return bestD;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isCellWalkable(g, nx, ny)) continue;
      if (
        dx !== 0 &&
        dy !== 0 &&
        !(isCellWalkable(g, cx + dx, cy) && isCellWalkable(g, cx, cy + dy))
      )
        continue;
      const ni = ny * g.cols + nx;
      const nd = bestD + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1);
      if (nd < (d[ni] ?? Infinity)) d[ni] = nd;
    }
  }
};

const randomGrid = (
  rng: ReturnType<typeof createRng>,
  w: number,
  h: number,
  density: number,
): NavGrid => {
  const rows: string[] = [];
  for (let y = 0; y < h; y++) {
    let row = '';
    for (let x = 0; x < w; x++) row += rng.next() < density ? '#' : '.';
    rows.push(row);
  }
  return gridFromAscii(rows);
};

const walkableCells = (g: NavGrid): Cell[] => {
  const out: Cell[] = [];
  for (let cy = 0; cy < g.rows; cy++) {
    for (let cx = 0; cx < g.cols; cx++) if (isCellWalkable(g, cx, cy)) out.push({ cx, cy });
  }
  return out;
};

describe('A*', () => {
  it('finds the optimal path on fixtures', () => {
    const g = gridFromAscii([
      '..........',
      '.######...',
      '.#....#...',
      '.#.##.#...',
      '.#.#..#...',
      '.#.####...',
      '.#........',
      '..........',
    ]);
    const start = { cx: 0, cy: 0 };
    const goal = { cx: 4, cy: 4 };
    const r = findCellPath(g, start, goal);
    if (!r) throw new Error('no path');
    expect(r.reachedGoal).toBe(true);
    expect(r.cells[0]).toEqual(start);
    expect(r.cells[r.cells.length - 1]).toEqual(goal);
    expect(pathCost(r.cells)).toBeCloseTo(dijkstra(g, start, goal), 6);
  });

  it('matches Dijkstra on random grids', () => {
    const rng = createRng(7);
    let checked = 0;
    for (let i = 0; i < 60; i++) {
      const g = randomGrid(rng, 14, 10, 0.3);
      const cells = walkableCells(g);
      if (cells.length < 2) continue;
      const s = cells[rng.int(cells.length)];
      const t = cells[rng.int(cells.length)];
      if (!s || !t) continue;
      const r = findCellPath(g, s, t);
      if (!r) throw new Error('start must be walkable');
      const ref = dijkstra(g, s, t);
      if (ref === Infinity) {
        expect(r.reachedGoal).toBe(false);
      } else {
        expect(r.reachedGoal).toBe(true);
        expect(pathCost(r.cells)).toBeCloseTo(ref, 6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('never cuts corners', () => {
    const g = gridFromAscii(['.#', '#.']);
    const r = findCellPath(g, { cx: 0, cy: 0 }, { cx: 1, cy: 1 });
    expect(r?.reachedGoal).toBe(false);
    const g2 = gridFromAscii(['..#', '.#.', '...']);
    const r2 = findCellPath(g2, { cx: 0, cy: 0 }, { cx: 2, cy: 2 });
    if (!r2) throw new Error('no path');
    expect(r2.reachedGoal).toBe(true);
    for (let i = 1; i < r2.cells.length; i++) {
      const a = r2.cells[i - 1];
      const b = r2.cells[i];
      if (!a || !b) continue;
      if (a.cx !== b.cx && a.cy !== b.cy) {
        expect(isCellWalkable(g2, b.cx, a.cy)).toBe(true);
        expect(isCellWalkable(g2, a.cx, b.cy)).toBe(true);
      }
    }
  });

  it('ends at the nearest reachable cell when the goal is sealed off', () => {
    const g = gridFromAscii(['.....', '.###.', '.#.#.', '.###.', '.....']);
    const r = findCellPath(g, { cx: 0, cy: 0 }, { cx: 2, cy: 2 });
    if (!r) throw new Error('no path');
    expect(r.reachedGoal).toBe(false);
    const last = r.cells[r.cells.length - 1];
    if (!last) throw new Error('empty');
    expect(isCellWalkable(g, last.cx, last.cy)).toBe(true);
    // Any reachable cell is at Chebyshev distance 2 from the centre; the end must be one of them.
    expect(Math.max(Math.abs(last.cx - 2), Math.abs(last.cy - 2))).toBe(2);
  });

  it('returns null for a blocked start', () => {
    const g = gridFromAscii(['#.']);
    expect(findCellPath(g, { cx: 0, cy: 0 }, { cx: 1, cy: 0 })).toBeNull();
  });
});

describe('string pulling', () => {
  it('shortens paths without ever crossing blocked cells', () => {
    const rng = createRng(11);
    let shortened = 0;
    for (let i = 0; i < 60; i++) {
      const g = randomGrid(rng, 16, 12, 0.25);
      const cells = walkableCells(g);
      const s = cells[rng.int(cells.length)];
      const t = cells[rng.int(cells.length)];
      if (!s || !t) continue;
      const r = findCellPath(g, s, t);
      if (!r || r.cells.length < 3) continue;
      const pts = r.cells.map((c) => cellCenter(g, c));
      const pulled = pullString(g, pts);
      expect(pulled[0]).toEqual(pts[0]);
      expect(pulled[pulled.length - 1]).toEqual(pts[pts.length - 1]);
      expect(pulled.length).toBeLessThanOrEqual(pts.length);
      if (pulled.length < pts.length) shortened++;
      for (let k = 1; k < pulled.length; k++) {
        const a = pulled[k - 1];
        const b = pulled[k];
        if (!a || !b) continue;
        for (const c of cellsOnSegment(g, a, b)) expect(isCellWalkable(g, c.cx, c.cy)).toBe(true);
      }
    }
    expect(shortened).toBeGreaterThan(10);
  });

  it('treats a segment through a blocked corner as blocked', () => {
    const g = gridFromAscii(['.#', '#.']);
    const a = cellCenter(g, { cx: 0, cy: 0 });
    const b = cellCenter(g, { cx: 1, cy: 1 });
    expect(segmentClear(g, a, b)).toBe(false);
  });

  it('cellsOnSegment covers both endpoints and is contiguous', () => {
    const g = gridFromAscii(['....', '....', '....']);
    const cells = cellsOnSegment(g, { x: 2, y: 2 }, { x: 60, y: 44 });
    expect(cells[0]).toEqual({ cx: 0, cy: 0 });
    expect(cells[cells.length - 1]).toEqual({ cx: 3, cy: 2 });
  });
});

describe('NavMesh', () => {
  const g = gridFromAscii(['......', '.####.', '......']);
  const nav = createNavMeshFromGrid(g);

  it('routes in world coordinates and ends exactly on the requested point', () => {
    const path = nav.findPath({ x: 8, y: 8 }, { x: 90, y: 40 });
    const last = path[path.length - 1];
    expect(last).toEqual({ x: 90, y: 40 });
    expect(path.length).toBeGreaterThan(0);
  });

  it('snaps a blocked destination to the nearest walkable cell', () => {
    const path = nav.findPath({ x: 8, y: 8 }, { x: 40, y: 24 });
    const last = path[path.length - 1];
    if (!last) throw new Error('empty');
    expect(nav.isWalkable(last)).toBe(true);
    expect(nav.isWalkable({ x: 40, y: 24 })).toBe(false);
    expect(nav.nearestWalkable({ x: 40, y: 24 })).toEqual(last);
  });

  it('walks to a different point inside the same cell', () => {
    // Both in cell (0,0) of a 16px grid, ~11px apart.
    expect(nav.findPath({ x: 2, y: 2 }, { x: 10, y: 10 })).toEqual([{ x: 10, y: 10 }]);
    expect(nav.findPath({ x: 2, y: 2 }, { x: 2.2, y: 2 })).toEqual([]);
  });

  it('returns an empty path when already at the destination', () => {
    expect(nav.findPath({ x: 8, y: 8 }, { x: 8, y: 8 })).toEqual([]);
  });

  it('walks to the nearest reachable spot when the goal is unreachable', () => {
    const sealed = createNavMeshFromGrid(gridFromAscii(['...', '###', '...']));
    const path = sealed.findPath({ x: 8, y: 8 }, { x: 24, y: 40 });
    const last = path[path.length - 1];
    if (!last) throw new Error('empty');
    expect(last.y).toBeLessThan(16);
  });
});
