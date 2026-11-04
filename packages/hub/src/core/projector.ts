/**
 * `Projector`: the hub's live `World`, maintained by folding committed events
 * through the shared protocol reducer. Optionally asserts invariants after
 * every batch (debug builds / tests).
 */
import {
  checkInvariants,
  reduce,
  WORLD_BOUNDS,
  type HubEvent,
  type World,
  type WorldBounds,
} from '@club-agents/protocol';

import type { Logger } from '../log.js';

export interface ProjectorOptions {
  readonly bounds?: WorldBounds;
  /** Run `checkInvariants` after each batch and log violations. */
  readonly checkInvariants?: boolean;
  readonly logger?: Logger;
}

export class Projector {
  private current: World;
  private readonly bounds: WorldBounds;
  private readonly verify: boolean;
  private readonly logger: Logger | undefined;

  constructor(initial: World, options: ProjectorOptions = {}) {
    this.current = initial;
    this.bounds = options.bounds ?? WORLD_BOUNDS;
    this.verify = options.checkInvariants ?? false;
    this.logger = options.logger;
  }

  get world(): World {
    return this.current;
  }

  /** Fold `events` (contiguous, `seq === world.seq + 1`). Throws `SeqGapError` on a gap. */
  apply(events: readonly HubEvent[]): World {
    let next = this.current;
    for (const event of events) next = reduce(next, event, { bounds: this.bounds });
    this.current = next;
    if (this.verify) {
      const problems = checkInvariants(next, this.bounds);
      if (problems.length > 0) {
        this.logger?.error({ seq: next.seq, problems }, 'world invariants violated');
      }
    }
    return next;
  }

  reset(world: World): void {
    this.current = world;
  }
}
