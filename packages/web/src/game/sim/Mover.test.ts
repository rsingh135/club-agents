import { describe, expect, it } from 'vitest';

import { createRng } from './rng.js';
import {
  facingFor,
  idleAnimFor,
  resolveAnim,
  scaleXFor,
  steer,
  stepMover,
  walkAnimFor,
} from './Mover.js';
import { createEntity, type Entity } from './SimState.js';

const entity = (x = 0, y = 0): Entity =>
  createEntity({
    id: 'e',
    kind: 'agent',
    x,
    y,
    rng: createRng(1),
    displayName: 'E',
    kindId: 'k',
    color: 0,
  });

describe('facing', () => {
  it('picks the dominant axis, horizontal on ties', () => {
    expect(facingFor(1, 0, 'down')).toBe('right');
    expect(facingFor(-3, 2, 'down')).toBe('left');
    expect(facingFor(1, 5, 'down')).toBe('down');
    expect(facingFor(0, -1, 'down')).toBe('up');
    expect(facingFor(2, 2, 'down')).toBe('right');
    expect(facingFor(0, 0, 'up')).toBe('up');
  });

  it('flips side frames only when facing left', () => {
    expect(scaleXFor('left')).toBe(-1);
    expect(scaleXFor('right')).toBe(1);
    expect(scaleXFor('down')).toBe(1);
  });

  it('maps facing to the sheet animation', () => {
    expect(walkAnimFor('left')).toBe('walk_side');
    expect(idleAnimFor('up')).toBe('idle_up');
  });
});

describe('stepMover', () => {
  it('moves at speed and faces the direction of travel', () => {
    const e = entity();
    e.path = [{ x: 220, y: 0 }];
    const r = stepMover(e, 1000);
    expect(e.x).toBeCloseTo(110);
    expect(e.facing).toBe('right');
    expect(e.anim).toBe('walk_side');
    expect(r).toEqual({ moved: true, arrived: false });
  });

  it('arrives exactly on the final waypoint and never overshoots across corners', () => {
    const e = entity();
    e.path = [
      { x: 50, y: 0 },
      { x: 50, y: 50 },
    ];
    const r = stepMover(e, 2000); // 220px of travel available, 100 needed
    expect(e.x).toBe(50);
    expect(e.y).toBe(50);
    expect(e.path).toEqual([]);
    expect(e.facing).toBe('down');
    expect(r.arrived).toBe(true);
    expect(e.anim).toBe('idle_down');
  });

  it('keeps the pose animation when stationary and resolves idle by facing', () => {
    const e = entity();
    e.facing = 'left';
    expect(resolveAnim(e)).toBe('idle_side');
    e.poseAnim = 'reading';
    expect(resolveAnim(e)).toBe('reading');
    e.path = [{ x: 1, y: 0 }];
    expect(resolveAnim(e)).toBe('walk_side');
  });

  it('does nothing without a path', () => {
    const e = entity(3, 4);
    expect(stepMover(e, 500)).toEqual({ moved: false, arrived: false });
    expect([e.x, e.y]).toEqual([3, 4]);
  });
});

describe('steer', () => {
  it('normalises the direction and scales by speed', () => {
    const e = entity();
    const p = steer(e, { x: 1, y: 1 }, 1000);
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(110);
    expect(steer(e, { x: 0, y: 0 }, 1000)).toEqual({ x: 0, y: 0 });
  });
});
