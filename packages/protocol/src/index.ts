/**
 * @club-agents/protocol
 *
 * Shared, dependency-light (zod + ulid only) contract between the hub and the
 * browser: domain schemas, HubEvent / HubCommand / frame schemas, the pure
 * `reduce(world, event)` reducer and the derived selectors. See docs/DESIGN.md
 * "Domain model" and "Wire protocol", and this package's README for the event
 * taxonomy.
 */
export * from './ids.js';
export * from './limits.js';
export * from './world.js';
export * from './selectors.js';
export * from './schemas/world.js';
export * from './schemas/events.js';
export * from './schemas/commands.js';
export * from './schemas/frames.js';
export * from './schemas/upcast.js';
export * from './reducer/reduce.js';
export * from './reducer/transitions.js';
