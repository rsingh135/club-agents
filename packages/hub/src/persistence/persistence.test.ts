import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  emptyWorld,
  reduce,
  SCHEMA_VERSION,
  sequenceEvent,
  type AgentId,
  type HubEvent,
  type HubEventInput,
  type World,
} from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATIONS } from './migrations.js';
import { COMMAND_RETENTION_MS, loadWorld, shouldSnapshot, SnapshotManager } from './snapshots.js';
import { HubDatabase } from './sqlite.js';

const A = 'ag_00000000000000000000000001' as AgentId;

function spawnInputs(n: number): HubEventInput[] {
  const out: HubEventInput[] = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ type: 'agent.notice', agentId: A, payload: { level: 'info', message: `n${i}` } });
  }
  return out;
}

function stamp(
  world: World,
  inputs: HubEventInput[],
  ts = 1,
): { world: World; events: HubEvent[] } {
  const events: HubEvent[] = [];
  let next = world;
  for (const input of inputs) {
    const event = sequenceEvent(input, next.seq + 1, ts);
    next = reduce(next, event);
    events.push(event);
  }
  return { world: next, events };
}

const spawned: HubEventInput = {
  type: 'agent.spawned',
  agentId: A,
  payload: {
    kindId: 'test-agent' as never,
    adapter: 'acp',
    displayName: 'Pebble',
    appearance: { color: 1, seed: 2 },
    cwd: '/tmp',
  },
};

