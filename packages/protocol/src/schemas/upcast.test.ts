import { describe, expect, it } from 'vitest';

import { buildScenario } from '../__fixtures__/scenario.js';
import { replay } from '../reducer/reduce.js';
import { SCHEMA_VERSION, emptyWorld } from '../world.js';
import { UnsupportedSchemaVersionError, upcastEvent, upcastWorld } from './upcast.js';

describe('upcast', () => {
  const events = buildScenario([1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233]);
  const world = replay(emptyWorld(), events);

  it('is the identity for the current version', () => {
    expect(upcastWorld(JSON.parse(JSON.stringify(world)))).toEqual(world);
    for (const event of events)
      expect(upcastEvent(JSON.parse(JSON.stringify(event)), SCHEMA_VERSION)).toEqual(event);
  });

  it('rejects newer or nonsensical versions with a typed error', () => {
    expect(() => upcastWorld({ ...world, schemaVersion: SCHEMA_VERSION + 1 })).toThrow(
      UnsupportedSchemaVersionError,
    );
    expect(() => upcastWorld({ ...world, schemaVersion: 0 })).toThrow();
    expect(() => upcastEvent(events[0], 0)).toThrow(UnsupportedSchemaVersionError);
    expect(() => upcastEvent(events[0], SCHEMA_VERSION + 1)).toThrow(UnsupportedSchemaVersionError);
  });

  it('still validates the payload', () => {
    expect(() => upcastWorld({ schemaVersion: 1, seq: 'x' })).toThrow();
    expect(() => upcastEvent({ seq: 1 }, 1)).toThrow();
    expect(() => upcastWorld(null)).toThrow();
  });
});
