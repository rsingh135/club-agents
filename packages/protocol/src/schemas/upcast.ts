/**
 * Forward-only migration of persisted shapes (`World` snapshots and stored
 * `HubEvent` payloads) to the current `SCHEMA_VERSION`. v1 has no upcasts; the
 * scaffold documents where they go.
 */
import { z } from 'zod';

import { SCHEMA_VERSION } from '../world.js';
import { HubEventSchema, type HubEvent } from './events.js';
import { WorldSchema, type World } from './world.js';

export type Upcaster = (raw: Record<string, unknown>) => Record<string, unknown>;

export class UnsupportedSchemaVersionError extends Error {
  readonly version: number;
  constructor(version: number) {
    super(`schema version ${version} is not supported (current ${SCHEMA_VERSION})`);
    this.name = 'UnsupportedSchemaVersionError';
    this.version = version;
  }
}

/** `WORLD_UPCASTS[n]` migrates a world from version `n` to `n + 1`. */
export const WORLD_UPCASTS: Readonly<Record<number, Upcaster>> = {};
/** `EVENT_UPCASTS[n]` migrates a stored event from version `n` to `n + 1`. */
export const EVENT_UPCASTS: Readonly<Record<number, Upcaster>> = {};

function run(
  raw: unknown,
  fromVersion: number,
  table: Readonly<Record<number, Upcaster>>,
): Record<string, unknown> {
  if (fromVersion > SCHEMA_VERSION || fromVersion < 1)
    throw new UnsupportedSchemaVersionError(fromVersion);
  let current = z.record(z.string(), z.unknown()).parse(raw);
  for (let v = fromVersion; v < SCHEMA_VERSION; v += 1) {
    const step = table[v];
    if (!step) throw new UnsupportedSchemaVersionError(v);
    current = step(current);
  }
  return current;
}

/** Parse a persisted world of any supported version into the current shape. Throws on invalid input. */
export function upcastWorld(raw: unknown): World {
  const head = z.looseObject({ schemaVersion: z.int().min(1) }).parse(raw);
  return WorldSchema.parse({
    ...run(head, head.schemaVersion, WORLD_UPCASTS),
    schemaVersion: SCHEMA_VERSION,
  });
}

/** Parse a stored event written under `fromVersion`. Throws on invalid input. */
export function upcastEvent(raw: unknown, fromVersion: number): HubEvent {
  return HubEventSchema.parse(run(raw, fromVersion, EVENT_UPCASTS));
}