describe('migrations + HubDatabase', () => {
  let db: HubDatabase;

  beforeEach(() => {
    db = HubDatabase.open(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('applies every migration and records the protocol schema version', () => {
    expect(db.raw('PRAGMA user_version')).toEqual([{ user_version: MIGRATIONS.length }]);
    expect(db.schemaVersion()).toBe(SCHEMA_VERSION);
    const tables = (
      db.raw("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name") as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    expect(tables).toEqual(['agent_runtime', 'commands', 'events', 'meta', 'snapshots']);
  });

  it('mints a stable hubId once', () => {
    const id = db.hubId(() => 'hub-1');
    expect(id).toBe('hub-1');
    expect(db.hubId(() => 'hub-2')).toBe('hub-1');
  });

  it('stores and prunes commands', () => {
    db.putCommand('c1', 10, { type: 'ack', result: {} });
    db.putCommand('c2', 20, { type: 'err', code: 'internal', message: 'x' });
    expect(db.getCommand('c1')).toEqual({
      commandId: 'c1',
      ts: 10,
      result: { type: 'ack', result: {} },
    });
    expect(db.getCommand('nope')).toBeNull();
    expect(db.pruneCommandsBefore(15)).toBe(1);
    expect(db.getCommand('c1')).toBeNull();
    expect(db.getCommand('c2')).not.toBeNull();
  });

  it('upserts and lists agent_runtime rows', () => {
    db.upsertAgentRuntime({
      agentId: A,
      adapter: 'acp',
      kindId: 'k',
      cwd: '/',
      sessionId: null,
      lastStatus: 'starting',
      updatedAt: 1,
    });
    db.upsertAgentRuntime({
      agentId: A,
      adapter: 'acp',
      kindId: 'k',
      cwd: '/',
      sessionId: 's1',
      lastStatus: 'idle',
      updatedAt: 2,
    });
    expect(db.listAgentRuntime()).toEqual([
      {
        agentId: A,
        adapter: 'acp',
        kindId: 'k',
        cwd: '/',
        sessionId: 's1',
        lastStatus: 'idle',
        updatedAt: 2,
      },
    ]);
    db.deleteAgentRuntime(A);
    expect(db.listAgentRuntime()).toEqual([]);
  });

  it('nested transactions roll back to their savepoint', () => {
    db.transaction(() => {
      db.setMeta('a', '1');
      expect(() =>
        db.transaction(() => {
          db.setMeta('b', '2');
          throw new Error('boom');
        }),
      ).toThrow('boom');
    });
    expect(db.getMeta('a')).toBe('1');
    expect(db.getMeta('b')).toBeNull();
  });

  it('a failing COMMIT surfaces the real error and leaves the connection usable', () => {
    // A deferred foreign key makes COMMIT itself fail (like SQLITE_FULL / BUSY would).
    db.raw('CREATE TABLE parent (id INTEGER PRIMARY KEY)');
    db.raw('CREATE TABLE child (pid INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)');
    expect(() => {
      db.transaction(() => {
        db.setMeta('lost', '1');
        db.raw('INSERT INTO child VALUES (42)');
      });
    }).toThrow('FOREIGN KEY constraint failed');
    expect(db.inTransaction).toBe(false);
    expect(db.getMeta('lost')).toBeNull();
    // The next transaction (nested too) works normally.
    db.transaction(() => {
      db.setMeta('k', 'v');
      db.transaction(() => {
        db.setMeta('k2', 'v2');
      });
    });
    expect(db.getMeta('k')).toBe('v');
    expect(db.getMeta('k2')).toBe('v2');
    expect(db.inTransaction).toBe(false);
  });

  it('a constraint failure inside a nested transaction only undoes its savepoint', () => {
    db.raw('CREATE TABLE parent (id INTEGER PRIMARY KEY)');
    db.raw('CREATE TABLE child (pid INTEGER REFERENCES parent(id))');
    db.transaction(() => {
      db.setMeta('outer', '1');
      expect(() => {
        db.transaction(() => {
          db.raw('INSERT INTO child VALUES (42)');
        });
      }).toThrow('FOREIGN KEY');
    });
    expect(db.getMeta('outer')).toBe('1');
    expect(db.inTransaction).toBe(false);
  });
});

describe('file database permissions', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-db-'));
    chmodSync(dir, 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the db 0600 inside a 0700 directory and enables WAL', () => {
    const path = join(dir, 'nested', 'hub.db');
    const db = HubDatabase.open(path);
    expect(db.raw('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'nested')).mode & 0o777).toBe(0o700);
    db.close();
    // Reopen: schema already current, data intact.
    const again = HubDatabase.open(path);
    expect(again.schemaVersion()).toBe(SCHEMA_VERSION);
    again.close();
  });
});

describe('snapshot policy', () => {
  it('shouldSnapshot: by event count or by age, never when nothing changed', () => {
    const state = { lastSnapshotSeq: 10, lastSnapshotTs: 1000 };
    expect(shouldSnapshot(state, 10, 1000 + 999_999)).toBe(false);
    expect(shouldSnapshot(state, 11, 1000)).toBe(false);
    expect(shouldSnapshot(state, 2010, 1000)).toBe(true);
    expect(shouldSnapshot(state, 11, 1000 + 60_000)).toBe(true);
    expect(shouldSnapshot(state, 11, 1000 + 59_999)).toBe(false);
    expect(shouldSnapshot(state, 15, 1000, { everyEvents: 5 })).toBe(true);
  });
});

describe('SnapshotManager + loadWorld', () => {
  let db: HubDatabase;

  beforeEach(() => {
    db = HubDatabase.open(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('boot = latest snapshot + replay, equivalent to a full fold', () => {
    const { world: w1, events: e1 } = stamp(emptyWorld(), [spawned, ...spawnInputs(3)]);
    for (const e of e1) db.insertEvent(e);
    const snapshots = new SnapshotManager(db, 0, { everyEvents: 2 });
    expect(snapshots.maybeTake(w1, 5)).toBe(true);
    expect(db.latestSnapshot()?.seq).toBe(4);

    const { world: w2, events: e2 } = stamp(w1, spawnInputs(2));
    for (const e of e2) db.insertEvent(e);
    expect(loadWorld(db)).toEqual(w2);
    expect(loadWorld(db).agents[A]?.displayName).toBe('Pebble');
  });

  it('keeps 2 snapshots, applies event + command retention', () => {
    const everything = stamp(emptyWorld(), spawnInputs(30));
    for (const e of everything.events) db.insertEvent(e);
    db.putCommand('old', 0, {});
    db.putCommand('fresh', 10_000, {});
    const manager = new SnapshotManager(db, 0, {
      keep: 2,
      eventRetentionBehind: 5,
      commandRetentionMs: 1000,
    });
    const at = (seq: number): World => ({ ...everything.world, seq });
    manager.take(at(10), 10_000);
    manager.take(at(20), 10_001);
    manager.take(at(30), 10_002);
    expect(
      (db.raw('SELECT seq FROM snapshots ORDER BY seq') as Array<{ seq: number }>).map(
        (r) => r.seq,
      ),
    ).toEqual([20, 30]);
    // oldest kept = 20 → events before 15 deleted
    expect(db.minSeq()).toBe(15);
    expect(db.getCommand('old')).toBeNull();
    expect(db.getCommand('fresh')).not.toBeNull();
    expect(COMMAND_RETENTION_MS).toBe(7 * 24 * 3600 * 1000);
  });

  it('loadWorld bridges a hole after the latest snapshot instead of throwing', () => {
    const { world: w1, events: e1 } = stamp(emptyWorld(), [spawned, ...spawnInputs(1)]);
    for (const e of e1) db.insertEvent(e);
    const { events: e2 } = stamp(w1, spawnInputs(4));
    // Lose seq 3..5 (e.g. a crash in an older hub mid agent.remove), keep 6.
    db.insertEvent(e2[3]!);
    const gaps: unknown[] = [];
    const world = loadWorld(db, { onGap: (gap) => gaps.push(gap) });
    expect(world.seq).toBe(6);
    expect(world.agents[A]?.displayName).toBe('Pebble');
    expect(gaps).toEqual([{ expected: 3, actual: 6 }]);
  });

  it('take({ keep: 1 }) prunes every older snapshot', () => {
    const everything = stamp(emptyWorld(), spawnInputs(10));
    const manager = new SnapshotManager(db, 0, { keep: 2 });
    manager.take({ ...everything.world, seq: 5 }, 1);
    manager.take({ ...everything.world, seq: 8 }, 2);
    manager.take({ ...everything.world, seq: 10 }, 3, { keep: 1 });
    expect(db.raw('SELECT seq FROM snapshots')).toEqual([{ seq: 10 }]);
    expect(manager.state).toEqual({ lastSnapshotSeq: 10, lastSnapshotTs: 3 });
  });

  it('resumes its state from the stored snapshots', () => {
    const { world } = stamp(emptyWorld(), spawnInputs(3));
    new SnapshotManager(db, 0).take(world, 777);
    const resumed = new SnapshotManager(db, 5000);
    expect(resumed.state).toEqual({ lastSnapshotSeq: 3, lastSnapshotTs: 777 });
    expect(resumed.shouldSnapshot(3, 999_999)).toBe(false);
  });
});
