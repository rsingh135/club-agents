/**
 * Forward-only schema migrations. `MIGRATIONS[i]` brings `PRAGMA user_version`
 * from `i` to `i + 1`; never edit a shipped step, append a new one.
 *
 * Stored JSON (event payloads, world snapshots) is versioned separately via
 * `meta.schemaVersion` and `@club-agents/protocol` `upcast*`; see
 * {@link upcastStoredRows}.
 */
import type { DatabaseSync } from 'node:sqlite';

import { SCHEMA_VERSION, upcastEvent, upcastWorld } from '@club-agents/protocol';

export const META_SCHEMA_VERSION = 'schemaVersion';
export const META_HUB_ID = 'hubId';

export const MIGRATIONS: readonly string[] = [
  // v1: initial schema (docs/DESIGN.md "Persistence"). `causation_id` holds the
  // event envelope's optional causationId so the payload column stays the
  // bare domain payload.
  `
  CREATE TABLE meta (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  ) STRICT;
  CREATE TABLE events (
    seq          INTEGER PRIMARY KEY NOT NULL,
    ts           INTEGER NOT NULL,
    agent_id     TEXT,
    type         TEXT NOT NULL,
    payload      TEXT NOT NULL,
    causation_id TEXT
  ) STRICT;
  CREATE INDEX events_agent_id ON events(agent_id) WHERE agent_id IS NOT NULL;
  CREATE TABLE snapshots (
    seq   INTEGER PRIMARY KEY NOT NULL,
    ts    INTEGER NOT NULL,
    world TEXT NOT NULL
  ) STRICT;
  CREATE TABLE commands (
    command_id TEXT PRIMARY KEY NOT NULL,
    ts         INTEGER NOT NULL,
    result     TEXT NOT NULL
  ) STRICT;
  CREATE INDEX commands_ts ON commands(ts);
  CREATE TABLE agent_runtime (
    agent_id    TEXT PRIMARY KEY NOT NULL,
    adapter     TEXT NOT NULL,
    kind_id     TEXT NOT NULL,
    cwd         TEXT NOT NULL,
    session_id  TEXT,
    last_status TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  ) STRICT;
  `,
];

export interface MigrationResult {
  readonly from: number;
  readonly to: number;
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  return row?.user_version ?? 0;
}

/** Apply every pending migration in one transaction. */
export function migrate(db: DatabaseSync): MigrationResult {
  const from = userVersion(db);
  if (from > MIGRATIONS.length) {
    throw new Error(
      `database schema v${from} is newer than this hub supports (v${MIGRATIONS.length})`,
    );
  }
  if (from === MIGRATIONS.length) return { from, to: from };
  db.exec('BEGIN');
  try {
    for (let v = from; v < MIGRATIONS.length; v += 1) {
      const step = MIGRATIONS[v];
      if (step === undefined) throw new Error(`missing migration ${v}`);
      db.exec(step);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { from, to: MIGRATIONS.length };
}

/**
 * Bring stored JSON written under an older protocol `SCHEMA_VERSION` up to the
 * current one, rewriting rows in place, and record the current version in
 * `meta`. A fresh database just records the version.
 */
export function upcastStoredRows(db: DatabaseSync): { from: number; to: number } {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_SCHEMA_VERSION) as
    { value: string } | undefined;
  const from = row === undefined ? SCHEMA_VERSION : Number.parseInt(row.value, 10);
  if (!Number.isInteger(from) || from < 1)
    throw new Error(`corrupt meta.schemaVersion ${row?.value ?? ''}`);
  if (from > SCHEMA_VERSION) {
    throw new Error(`stored data is schema v${from}; this hub supports up to v${SCHEMA_VERSION}`);
  }
  const setVersion = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)');
  if (from === SCHEMA_VERSION) {
    if (row === undefined) setVersion.run(META_SCHEMA_VERSION, String(SCHEMA_VERSION));
    return { from, to: SCHEMA_VERSION };
  }
  db.exec('BEGIN');
  try {
    const events = db
      .prepare('SELECT seq, ts, agent_id, type, payload, causation_id FROM events ORDER BY seq')
      .all() as Array<{
      seq: number;
      ts: number;
      agent_id: string | null;
      type: string;
      payload: string;
      causation_id: string | null;
    }>;
    const updateEvent = db.prepare('UPDATE events SET type = ?, payload = ? WHERE seq = ?');
    for (const e of events) {
      const raw: Record<string, unknown> = {
        seq: e.seq,
        ts: e.ts,
        type: e.type,
        payload: JSON.parse(e.payload) as unknown,
        ...(e.agent_id !== null && { agentId: e.agent_id }),
        ...(e.causation_id !== null && { causationId: e.causation_id }),
      };
      const upcast = upcastEvent(raw, from);
      updateEvent.run(upcast.type, JSON.stringify(upcast.payload), e.seq);
    }
    const snapshots = db.prepare('SELECT seq, world FROM snapshots').all() as Array<{
      seq: number;
      world: string;
    }>;
    const updateSnapshot = db.prepare('UPDATE snapshots SET world = ? WHERE seq = ?');
    for (const s of snapshots) {
      updateSnapshot.run(JSON.stringify(upcastWorld(JSON.parse(s.world))), s.seq);
    }
    setVersion.run(META_SCHEMA_VERSION, String(SCHEMA_VERSION));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { from, to: SCHEMA_VERSION };
}
