/**
 * Shared by playwright.config.ts, the hub launcher and the specs. Ports are
 * fixed so the hub's Host/Origin checks and the baseURL agree.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The hub (serves the built SPA and `/ws`). */
export const E2E_HUB_PORT = 4499;
/** The launcher's control endpoint (`/ready`, `/token`, `/stop`, `/start`). */
export const E2E_CONTROL_PORT = 4498;
export const E2E_DATA_DIR_ENV = 'CLUB_AGENTS_E2E_DATA_DIR';
export const E2E_SKIP_BUILD_ENV = 'CLUB_AGENTS_E2E_SKIP_BUILD';

export const hubOrigin = (): string => `http://127.0.0.1:${E2E_HUB_PORT}`;
export const controlOrigin = (): string => `http://127.0.0.1:${E2E_CONTROL_PORT}`;

/**
 * One temp data dir per run: the config process creates it and passes it to
 * the launcher and the workers through the environment.
 */
export function e2eDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const existing = env[E2E_DATA_DIR_ENV];
  if (existing !== undefined && existing !== '') return existing;
  const dir = mkdtempSync(join(tmpdir(), 'club-agents-e2e-'));
  env[E2E_DATA_DIR_ENV] = dir;
  return dir;
}
