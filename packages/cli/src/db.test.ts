import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { compactDatabase, CompactError, DB_FILE, runningHubPorts } from './db.js';

describe('compactDatabase', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'club-agents-cli-db-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  function seed(rows: number): string {
    const dbPath = join(dataDir, DB_FILE);
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('CREATE TABLE events(seq INTEGER PRIMARY KEY, payload TEXT)');
    const insert = db.prepare('INSERT INTO events(seq, payload) VALUES (?, ?)');
    db.exec('BEGIN');
    for (let i = 1; i <= rows; i += 1) insert.run(i, 'x'.repeat(2000));
    db.exec('COMMIT');
    db.exec('DELETE FROM events WHERE seq % 2 = 0');
    db.close();
    return dbPath;
  }

  it('checkpoints the WAL and shrinks a database with deleted rows', () => {
    const dbPath = seed(2000);
    const result = compactDatabase({ dataDir });
    expect(result.dbPath).toBe(dbPath);
    expect(result.afterBytes).toBeLessThan(result.beforeBytes);
    // SQLite removes the WAL on the last close; if it lingers it must be empty.
    expect(existsSync(`${dbPath}-wal`) ? statSync(`${dbPath}-wal`).size : 0).toBe(0);
    const db = new DatabaseSync(dbPath);
    expect((db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBe(1000);
    db.close();
  });

  it('refuses without a database or while a run token exists, unless forced', () => {
    expect(() => compactDatabase({ dataDir })).toThrow(CompactError);
    expect(() => compactDatabase({ dataDir })).toThrow(/no database at/);
    seed(10);
    mkdirSync(join(dataDir, 'run'));
    writeFileSync(join(dataDir, 'run', '4400.token'), 'abc');
    expect(runningHubPorts(dataDir)).toEqual([4400]);
    expect(() => compactDatabase({ dataDir })).toThrow(/running on port 4400/);
    expect(compactDatabase({ dataDir, force: true }).afterBytes).toBeGreaterThan(0);
  });

  it('runningHubPorts ignores a missing run dir and unrelated files', () => {
    expect(runningHubPorts(dataDir)).toEqual([]);
    mkdirSync(join(dataDir, 'run'));
    writeFileSync(join(dataDir, 'run', 'notes.txt'), '');
    writeFileSync(join(dataDir, 'run', '5000.token'), '');
    writeFileSync(join(dataDir, 'run', '41.token'), '');
    expect(runningHubPorts(dataDir)).toEqual([41, 5000]);
  });
});
