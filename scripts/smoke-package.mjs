#!/usr/bin/env node
/**
 * Smoke test of the npm package exactly as users get it: pack
 * packages/club-agents (its prepack builds the bundle), install the tarball
 * with npm into an empty directory outside the workspace, then
 *
 *   1. run scripts/smoke-cli.mjs against the installed bin, and
 *   2. talk ACP to the bundled test agent (`dist/test-agent.js`) and run the
 *      demo script's `ping` turn, which proves its scripts/ shipped too.
 *
 *   node scripts/smoke-package.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const root = join(import.meta.dirname, '..');
const work = mkdtempSync(join(tmpdir(), 'club-agents-package-'));
const TIMEOUT_MS = 30_000;

// `pnpm run` exports its settings as npm_config_*; npm would warn about them.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith('npm_config_')),
);

function run(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${result.status})`);
}

/** Minimal newline-delimited JSON-RPC client over the agent's stdio. */
function acpClient(file) {
  const child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  const updates = [];
  let nextId = 1;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    } else if (message.method === 'session/update') {
      updates.push(message.params.update);
    }
  });
  return {
    updates,
    request(method, params) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

try {
  const packDir = join(work, 'pack');
  run('pnpm', ['--filter', 'club-agents', 'pack', '--pack-destination', packDir], root);
  const tarball = readdirSync(packDir).find((f) => f.endsWith('.tgz'));
  if (tarball === undefined) throw new Error('pnpm pack produced no tarball');

  const consumer = join(work, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), '{ "private": true }\n');
  run('npm', ['install', '--no-audit', '--no-fund', join(packDir, tarball)], consumer);
  const installed = join(consumer, 'node_modules', 'club-agents', 'dist');

  // The `club-agents` command npm links: shebang, exec bit, version.
  const { version } = JSON.parse(
    readFileSync(join(root, 'packages', 'club-agents', 'package.json'), 'utf8'),
  );
  const command = spawnSync(join(consumer, 'node_modules', '.bin', 'club-agents'), ['--version'], {
    env,
    encoding: 'utf8',
  });
  if (command.status !== 0 || !command.stdout.includes(version)) {
    throw new Error(`club-agents --version: ${JSON.stringify(command)}`);
  }

  run(process.execPath, [join(root, 'scripts', 'smoke-cli.mjs'), join(installed, 'main.js')], root);

  const agent = acpClient(join(installed, 'test-agent.js'));
  const timer = setTimeout(() => {
    process.stderr.write(`smoke-package: FAIL test agent silent for ${TIMEOUT_MS} ms\n`);
    process.exit(1);
  }, TIMEOUT_MS);
  try {
    await agent.request('initialize', { protocolVersion: 1 });
    const { sessionId } = await agent.request('session/new', { cwd: consumer, mcpServers: [] });
    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'ping' }],
    });
    const text = agent.updates
      .filter((u) => u.sessionUpdate === 'agent_message_chunk')
      .map((u) => u.content.text)
      .join('');
    if (result.stopReason !== 'end_turn' || text !== 'PONG') {
      throw new Error(`test agent answered ${JSON.stringify({ result, text })}`);
    }
  } finally {
    clearTimeout(timer);
    agent.close();
  }
  process.stdout.write(`smoke-package: ok on Node ${process.version} (${tarball})\n`);
} catch (error) {
  process.stderr.write(`smoke-package: FAIL ${error instanceof Error ? error.message : error}\n`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
