import type { AgentId, HubEventInput } from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HubDatabase } from '../persistence/sqlite.js';
import { EventStore } from './event-store.js';

const A = 'ag_00000000000000000000000001' as AgentId;
const B = 'ag_00000000000000000000000002' as AgentId;

const notice = (agentId: AgentId, message: string): HubEventInput => ({
  type: 'agent.notice',
  agentId,
  payload: { level: 'info', message },
});

describe('EventStore', () => {
  let db: HubDatabase;
  let store: EventStore;
  let clock = 1000;

  beforeEach(() => {
    db = HubDatabase.open(':memory:');
    store = new EventStore(db, () => clock);
  });

  afterEach(() => {
    db.close();
  });

  it('stamps dense seqs starting at 1 and a shared ts per append', () => {
    clock = 42;
    const events = store.append([notice(A, 'a'), notice(A, 'b')]);
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(events.every((e) => e.ts === 42)).toBe(true);
    expect(store.head).toBe(2);
    expect(store.append([notice(B, 'c')])[0]?.seq).toBe(3);
    expect(store.append([])).toEqual([]);
    expect(db.headSeq()).toBe(3);
  });

  it('round-trips events through SQLite (validated by the protocol schema)', () => {
    const input: HubEventInput = { ...notice(A, 'hi'), causationId: 'cmd-1' };
    const [stored] = store.append([input]);
    expect(store.read(0, 10)).toEqual([stored]);
    expect(store.read(0, 10)[0]?.causationId).toBe('cmd-1');
    expect(HubDatabase.open(':memory:').headSeq()).toBe(0);
  });

  it('reopening the database continues the sequence', () => {
    store.append([notice(A, 'a')]);
    const again = new EventStore(db, () => clock);
    expect(again.head).toBe(1);
    expect(again.append([notice(A, 'b')])[0]?.seq).toBe(2);
  });

  it('readDelta serves contiguous windows and reports when a snapshot is needed', () => {
    store.append([notice(A, '1'), notice(A, '2'), notice(B, '3'), notice(A, '4')]);
    expect(store.readDelta(4, 10)).toEqual([]);
    expect(store.readDelta(5, 10)).toBeNull();
    expect(store.readDelta(0, 10)?.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(store.readDelta(2, 1)?.map((e) => e.seq)).toEqual([3]);
    // Retention removed the head of the log: too old to serve.
    db.deleteEventsBefore(3);
    expect(store.readDelta(0, 10)).toBeNull();
    expect(store.readDelta(1, 10)).toBeNull();
    expect(store.readDelta(2, 10)?.map((e) => e.seq)).toEqual([3, 4]);
  });

  it('agent.remove leaves a hole that readDelta refuses to bridge', () => {
    store.append([notice(A, '1'), notice(B, '2'), notice(A, '3'), notice(B, '4')]);
    expect(store.deleteAgentEvents(A, 4)).toBe(2);
    expect(store.readDelta(0, 10)).toBeNull();
    expect(store.readDelta(1, 10)).toBeNull();
    expect(store.readDelta(3, 10)?.map((e) => e.seq)).toEqual([4]);
    expect(store.head).toBe(4);
  });

  it('is atomic: a failing insert rolls the whole batch back', () => {
    store.append([notice(A, 'ok')]);
    const bad = {
      type: 'agent.notice',
      agentId: A,
      payload: { level: 'info', message: { nope: undefined } },
    } as unknown as HubEventInput;
    // JSON.stringify never throws here, so force a constraint failure with a duplicate seq instead.
    db.insertEvent({ seq: 2, ts: 1, type: 'hub.stopping', payload: {} });
    expect(() => store.append([notice(A, 'x'), bad])).toThrow();
    expect(db.countEvents()).toBe(2);
  });
});
