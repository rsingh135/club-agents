/**
 * Snapshot policy and world loading.
 *
 * - A snapshot is taken every {@link SNAPSHOT_EVERY_EVENTS} events or every
 *   {@link SNAPSHOT_EVERY_MS} (when anything changed), and on shutdown.
 * - The newest {@link SNAPSHOTS_KEEP} are kept.
 * - Events older than `oldestKeptSnapshot.seq - EVENT_RETENTION_BEHIND` and
 *   commands older than {@link COMMAND_RETENTION_MS} are deleted after each
 *   snapshot.
 * - Boot = latest snapshot + replay of everything after it.
 */
import { emptyWorld, replay, type World } from '@club-agents/protocol';

import type { HubDatabase } from './sqlite.js';

export const SNAPSHOT_EVERY_EVENTS = 2000;
export const SNAPSHOT_EVERY_MS = 60_000;
export const SNAPSHOTS_KEEP = 2;
export const EVENT_RETENTION_BEHIND = 50_000;
export const COMMAND_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Replay reads the log in pages of this many events. */
export const REPLAY_PAGE = 1000;

export interface SnapshotPolicyOptions {
  readonly everyEvents?: number;
  readonly everyMs?: number;
  readonly keep?: number;
  readonly eventRetentionBehind?: number;
  readonly commandRetentionMs?: number;
}

export interface SnapshotDecisionState {
  readonly lastSnapshotSeq: number;
  readonly lastSnapshotTs: number;
}

/** Pure: should a snapshot be taken now? */
export function shouldSnapshot(
  state: SnapshotDecisionState,
  headSeq: number,
  now: number,
  options: SnapshotPolicyOptions = {},
): boolean {
  const everyEvents = options.everyEvents ?? SNAPSHOT_EVERY_EVENTS;
  const everyMs = options.everyMs ?? SNAPSHOT_EVERY_MS;
  if (headSeq <= state.lastSnapshotSeq) return false;
  if (headSeq - state.lastSnapshotSeq >= everyEvents) return true;
  return now - state.lastSnapshotTs >= everyMs;
}

/** Latest snapshot + replay. Returns `emptyWorld()` for a fresh database. */
export function loadWorld(db: HubDatabase): World {
  const snapshot = db.latestSnapshot();
  let world = snapshot?.world ?? emptyWorld();
  let cursor = world.seq;
  for (;;) {
    const page = db.readEvents(cursor, REPLAY_PAGE);
    if (page.length === 0) break;
    world = replay(world, page);
    cursor = world.seq;
  }
  return world;
}

export class SnapshotManager {
  private readonly db: HubDatabase;
  private readonly options: Required<SnapshotPolicyOptions>;
  private lastSnapshotSeq: number;
  private lastSnapshotTs: number;

  constructor(db: HubDatabase, now: number, options: SnapshotPolicyOptions = {}) {
    this.db = db;
    this.options = {
      everyEvents: options.everyEvents ?? SNAPSHOT_EVERY_EVENTS,
      everyMs: options.everyMs ?? SNAPSHOT_EVERY_MS,
      keep: options.keep ?? SNAPSHOTS_KEEP,
      eventRetentionBehind: options.eventRetentionBehind ?? EVENT_RETENTION_BEHIND,
      commandRetentionMs: options.commandRetentionMs ?? COMMAND_RETENTION_MS,
    };
    const latest = db.latestSnapshot();
    this.lastSnapshotSeq = latest?.seq ?? 0;
    this.lastSnapshotTs = latest?.ts ?? now;
  }

  get state(): SnapshotDecisionState {
    return { lastSnapshotSeq: this.lastSnapshotSeq, lastSnapshotTs: this.lastSnapshotTs };
  }

  shouldSnapshot(headSeq: number, now: number): boolean {
    return shouldSnapshot(this.state, headSeq, now, this.options);
  }

  /** Snapshot `world` (at `world.seq`), prune old snapshots and apply retention. */
  take(world: World, now: number): void {
    this.db.transaction(() => {
      this.db.insertSnapshot(world.seq, now, world);
      const oldestKept = this.db.pruneSnapshots(this.options.keep) ?? world.seq;
      const cutoff = oldestKept - this.options.eventRetentionBehind;
      if (cutoff > 0) this.db.deleteEventsBefore(cutoff);
      this.db.pruneCommandsBefore(now - this.options.commandRetentionMs);
    });
    this.lastSnapshotSeq = world.seq;
    this.lastSnapshotTs = now;
  }

  /** Snapshot if the policy says so; returns whether one was taken. */
  maybeTake(world: World, now: number): boolean {
    if (!this.shouldSnapshot(world.seq, now)) return false;
    this.take(world, now);
    return true;
  }
}
