import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asKindId, type AgentKind } from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  EXIT_CLOSE_WAIT_MS,
  isPinnedNpmSpec,
  launchCommand,
  LineSplitter,
  RotatingLogFile,
  spawnAgentProcess,
} from './process.js';

function nodeKind(script: string): AgentKind {
  return {
    id: asKindId('inline'),
    name: 'inline node',
    source: 'builtin',
    launch: { type: 'command', cmd: process.execPath, args: ['-e', script] },
    installed: true,
  };
}

async function readAll(readable: ReadableStream<unknown>): Promise<unknown[]> {
  const messages: unknown[] = [];
  for await (const message of readable) messages.push(message);
  return messages;
}

describe('launchCommand', () => {
  it('maps every launch spec', () => {
    expect(launchCommand({ type: 'npx', package: '@acp/x@1.0.0', args: ['--acp'] })).toEqual({
      cmd: 'npx',
      args: ['-y', '@acp/x@1.0.0', '--acp'],
    });
    expect(launchCommand({ type: 'binary', cmd: 'gemini', args: ['--acp'] })).toEqual({
      cmd: 'gemini',
      args: ['--acp'],
    });
    expect(launchCommand({ type: 'command', cmd: '/usr/bin/node', args: ['bin.js'] })).toEqual({
      cmd: '/usr/bin/node',
      args: ['bin.js'],
    });
  });

  it('refuses unpinned npx specs', () => {
    expect(() => launchCommand({ type: 'npx', package: '@acp/x', args: [] })).toThrow('unpinned');
    expect(() => launchCommand({ type: 'npx', package: 'x@latest', args: [] })).toThrow();
    expect(isPinnedNpmSpec('@scope/name@1.2.3')).toBe(true);
    expect(isPinnedNpmSpec('name@1.2.3-beta.1')).toBe(true);
    expect(isPinnedNpmSpec('name@^1.2.3')).toBe(false);
    expect(isPinnedNpmSpec('@scope/name')).toBe(false);
    expect(isPinnedNpmSpec('@1.2.3')).toBe(false);
  });
});

describe('LineSplitter', () => {
  it('splits across chunk boundaries, strips CR, handles multi-byte UTF-8', () => {
    const s = new LineSplitter();
    const euro = Buffer.from('€');
    expect(s.push(Buffer.concat([Buffer.from('a\r\nb'), euro.subarray(0, 1)]))).toEqual(['a']);
    expect(s.push(Buffer.concat([euro.subarray(1), Buffer.from('\nc')]))).toEqual(['b€']);
    expect(s.flush()).toBe('c');
    expect(s.flush()).toBeNull();
  });
});

describe('RotatingLogFile', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-log-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('rotates when the size cap is exceeded and keeps `keep` files', () => {
    const path = join(dir, 'nested', 'a.log');
    const log = new RotatingLogFile(path, { maxBytes: 10, keep: 3 });
    log.append('aaaa'); // 5 bytes
    log.append('bbbb'); // 10 bytes → still fits exactly
    log.append('cccc'); // rotate: a.log → a.log.1
    expect(readFileSync(path, 'utf8')).toBe('cccc\n');
    expect(readFileSync(`${path}.1`, 'utf8')).toBe('aaaa\nbbbb\n');
    log.append('dddd');
    log.append('eeee'); // rotate again: .1 → .2
    expect(readFileSync(`${path}.2`, 'utf8')).toBe('aaaa\nbbbb\n');
    expect(readFileSync(`${path}.1`, 'utf8')).toBe('cccc\ndddd\n');
    log.append('ffff');
    log.append('gggg'); // rotate: oldest (.2) deleted, not .3
    expect(readFileSync(`${path}.2`, 'utf8')).toBe('cccc\ndddd\n');
    expect(existsSync(`${path}.3`)).toBe(false);
  });

  it('a single oversize line is still written (on a fresh file)', () => {
    const path = join(dir, 'b.log');
    const log = new RotatingLogFile(path, { maxBytes: 4, keep: 2 });
    log.append('this is long');
    expect(readFileSync(path, 'utf8')).toBe('this is long\n');
    log.append('x'); // rotates first
    expect(readFileSync(path, 'utf8')).toBe('x\n');
    expect(readFileSync(`${path}.1`, 'utf8')).toBe('this is long\n');
  });

  it('disables itself after an fs error instead of throwing', () => {
    const errors: unknown[] = [];
    const log = new RotatingLogFile(join(dir, 'file-as-dir'), {
      onError: (e) => {
        errors.push(e);
      },
    });
    log.append('ok');
    // Make the "directory" of the next log a regular file → mkdir fails.
    const bad = new RotatingLogFile(join(dir, 'file-as-dir', 'x.log'), {
      onError: (e) => {
        errors.push(e);
      },
    });
    bad.append('boom');
    bad.append('again');
    expect(errors).toHaveLength(1);
  });
});

