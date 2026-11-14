import type { AnimName } from './anims.js';

import type { Point } from './geometry.js';
import type { Entity, Facing } from './SimState.js';

export const WALK_SPEED = 110;
export const WANDER_SPEED = 60;
export const WANDER_RADIUS = 60;
export const WANDER_PAUSE_MS: readonly [number, number] = [2500, 6000];
const ARRIVE_EPS = 0.5;

export interface MoveResult {
  moved: boolean;
  /** Reached the end of the path during this step. */
  arrived: boolean;
}

/** Four-direction facing from a movement vector; horizontal wins ties. */
export const facingFor = (dx: number, dy: number, current: Facing): Facing => {
  if (dx === 0 && dy === 0) return current;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
};

/** Horizontal flip for side-facing frames (sheets face RIGHT). */
export const scaleXFor = (facing: Facing): 1 | -1 => (facing === 'left' ? -1 : 1);

export const walkAnimFor = (facing: Facing): AnimName =>
  facing === 'down' ? 'walk_down' : facing === 'up' ? 'walk_up' : 'walk_side';

export const idleAnimFor = (facing: Facing): AnimName =>
  facing === 'down' ? 'idle_down' : facing === 'up' ? 'idle_up' : 'idle_side';

/** Resolves the rendered animation from motion + pose. */
export const resolveAnim = (e: Pick<Entity, 'path' | 'poseAnim' | 'facing'>): AnimName => {
  if (e.path.length > 0) return walkAnimFor(e.facing);
  if (e.poseAnim === 'idle_down') return idleAnimFor(e.facing);
  return e.poseAnim;
};

/** Advances along `path` at `speed` px/s. Consumes waypoints; sets facing. */
export const stepMover = (e: Entity, dtMs: number): MoveResult => {
  let remaining = (e.speed * dtMs) / 1000;
  let moved = false;
  while (remaining > 0 && e.path.length > 0) {
    const wp = e.path[0];
    if (!wp) break;
    const dx = wp.x - e.x;
    const dy = wp.y - e.y;
    const d = Math.hypot(dx, dy);
    if (d <= ARRIVE_EPS || d <= remaining) {
      e.x = wp.x;
      e.y = wp.y;
      remaining -= d;
      e.path.shift();
      if (d > 0) e.facing = facingFor(dx, dy, e.facing);
      moved = true;
      continue;
    }
    e.x += (dx / d) * remaining;
    e.y += (dy / d) * remaining;
    e.facing = facingFor(dx, dy, e.facing);
    remaining = 0;
    moved = true;
  }
  const arrived = moved && e.path.length === 0;
  e.anim = resolveAnim(e);
  return { moved, arrived };
};

/** Direct velocity control (keyboard). Returns the proposed next position. */
export const steer = (e: Entity, dir: Point, dtMs: number): Point => {
  const len = Math.hypot(dir.x, dir.y);
  if (len === 0) return { x: e.x, y: e.y };
  const step = (e.speed * dtMs) / 1000;
  return { x: e.x + (dir.x / len) * step, y: e.y + (dir.y / len) * step };
};

/** Picks the next wander destination around `home` within WANDER_RADIUS. */
export const pickWanderTarget = (e: Entity, home: Point): Point => {
  const a = e.rng.range(0, Math.PI * 2);
  const r = e.rng.range(WANDER_RADIUS * 0.3, WANDER_RADIUS);
  return { x: home.x + Math.cos(a) * r, y: home.y + Math.sin(a) * r };
};

/**
 * Idle penguins keep out of this box around each other: a nameplate is about
 * as wide as `x`, and a body plus its nameplate as tall as `y`. Matches the
 * map's `SLOT_GAP`.
 */
export const PERSONAL_SPACE = { x: 72, y: 84 } as const;
const WANDER_TRIES = 8;

/**
 * Like `pickWanderTarget`, but skips spots inside the `PERSONAL_SPACE` box of any
 * point in `occupied` (other penguins and where they are heading) or not
 * walkable. `null` means stay put this time.
 */
export const pickClearWanderTarget = (
  e: Entity,
  home: Point,
  occupied: readonly Point[],
  isWalkable: (p: Point) => boolean,
): Point | null => {
  for (let i = 0; i < WANDER_TRIES; i += 1) {
    const candidate = pickWanderTarget(e, home);
    if (!isWalkable(candidate)) continue;
    const crowded = occupied.some(
      (p) =>
        Math.abs(p.x - candidate.x) < PERSONAL_SPACE.x &&
        Math.abs(p.y - candidate.y) < PERSONAL_SPACE.y,
    );
    if (!crowded) return candidate;
  }
  return null;
};

export const nextWanderDelay = (e: Entity): number =>
  e.rng.range(WANDER_PAUSE_MS[0], WANDER_PAUSE_MS[1]);
