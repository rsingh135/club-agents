/**
 * `HubDatabase`: the one `node:sqlite` connection and every statement the hub
 * runs against it. Rows in, domain objects out (validated through the
 * protocol schemas); no policy here, see `core/event-store.ts` and
 * `snapshots.ts` for that.
 *
 * File databases run in WAL mode and are created `0600` inside a `0700`
 * directory; `:memory:` is for tests.
 */
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

import {
  SCHEMA_VERSION,
  upcastEvent,
  upcastWorld,
  type AgentId,
  type AgentStatus,
  type HubEvent,
  type World,
} from '@club-agents/protocol';

import { META_HUB_ID, META_SCHEMA_VERSION, migrate, upcastStoredRows } from './migrations.js';

export const MEMORY_DB = ':memory:';
export const FILE_MODE = 0o600;
export const DIR_MODE = 0o700;

export interface StoredSnapshot {
  readonly seq: number;
  readonly ts: number;
  readonly world: World;
}

export interface StoredCommand {
  readonly commandId: string;
  readonly ts: number;
  /** Opaque JSON written by the command handler. */
  readonly result: unknown;
}

export interface AgentRuntimeRow {
  readonly agentId: AgentId;
  readonly adapter: string;
  readonly kindId: string;
  readonly cwd: string;
  readonly sessionId: string | null;
  readonly lastStatus: AgentStatus;
  readonly updatedAt: number;
}

interface EventRow {
  seq: number;
  ts: number;
  agent_id: string | null;
  type: string;
  payload: string;
  causation_id: string | null;
}

