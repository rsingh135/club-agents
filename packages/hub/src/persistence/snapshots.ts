/**
 * Snapshot policy and world loading.
 *
 * - A snapshot is taken every {@link SNAPSHOT_EVERY_EVENTS} events or every
 *   {@link SNAPSHOT_EVERY_MS} (when anything changed), and on shutdown.
 * - The newest {@link SNAPSHOTS_KEEP} are kept.
 * - Events older than `oldestKeptSnapshot.seq - EVENT_RETENTION_BEHIND` and
 *   commands older than {@link COMMAND_RETENTION_MS} are deleted after each
 *   snapshot.
 * - Boot = latest snapshot + replay of everything after it. A hole in the
 *   log after the snapshot (only possible from a database written by an older
 *   hub, or edited by hand) is bridged and reported instead of making the
 *   database unbootable.
 */
import { emptyWorld, reduce, type World } from '@club-agents/protocol';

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

export interface SeqGap {
  /** The seq the replay expected next. */
  readonly expected: number;
  /** The seq it found instead (`> expected`). */
  readonly actual: number;
}

export interface LoadWorldOptions {
  /** Called for every hole bridged during replay. */
  readonly onGap?: (gap: SeqGap) => void;
}

/**
 * Latest snapshot + replay. Returns `emptyWorld()` for a fresh database.
 * Never throws `SeqGapError`: events missing from the log are skipped (they
 * are gone either way) and reported through `onGap`, so the hub still boots.
 */
export function loadWorld(db: HubDatabase, options: LoadWorldOptions = {}): World {
  const snapshot = db.latestSnapshot();
  let world = snapshot?.world ?? emptyWorld();
  for (;;) {
    const page = db.readEvents(world.seq, REPLAY_PAGE);
    if (page.length === 0) break;
    for (const event of page) {
      const expected = world.seq + 1;
      if (event.seq !== expected) {
        options.onGap?.({ expected, actual: event.seq });
        world = { ...world, seq: event.seq - 1 };
      }
      world = reduce(world, event);
    }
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

  /**
   * Snapshot `world` (at `world.seq`), prune old snapshots and apply retention.
   * `keep` overrides how many snapshots survive (1 after `agent.remove`, so no
   * retained snapshot still contains the removed agent).
   */
  take(world: World, now: number, options: { readonly keep?: number } = {}): void {
    this.db.transaction(() => {
      this.write(world, now, options.keep);
    });
    this.noteTaken(world.seq, now);
  }

  /**
   * The database side of {@link take}, for callers that snapshot inside their
   * own transaction; they call {@link noteTaken} once it has committed.
   */
  write(world: World, now: number, keep: number = this.options.keep): void {
    this.db.transaction(() => {
      this.db.insertSnapshot(world.seq, now, world);
      const oldestKept = this.db.pruneSnapshots(Math.max(1, keep)) ?? world.seq;
      const cutoff = oldestKept - this.options.eventRetentionBehind;
      if (cutoff > 0) this.db.deleteEventsBefore(cutoff);
      this.db.pruneCommandsBefore(now - this.options.commandRetentionMs);
    });
  }

  noteTaken(seq: number, now: number): void {
    this.lastSnapshotSeq = seq;
    this.lastSnapshotTs = now;
  }

  /** Snapshot if the policy says so; returns whether one was taken. */
  maybeTake(world: World, now: number): boolean {
    if (!this.shouldSnapshot(world.seq, now)) return false;
    this.take(world, now);
    return true;
  }
}