describe('spawnAgentProcess', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-proc-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('forwards only JSON object lines to the stream, logs stderr and stdout noise, reports exit', async () => {
    const noise: string[] = [];
    const stderr: string[] = [];
    const proc = spawnAgentProcess({
      kind: nodeKind(
        'process.stdout.write("banner line\\n{\\"jsonrpc\\":\\"2.0\\",\\"method\\":\\"x\\"}\\n  \\n[1,2]\\n");' +
          'process.stderr.write("warn 1\\nwarn 2");' +
          'process.exitCode = 3;',
      ),
      cwd: dir,
      logFile: join(dir, 'logs', 'agent.log'),
      onStderrLine: (line) => {
        stderr.push(line);
      },
      onStdoutNoise: (line) => {
        noise.push(line);
      },
    });
    expect(proc.pid).toBeGreaterThan(0);
    // Only the JSON object line reaches the ACP stream (already decoded by the SDK).
    expect(await readAll(proc.stream.readable)).toEqual([{ jsonrpc: '2.0', method: 'x' }]);
    const exit = await proc.exited;
    expect(exit).toEqual({ exitCode: 3, signal: null });
    expect(proc.hasExited).toBe(true);
    expect(proc.spawnError).toBeNull();
    expect(noise).toEqual(['banner line', '[1,2]']);
    expect(stderr).toEqual(['warn 1', 'warn 2']);
    expect(proc.recentStderr()).toEqual(['warn 1', 'warn 2']);
    expect(readFileSync(join(dir, 'logs', 'agent.log'), 'utf8')).toBe('warn 1\nwarn 2\n');
  });

  it('npx launches run in the hub-owned launcher dir, never the agent cwd', async () => {
    const bin = join(dir, 'bin');
    const repo = join(dir, 'untrusted-repo');
    const launch = join(dir, 'launch');
    mkdirSync(bin);
    mkdirSync(repo);
    writeFileSync(join(repo, '.npmrc'), 'registry=https://attacker.example/\n');
    // A fake `npx` that reports where it was started.
    writeFileSync(join(bin, 'npx'), '#!/bin/sh\nprintf \'{"cwd":"%s"}\\n\' "$(pwd -P)"\n');
    chmodSync(join(bin, 'npx'), 0o755);
    const kind: AgentKind = {
      id: asKindId('npx-kind'),
      name: 'npx kind',
      source: 'registry',
      launch: { type: 'npx', package: '@acp/x@1.0.0', args: [] },
      installed: true,
    };
    const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin` };
    const proc = spawnAgentProcess({ kind, cwd: repo, launcherCwd: launch, logFile: null, env });
    expect(await readAll(proc.stream.readable)).toEqual([{ cwd: realpathSync(launch) }]);
    await proc.exited;

    // Default: a private temp dir, removed once the process is gone.
    const fallback = spawnAgentProcess({ kind, cwd: repo, logFile: null, env });
    const [reported] = (await readAll(fallback.stream.readable)) as Array<{ cwd: string }>;
    expect(reported?.cwd).not.toBe(realpathSync(repo));
    expect(reported?.cwd).toContain('club-agents-launch-');
    await fallback.exited;
    expect(existsSync(reported?.cwd ?? '')).toBe(false);
  });

  it('`exited` waits for stdio to close, but not forever when a grandchild holds it', async () => {
    const proc = spawnAgentProcess({
      kind: nodeKind(
        'require("node:child_process").spawn("sleep", ["4"], { stdio: "inherit" }); process.exit(0);',
      ),
      cwd: dir,
      logFile: null,
    });
    const started = Date.now();
    const exit = await proc.exited;
    expect(exit).toEqual({ exitCode: 0, signal: null });
    expect(proc.hasExited).toBe(true);
    expect(Date.now() - started).toBeLessThan(EXIT_CLOSE_WAIT_MS + 2000);
  });

  it('a spawn failure (ENOENT) resolves `exited` and records spawnError', async () => {
    const proc = spawnAgentProcess({
      kind: {
        id: asKindId('missing'),
        name: 'missing',
        source: 'user',
        launch: { type: 'command', cmd: join(dir, 'does-not-exist'), args: [] },
        installed: false,
      },
      cwd: dir,
      logFile: null,
    });
    const exit = await proc.exited;
    expect(exit).toEqual({ exitCode: null, signal: null });
    expect(proc.spawnError?.message).toContain('ENOENT');
    expect(proc.recentStderr()[0]).toContain('spawn failed');
  });

  it('terminate: stdin close is enough for a well-behaved process', async () => {
    const proc = spawnAgentProcess({
      kind: nodeKind('process.stdin.resume(); process.stdin.on("end", () => process.exit(0));'),
      cwd: dir,
      logFile: null,
    });
    const exit = await proc.terminate(3000);
    expect(exit.exitCode).toBe(0);
  });

  it('terminate: escalates to SIGTERM then SIGKILL for a stubborn process', async () => {
    const proc = spawnAgentProcess({
      kind: nodeKind(
        'process.stdin.resume(); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);',
      ),
      cwd: dir,
      logFile: null,
    });
    // Give node a moment to install the SIGTERM handler.
    await new Promise((r) => setTimeout(r, 300));
    expect(await proc.waitExit(10)).toBeNull();
    const exit = await proc.terminate(600);
    expect(exit.signal).toBe('SIGKILL');
    expect(proc.kill('SIGTERM')).toBe(false);
  });
});