/** Create `dir` (and parents) with `0700`, tightening an existing directory too. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  chmodSync(dir, DIR_MODE);
}

function tightenFile(path: string): void {
  if (existsSync(path)) chmodSync(path, FILE_MODE);
}

export class HubDatabase {
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly stmt: {
    metaGet: StatementSync;
    metaSet: StatementSync;
    head: StatementSync;
    min: StatementSync;
    count: StatementSync;
    insertEvent: StatementSync;
    readEvents: StatementSync;
    deleteAgentEvents: StatementSync;
    deleteEventsBefore: StatementSync;
    insertSnapshot: StatementSync;
    latestSnapshot: StatementSync;
    snapshotSeqs: StatementSync;
    deleteSnapshot: StatementSync;
    getCommand: StatementSync;
    putCommand: StatementSync;
    pruneCommands: StatementSync;
    upsertRuntime: StatementSync;
    deleteRuntime: StatementSync;
    listRuntime: StatementSync;
  };
  private depth = 0;

  private constructor(path: string, db: DatabaseSync) {
    this.path = path;
    this.db = db;
    this.stmt = {
      metaGet: db.prepare('SELECT value FROM meta WHERE key = ?'),
      metaSet: db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)'),
      head: db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events'),
      min: db.prepare('SELECT MIN(seq) AS seq FROM events'),
      count: db.prepare('SELECT COUNT(*) AS n FROM events'),
      insertEvent: db.prepare(
        'INSERT INTO events(seq, ts, agent_id, type, payload, causation_id) VALUES (?, ?, ?, ?, ?, ?)',
      ),
      readEvents: db.prepare(
        'SELECT seq, ts, agent_id, type, payload, causation_id FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
      ),
      deleteAgentEvents: db.prepare('DELETE FROM events WHERE agent_id = ? AND seq < ?'),
      deleteEventsBefore: db.prepare('DELETE FROM events WHERE seq < ?'),
      insertSnapshot: db.prepare(
        'INSERT OR REPLACE INTO snapshots(seq, ts, world) VALUES (?, ?, ?)',
      ),
      latestSnapshot: db.prepare('SELECT seq, ts, world FROM snapshots ORDER BY seq DESC LIMIT 1'),
      snapshotSeqs: db.prepare('SELECT seq FROM snapshots ORDER BY seq DESC'),
      deleteSnapshot: db.prepare('DELETE FROM snapshots WHERE seq = ?'),
      getCommand: db.prepare('SELECT command_id, ts, result FROM commands WHERE command_id = ?'),
      putCommand: db.prepare(
        'INSERT OR REPLACE INTO commands(command_id, ts, result) VALUES (?, ?, ?)',
      ),
      pruneCommands: db.prepare('DELETE FROM commands WHERE ts < ?'),
      upsertRuntime: db.prepare(
        `INSERT INTO agent_runtime(agent_id, adapter, kind_id, cwd, session_id, last_status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET adapter = excluded.adapter, kind_id = excluded.kind_id,
           cwd = excluded.cwd, session_id = excluded.session_id, last_status = excluded.last_status,
           updated_at = excluded.updated_at`,
      ),
      deleteRuntime: db.prepare('DELETE FROM agent_runtime WHERE agent_id = ?'),
      listRuntime: db.prepare(
        'SELECT agent_id, adapter, kind_id, cwd, session_id, last_status, updated_at FROM agent_runtime ORDER BY updated_at',
      ),
    };
  }

  /** Open (creating if needed) and migrate. `':memory:'` for tests. */
  static open(path: string): HubDatabase {
    const inMemory = path === MEMORY_DB;
    if (!inMemory) ensurePrivateDir(dirname(path));
    const db = new DatabaseSync(path);
    if (!inMemory) {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      for (const suffix of ['', '-wal', '-shm']) tightenFile(`${path}${suffix}`);
    }
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    upcastStoredRows(db);
    return new HubDatabase(path, db);
  }

  // ---------------------------------------------------------------------------
  // transactions
  // ---------------------------------------------------------------------------

  /**
   * Run `fn` atomically; nests via savepoints. `depth` changes only once the
   * `BEGIN`/`SAVEPOINT` succeeded and is restored exactly once, so a failing
   * `COMMIT` (disk full, I/O error, busy, deferred constraint) rolls back and
   * leaves the connection usable; a failing rollback never masks `fn`'s error.
   */
  transaction<T>(fn: () => T): T {
    const outer = this.depth === 0;
    const name = `sp${String(this.depth)}`;
    this.db.exec(outer ? 'BEGIN' : `SAVEPOINT ${name}`);
    this.depth += 1;
    try {
      const result = fn();
      this.db.exec(outer ? 'COMMIT' : `RELEASE ${name}`);
      return result;
    } catch (error) {
      this.rollback(outer, name);
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  /** `true` while a transaction is open on the connection (diagnostics / tests). */
  get inTransaction(): boolean {
    return this.db.isTransaction;
  }

  private rollback(outer: boolean, name: string): void {
    try {
      this.db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
    } catch {
      // SQLite may already have rolled back (e.g. SQLITE_FULL on COMMIT). For an
      // outer transaction make sure nothing stays open; a nested one is undone
      // by the outer rollback when the error propagates.
      if (outer && this.db.isTransaction) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Nothing more we can do; the original error is what matters.
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // meta
  // ---------------------------------------------------------------------------

  getMeta(key: string): string | null {
    const row = this.stmt.metaGet.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.stmt.metaSet.run(key, value);
  }

  /** Stable per-database hub id, minted on first use. */
  hubId(mint: () => string): string {
    const existing = this.getMeta(META_HUB_ID);
    if (existing !== null) return existing;
    const id = mint();
    this.setMeta(META_HUB_ID, id);
    return id;
  }

  schemaVersion(): number {
    const raw = this.getMeta(META_SCHEMA_VERSION);
    return raw === null ? SCHEMA_VERSION : Number.parseInt(raw, 10);
  }

  // ---------------------------------------------------------------------------
  // events
  // ---------------------------------------------------------------------------

  headSeq(): number {
    const row = this.stmt.head.get() as { seq: number };
    return row.seq;
  }

  /** Smallest retained seq, or `null` when the log is empty. */
  minSeq(): number | null {
    const row = this.stmt.min.get() as { seq: number | null };
    return row.seq;
  }

  countEvents(): number {
    const row = this.stmt.count.get() as { n: number };
    return row.n;
  }

  insertEvent(event: HubEvent): void {
    this.stmt.insertEvent.run(
      event.seq,
      event.ts,
      event.agentId ?? null,
      event.type,
      JSON.stringify(event.payload),
      event.causationId ?? null,
    );
  }

  /** Events with `seq > afterSeq`, ascending, at most `limit`. */
  readEvents(afterSeq: number, limit: number): HubEvent[] {
    const version = this.schemaVersion();
    const rows = this.stmt.readEvents.all(afterSeq, limit) as unknown as EventRow[];
    return rows.map((row) => rowToEvent(row, version));
  }

  /** Privacy: drop everything an agent produced before `beforeSeq`. */
  deleteEventsForAgent(agentId: AgentId, beforeSeq: number): number {
    return Number(this.stmt.deleteAgentEvents.run(agentId, beforeSeq).changes);
  }

  deleteEventsBefore(seq: number): number {
    return Number(this.stmt.deleteEventsBefore.run(seq).changes);
  }

  // ---------------------------------------------------------------------------
  // snapshots
  // ---------------------------------------------------------------------------

  insertSnapshot(seq: number, ts: number, world: World): void {
    this.stmt.insertSnapshot.run(seq, ts, JSON.stringify(world));
  }

  latestSnapshot(): StoredSnapshot | null {
    const row = this.stmt.latestSnapshot.get() as
      { seq: number; ts: number; world: string } | undefined;
    if (row === undefined) return null;
    return { seq: row.seq, ts: row.ts, world: upcastWorld(JSON.parse(row.world)) };
  }

  /** Keep the newest `keep` snapshots. Returns the seq of the oldest kept, or null. */
  pruneSnapshots(keep: number): number | null {
    const rows = this.stmt.snapshotSeqs.all() as unknown as Array<{ seq: number }>;
    rows.slice(keep).forEach((row) => this.stmt.deleteSnapshot.run(row.seq));
    const kept = rows.slice(0, keep);
    return kept.length === 0 ? null : (kept[kept.length - 1]?.seq ?? null);
  }

  // ---------------------------------------------------------------------------
  // commands (idempotency)
  // ---------------------------------------------------------------------------

  getCommand(commandId: string): StoredCommand | null {
    const row = this.stmt.getCommand.get(commandId) as
      { command_id: string; ts: number; result: string } | undefined;
    if (row === undefined) return null;
    return { commandId: row.command_id, ts: row.ts, result: JSON.parse(row.result) as unknown };
  }

  putCommand(commandId: string, ts: number, result: unknown): void {
    this.stmt.putCommand.run(commandId, ts, JSON.stringify(result));
  }

  pruneCommandsBefore(ts: number): number {
    return Number(this.stmt.pruneCommands.run(ts).changes);
  }

  // ---------------------------------------------------------------------------
  // agent_runtime
  // ---------------------------------------------------------------------------

  upsertAgentRuntime(row: AgentRuntimeRow): void {
    this.stmt.upsertRuntime.run(
      row.agentId,
      row.adapter,
      row.kindId,
      row.cwd,
      row.sessionId,
      row.lastStatus,
      row.updatedAt,
    );
  }

  deleteAgentRuntime(agentId: AgentId): void {
    this.stmt.deleteRuntime.run(agentId);
  }

  listAgentRuntime(): AgentRuntimeRow[] {
    const rows = this.stmt.listRuntime.all() as unknown as Array<{
      agent_id: string;
      adapter: string;
      kind_id: string;
      cwd: string;
      session_id: string | null;
      last_status: string;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      agentId: r.agent_id as AgentId,
      adapter: r.adapter,
      kindId: r.kind_id,
      cwd: r.cwd,
      sessionId: r.session_id,
      lastStatus: r.last_status as AgentStatus,
      updatedAt: r.updated_at,
    }));
  }

  // ---------------------------------------------------------------------------

  /** Escape hatch for tests and maintenance; prefer the typed methods. */
  raw(sql: string, ...params: SQLInputValue[]): unknown[] {
    return this.db.prepare(sql).all(...params);
  }

  close(): void {
    this.db.close();
  }
}

function rowToEvent(row: EventRow, version: number): HubEvent {
  const raw: Record<string, unknown> = {
    seq: row.seq,
    ts: row.ts,
    type: row.type,
    payload: JSON.parse(row.payload) as unknown,
    ...(row.agent_id !== null && { agentId: row.agent_id }),
    ...(row.causation_id !== null && { causationId: row.causation_id }),
  };
  return upcastEvent(raw, version);
}
