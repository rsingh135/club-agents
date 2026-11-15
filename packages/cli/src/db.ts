/**
 * `club-agents db compact`: checkpoint the WAL and `VACUUM` the hub database
 * so deleted events (retention, `agent.remove`) give their space back.
 *
 * Uses `node:sqlite` directly: VACUUM needs no hub schema knowledge and must
 * not depend on the hub's migrations. Refuses to run while a run token says a
 * hub is listening (SQLite would serialize anyway, but a VACUUM under a live
 * writer can take the hub's write lock for seconds); `--force` overrides for a
 * token left behind by a crash.
 */
import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { tokenPath } from '@club-agents/hub';

export const DB_FILE = 'hub.db';

export interface CompactResult {
  readonly dbPath: string;
  /** Bytes of `hub.db` + `-wal` before and after. */
  readonly beforeBytes: number;
  readonly afterBytes: number;
}

export interface CompactOptions {
  readonly dataDir: string;
  /** Defaults to `<dataDir>/hub.db`. */
  readonly dbPath?: string;
  readonly force?: boolean;
}

export class CompactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompactError';
  }
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function footprint(dbPath: string): number {
  return sizeOf(dbPath) + sizeOf(`${dbPath}-wal`);
}

/** Ports with a `<dataDir>/run/<port>.token`, i.e. hubs that are (or crashed while) running. */
export function runningHubPorts(dataDir: string): number[] {
  const runDir = dirname(tokenPath(dataDir, 0));
  let names: string[];
  try {
    names = readdirSync(runDir);
  } catch {
    return [];
  }
  return names
    .map((name) => /^(\d+)\.token$/.exec(name)?.[1])
    .filter((port): port is string => port !== undefined)
    .map((port) => Number.parseInt(port, 10))
    .sort((a, b) => a - b);
}

export function compactDatabase(options: CompactOptions): CompactResult {
  const dbPath = options.dbPath ?? join(options.dataDir, DB_FILE);
  if (sizeOf(dbPath) === 0) throw new CompactError(`no database at ${dbPath}`);
  const ports = runningHubPorts(options.dataDir);
  if (ports.length > 0 && options.force !== true) {
    throw new CompactError(
      `a hub appears to be running on port ${ports.join(', ')} (run token present). Stop it first, or pass --force if it crashed.`,
    );
  }
  const beforeBytes = footprint(dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('VACUUM');
  } finally {
    db.close();
  }
  return { dbPath, beforeBytes, afterBytes: footprint(dbPath) };
}
