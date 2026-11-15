import { type Cell, isCellWalkable, type NavGrid } from './grid.js';

export interface CellPath {
  cells: Cell[];
  /** False when the goal was unreachable and `cells` ends at the nearest reachable cell. */
  reachedGoal: boolean;
}

/** Binary min-heap keyed on f-score. */
class Heap {
  private readonly items: number[] = [];
  constructor(private readonly f: Float64Array) {}
  get size(): number {
    return this.items.length;
  }
  push(n: number): void {
    const a = this.items;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pi = a[parent];
      const ci = a[i];
      if (
        pi === undefined ||
        ci === undefined ||
        (this.f[pi] ?? Infinity) <= (this.f[ci] ?? Infinity)
      )
        break;
      a[parent] = ci;
      a[i] = pi;
      i = parent;
    }
  }
  pop(): number | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last !== undefined) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        const fm = (k: number): number => {
          const idx = a[k];
          return idx === undefined ? Infinity : (this.f[idx] ?? Infinity);
        };
        if (l < a.length && fm(l) < fm(m)) m = l;
        if (r < a.length && fm(r) < fm(m)) m = r;
        if (m === i) break;
        const ai = a[i];
        const am = a[m];
        if (ai === undefined || am === undefined) break;
        a[i] = am;
        a[m] = ai;
        i = m;
      }
    }
    return top;
  }
}

const SQRT2 = Math.SQRT2;

/** Octile distance (admissible for 8-neighbour grids with unit/√2 costs). */
export const octile = (ax: number, ay: number, bx: number, by: number): number => {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return dx + dy + (SQRT2 - 2) * Math.min(dx, dy);
};

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/**
 * A* over the grid with 8-neighbour moves. Diagonal moves are allowed only
 * when both orthogonal neighbours are walkable (no corner cutting), so paths
 * never brush an obstacle corner. When the goal is unreachable the path ends
 * at the explored cell closest (octile) to the goal.
 */
export const findCellPath = (g: NavGrid, start: Cell, goal: Cell): CellPath | null => {
  if (!isCellWalkable(g, start.cx, start.cy)) return null;
  const n = g.cols * g.rows;
  const gScore = new Float64Array(n).fill(Infinity);
  const fScore = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const idx = (cx: number, cy: number): number => cy * g.cols + cx;
  const startI = idx(start.cx, start.cy);
  const goalI = idx(goal.cx, goal.cy);
  const goalWalkable = isCellWalkable(g, goal.cx, goal.cy);

  gScore[startI] = 0;
  fScore[startI] = octile(start.cx, start.cy, goal.cx, goal.cy);
  const open = new Heap(fScore);
  open.push(startI);

  let bestI = startI;
  let bestH = fScore[startI] ?? Infinity;

  while (open.size > 0) {
    const cur = open.pop();
    if (cur === undefined) break;
    if (closed[cur] === 1) continue;
    closed[cur] = 1;
    const cx = cur % g.cols;
    const cy = (cur - cx) / g.cols;
    const h = octile(cx, cy, goal.cx, goal.cy);
    if (h < bestH) {
      bestH = h;
      bestI = cur;
    }
    if (cur === goalI) break;

    const gc = gScore[cur] ?? Infinity;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isCellWalkable(g, nx, ny)) continue;
      if (
        dx !== 0 &&
        dy !== 0 &&
        !(isCellWalkable(g, cx + dx, cy) && isCellWalkable(g, cx, cy + dy))
      )
        continue;
      const ni = idx(nx, ny);
      if (closed[ni] === 1) continue;
      const tentative = gc + (dx !== 0 && dy !== 0 ? SQRT2 : 1);
      if (tentative < (gScore[ni] ?? Infinity)) {
        gScore[ni] = tentative;
        fScore[ni] = tentative + octile(nx, ny, goal.cx, goal.cy);
        parent[ni] = cur;
        open.push(ni);
      }
    }
  }

  const reachedGoal = goalWalkable && closed[goalI] === 1;
  const endI = reachedGoal ? goalI : bestI;
  const cells: Cell[] = [];
  for (let i = endI; i !== -1; i = parent[i] ?? -1) {
    const cx = i % g.cols;
    cells.push({ cx, cy: (i - cx) / g.cols });
  }
  cells.reverse();
  return { cells, reachedGoal };
};
