/**
 * Install side of the catalog:
 * - `installedProbe`: is a kind launchable without downloading anything?
 * - `InstallGate`: first launch of a kind that executes foreign code (npx /
 *   downloaded binary) needs `confirmInstall:true`; confirmations persist in
 *   `<dataDir>/confirmed-kinds.json`.
 * - `BinaryInstaller`: download + sha256 + extract registry binaries into
 *   `<dataDir>/bin/<id>/<version>/` using the platform's `tar` / `unzip`.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

import type { AgentKind } from '@club-agents/protocol';

import { HubError } from '../../errors.js';
import type { Logger } from '../../log.js';
import {
  binaryCommandPath,
  binaryInstallDir,
  type BinaryDistribution,
  type RegistryEntry,
} from './registry.js';

export const CONFIRMED_KINDS_FILE = 'confirmed-kinds.json';
export const BIN_DIR = 'bin';

/** Find `cmd` on `PATH` (or verify an absolute / relative path is executable). */
export function findExecutable(cmd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const isExecutable = (p: string): boolean => {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\'))
    return isExecutable(cmd) ? cmd : null;
  const path = env['PATH'] ?? '';
  const exts =
    process.platform === 'win32' ? (env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue;
    for (const ext of exts) {
      const candidate = join(dir, cmd + ext.toLowerCase());
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * `installed` semantics per launch type:
 * - `command`: the executable exists (test-agent: node + resolved bin);
 * - `binary`: an absolute path exists (extracted registry binary) or the
 *   command is on `PATH` (`gemini`);
 * - `npx`: the kind was launched before (npx cache warm) — recorded by the gate.
 */
export function installedProbe(kind: AgentKind, confirmed: ReadonlySet<string>): boolean {
  switch (kind.launch.type) {
    case 'command':
      // Builtin command kinds decide `installed` themselves (resolved bin); only
      // confirm the interpreter still exists.
      return kind.installed && findExecutable(kind.launch.cmd) !== null;
    case 'binary':
      return findExecutable(kind.launch.cmd) !== null;
    case 'npx':
      return confirmed.has(kind.id);
  }
}

/** Kinds that run code the user has not installed themselves need an explicit first-launch confirmation. */
export function requiresInstallConfirmation(kind: AgentKind): boolean {
  if (kind.launch.type === 'npx') return true;
  return kind.launch.type === 'binary' && kind.source === 'registry';
}

export class InstallGate {
  private readonly file: string;
  private readonly confirmed = new Set<string>();

  constructor(dataDir: string) {
    this.file = join(dataDir, CONFIRMED_KINDS_FILE);
    if (existsSync(this.file)) {
      try {
        const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
        if (Array.isArray(raw))
          for (const id of raw) if (typeof id === 'string') this.confirmed.add(id);
      } catch {
        // Corrupt file: treat as nothing confirmed; it is rewritten on next confirm.
      }
    }
  }

  get confirmedIds(): ReadonlySet<string> {
    return this.confirmed;
  }

  isConfirmed(kindId: string): boolean {
    return this.confirmed.has(kindId);
  }

  /** Throws `install_confirmation_required` unless confirmed before or `confirmInstall` is true. */
  check(kind: AgentKind, confirmInstall: boolean | undefined): void {
    if (!requiresInstallConfirmation(kind) || this.confirmed.has(kind.id)) return;
    if (confirmInstall !== true) {
      throw new HubError(
        'install_confirmation_required',
        `first launch of ${kind.name} (${describeLaunch(kind)}) needs confirmInstall: true`,
      );
    }
    this.confirm(kind.id);
  }

  confirm(kindId: string): void {
    this.confirmed.add(kindId);
    mkdirSync(join(this.file, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(this.file, JSON.stringify([...this.confirmed].sort()), { mode: 0o600 });
  }
}

export function describeLaunch(kind: AgentKind): string {
  switch (kind.launch.type) {
    case 'npx':
      return `npx ${kind.launch.package}`;
    case 'binary':
    case 'command':
      return [kind.launch.cmd, ...kind.launch.args].join(' ');
  }
}

export type ArchiveKind = 'tar' | 'zip';

export function archiveKind(url: string): ArchiveKind | null {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith('.zip')) return 'zip';
  if (/\.(tar\.(gz|bz2|xz|zst)|tgz|tbz2|tar)$/.test(path)) return 'tar';
  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface BinaryInstallerOptions {
  readonly fetch?: typeof fetch;
  readonly logger?: Logger;
  readonly timeoutMs?: number;
}

export class BinaryInstaller {
  readonly installRoot: string;
  private readonly fetch: typeof fetch;
  private readonly logger: Logger | undefined;
  private readonly timeoutMs: number;

  constructor(dataDir: string, options: BinaryInstallerOptions = {}) {
    this.installRoot = join(dataDir, BIN_DIR);
    this.fetch = options.fetch ?? globalThis.fetch;
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  }

  isInstalled(entry: RegistryEntry, dist: BinaryDistribution): boolean {
    return findExecutable(binaryCommandPath(this.installRoot, entry, dist)) !== null;
  }

  /** Download, verify and extract; returns the absolute command path. Throws `spawn_failed`. */
  async install(entry: RegistryEntry, dist: BinaryDistribution): Promise<string> {
    const cmdPath = binaryCommandPath(this.installRoot, entry, dist);
    if (findExecutable(cmdPath) !== null) return cmdPath;
    const kind = archiveKind(dist.archive);
    if (kind === null) throw new HubError('spawn_failed', `unsupported archive ${dist.archive}`);
    const target = binaryInstallDir(this.installRoot, entry);
    const staging = await mkdtemp(join(tmpdir(), 'club-agents-install-'));
    try {
      this.logger?.info({ kind: entry.id, archive: dist.archive }, 'downloading agent binary');
      const response = await this.fetch(dist.archive, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok)
        throw new HubError('spawn_failed', `download failed: HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (dist.sha256 !== undefined) {
        const actual = sha256Hex(bytes);
        if (actual !== dist.sha256.toLowerCase()) {
          throw new HubError('spawn_failed', `sha256 mismatch for ${dist.archive}`);
        }
      }
      const archivePath = join(staging, kind === 'zip' ? 'archive.zip' : 'archive.tar');
      await writeFile(archivePath, bytes, { mode: 0o600 });
      const extractDir = join(staging, 'extract');
      await mkdir(extractDir, { recursive: true, mode: 0o700 });
      await (kind === 'zip'
        ? run('unzip', ['-q', archivePath, '-d', extractDir])
        : run('tar', ['-xf', archivePath, '-C', extractDir]));
      await mkdir(join(target, '..'), { recursive: true, mode: 0o700 });
      rmSync(target, { recursive: true, force: true });
      await rename(extractDir, target);
      if (existsSync(cmdPath)) await chmod(cmdPath, 0o700);
      if (findExecutable(cmdPath) === null) {
        throw new HubError('spawn_failed', `archive did not contain ${dist.cmd}`);
      }
      return cmdPath;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

function run(cmd: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      reject(new HubError('spawn_failed', `${cmd} failed: ${error.message}`));
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new HubError('spawn_failed', `${cmd} exited ${String(code)}: ${stderr.trim()}`));
    });
  });
}
