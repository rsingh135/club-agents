/**
 * E2E: the built SPA served by the real hub (booted in-process by
 * e2e/hub-server.ts with a throw-away data dir and a test-agent-only catalog).
 * Serial on purpose: the specs share one hub and the last one restarts it.
 */
import { defineConfig, devices } from '@playwright/test';

import { E2E_CONTROL_PORT, E2E_DATA_DIR_ENV, e2eDataDir, hubOrigin } from './e2e/constants.js';

// Created once here; the launcher and the workers inherit it through the env.
const dataDir = e2eDataDir();

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: hubOrigin(),
    viewport: { width: 1440, height: 900 },
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node --conditions=@club-agents/source --import tsx e2e/hub-server.ts',
    url: `http://127.0.0.1:${E2E_CONTROL_PORT}/ready`,
    env: { [E2E_DATA_DIR_ENV]: dataDir },
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
