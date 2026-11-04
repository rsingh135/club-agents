import type { AnimName } from '../../assets/skins/contract.js';
import type { ZoneId } from '../maps/types.js';

import type { Point } from './geometry.js';
import type { Rng } from './rng.js';

export type Facing = 'down' | 'up' | 'left' | 'right';

/** High-level thing a penguin is doing; drives the state machine in Game. */
export type Behaviour = 'arrive' | 'idle' | 'work' | 'permission' | 'slumped' | 'ghost' | 'depart';

/** Where an entity is heading. `player` = near the human avatar (permission). */
export type EntityZone = ZoneId | 'player';

export interface Ride {
  phase: 'in' | 'out';
  from: Point;
  to: Point;
  startedAt: number;
  durationMs: number;
}

export interface Entity {
  id: string;
  kind: 'agent' | 'player';
  x: number;
  y: number;
  facing: Facing;
  /** px/s while following `path`. */
  speed: number;
  path: Point[];
  /** Last requested destination (path recomputed only when this changes). */
  target: Point | null;
  /** Animation to show while stationary. */
  poseAnim: AnimName;
  /** Animation currently resolved for rendering (walk_* while moving). */
  anim: AnimName;
  zone: EntityZone | null;
  behaviour: Behaviour;
  alpha: number;
  ride: Ride | null;
  /** When set, the entity has left the world and its view must be dropped. */
  removed: boolean;
  wanderAllowed: boolean;
  wanderHome: Point | null;
  nextWanderAt: number;
  rng: Rng;
  displayName: string;
  kindId: string;
  color: number;
}

export interface FxEvent {
  kind: 'smoke' | 'splash' | 'delete';
  x: number;
  y: number;
}

export interface SimState {
  /** Simulation clock in ms; advances with the (speed-scaled) ticker, never wall time. */
  now: number;
  entities: Map<string, Entity>;
  player: Entity;
  /** Agents that boarded the boat and left; not re-created while still stopped. */
  departed: Set<string>;
  fx: FxEvent[];
}

export const PLAYER_ID = 'player';

export const createEntity = (
  init: Pick<Entity, 'id' | 'kind' | 'x' | 'y' | 'rng' | 'displayName' | 'kindId' | 'color'>,
): Entity => ({
  ...init,
  facing: 'down',
  speed: 110,
  path: [],
  target: null,
  poseAnim: 'idle_down',
  anim: 'idle_down',
  zone: null,
  behaviour: 'idle',
  alpha: 1,
  ride: null,
  removed: false,
  wanderAllowed: false,
  wanderHome: null,
  nextWanderAt: 0,
});
