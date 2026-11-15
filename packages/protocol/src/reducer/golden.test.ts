import { describe, expect, it } from 'vitest';

import crashRevive from '../__fixtures__/golden/crash-and-revive.json' with { type: 'json' };
import happyTurn from '../__fixtures__/golden/happy-turn.json' with { type: 'json' };
import { HubEventSchema } from '../schemas/events.js';
import { WorldSchema } from '../schemas/world.js';
import { checkInvariants, emptyWorld } from '../world.js';
import { replay } from './reduce.js';

const fixtures = [
  ['happy-turn', happyTurn],
  ['crash-and-revive', crashRevive],
] as const;

describe('golden fixtures', () => {
  for (const [name, fixture] of fixtures) {
    it(`${name}: folding the event log yields the recorded world`, () => {
      const events = HubEventSchema.array().parse(fixture.events);
      const expected = WorldSchema.parse(fixture.world);
      const world = replay(emptyWorld(), events);
      expect(checkInvariants(world)).toEqual([]);
      expect(world).toEqual(expected);
    });
  }
});
