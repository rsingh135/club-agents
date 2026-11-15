/**
 * `EventStore`: the single writer of the event log. Stamps `seq`/`ts` on
 * un-sequenced inputs and appends them atomically. Everything that becomes a
 * `HubEvent` passes through {@link EventStore.append}, so seq assignment is
 * race-free by construction (node:sqlite is synchronous; there is no await
 * between stamping and inserting).
 */
import {
  sequenceEvent,
  type AgentId,
  type HubEvent,
  type HubEventInput,
} from '@club-agents/protocol';

import type { HubDatabase } from '../persistence/sqlite.js';

export class EventStore {
  private readonly db: HubDatabase;
  private readonly now: () => number;
  private headSeq: number;

  constructor(db: HubDatabase, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    this.headSeq = db.headSeq();
  }

  get head(): number {
    return this.headSeq;
  }

  /** Smallest seq still in the log, or `null` when the log is empty. */
  minSeq(): number | null {
    return this.db.minSeq();
  }

  /**
   * Stamp and persist `inputs` in one transaction; returns the stored events
   * in order. `inTransaction` runs after the inserts, inside the same
   * transaction: whatever it writes commits (or rolls back) together with the
   * events, and a throw from it aborts the append.
   */
  append(
    inputs: readonly HubEventInput[],
    inTransaction?: (events: readonly HubEvent[]) => void,
  ): HubEvent[] {
    if (inputs.length === 0) return [];
    const ts = this.now();
    const events = inputs.map((input, i) => sequenceEvent(input, this.headSeq + 1 + i, ts));
    this.db.transaction(() => {
      for (const event of events) this.db.insertEvent(event);
      inTransaction?.(events);
    });
    this.headSeq += events.length;
    return events;
  }

  /** Events with `seq > afterSeq`, ascending, at most `limit`. */
  read(afterSeq: number, limit: number): HubEvent[] {
    return this.db.readEvents(afterSeq, limit);
  }

  /**
   * Catch-up delta for a client that has applied `afterSeq`: the next (at
   * most `limit`) events, or `null` when they cannot be served contiguously
   * (older than the retained window, or a hole left by `agent.remove`), in
   * which case the caller sends a snapshot instead.
   */
  readDelta(afterSeq: number, limit: number): HubEvent[] | null {
    if (afterSeq > this.headSeq) return null;
    if (afterSeq === this.headSeq) return [];
    const min = this.db.minSeq();
    if (min === null || afterSeq + 1 < min) return null;
    const events = this.db.readEvents(afterSeq, limit);
    for (const [i, event] of events.entries()) {
      if (event.seq !== afterSeq + 1 + i) return null;
    }
    const last = events.at(-1);
    if (events.length < limit && last !== undefined && last.seq !== this.headSeq) return null;
    if (events.length === 0) return null;
    return events;
  }

  /** `agent.remove` privacy: delete the agent's events before `beforeSeq`. */
  deleteAgentEvents(agentId: AgentId, beforeSeq: number): number {
    return this.db.deleteEventsForAgent(agentId, beforeSeq);
  }
}
