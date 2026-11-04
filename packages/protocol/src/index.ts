/**
 * @club-agents/protocol
 *
 * Shared, dependency-free (zod + ulid only) contract between the hub and the
 * browser: domain schemas, HubEvent / HubCommand / frame schemas, and the pure
 * `reduce(world, event)` reducer. See docs/PLAN.md "Domain model" and
 * "Wire protocol".
 *
 * Scaffold placeholder: the protocol agent replaces this file.
 */

/** Bumped whenever the hub <-> browser wire protocol changes incompatibly. */
export const PROTOCOL_VERSION = 1 as const;

/** Version of the persisted `World` shape; used by `schemas/upcast.ts`. */
export const WORLD_SCHEMA_VERSION = 1 as const;
