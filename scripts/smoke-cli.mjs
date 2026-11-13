#!/usr/bin/env node
/**
 * End-to-end smoke test of the built `club-agents` bin, run in CI on every
 * supported Node: boot it on a free port with a throw-away data dir, check
 * the banner, /healthz and the web app, stop it with SIGINT and require a
 * clean exit with nothing on stderr (no stray warnings or log noise).
 *
 *   node scripts/smoke-cli.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TIMEOUT_MS = 30_000;
const bin = join(import.meta.dirname, '..', 'packages', 'cli', 'dist', 'main.js');
const dataDir = mkdtempSync(join(tmpdir(), 'club-agents-smoke-'));

function fail(message) {
  process.stderr.write(`smoke: FAIL ${message}\n`);
  process.exitCode = 1;
}

const env = { ...process.env };
delete env.CLUB_AGENTS_LOG_LEVEL;
const child = spawn(process.execPath, [bin, '--no-open', '--port', '0', '--data-dir', dataDir], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stdout = '';
let stderr = '';
child.stdout.on('data', (chunk) => (stdout += chunk));
child.stderr.on('data', (chunk) => (stderr += chunk));
const exited = new Promise((resolve) =>
  child.on('exit', (code, signal) => resolve({ code, signal })),
);
const timer = setTimeout(() => {
  fail(`timed out after ${TIMEOUT_MS} ms\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  child.kill('SIGKILL');
}, TIMEOUT_MS);

try {
  const url = await new Promise((resolve, reject) => {
    const poll = setInterval(() => {
      const match = /running → (http:\/\/127\.0\.0\.1:\d+)\/#t=[0-9a-f]+/.exec(stdout);
      if (match) {
        clearInterval(poll);
        resolve(match[1]);
      }
    }, 50);
    exited.then(() => {
      clearInterval(poll);
      reject(new Error(`exited before ready\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });

  const health = await fetch(`${url}/healthz`);
  if (health.status !== 200) fail(`/healthz returned ${health.status}`);

  const page = await fetch(`${url}/`);
  const html = await page.text();
  if (page.status !== 200 || !html.includes('<title>Club Agents</title>')) {
    fail(`web app not served (status ${page.status})`);
  }

  child.kill('SIGINT');
  const { code } = await exited;
  if (code !== 0) fail(`exit code ${code} after SIGINT`);
  if (!stdout.includes('stopping Club Agents')) fail('no shutdown message');
  if (stderr.trim() !== '') fail(`unexpected stderr:\n${stderr}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  child.kill('SIGKILL');
} finally {
  clearTimeout(timer);
  rmSync(dataDir, { recursive: true, force: true });
}

if (process.exitCode !== 1) process.stdout.write(`smoke: ok on Node ${process.version}\n`);
