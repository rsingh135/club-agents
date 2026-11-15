/**
 * Install side of the catalog:
 * - `installedProbe`: is a kind launchable without downloading anything?
 * - `InstallGate`: launching a kind that executes foreign code (npx /
 *   downloaded binary) needs `confirmInstall:true` for its exact *launch
 *   fingerprint* (npx package spec, or archive URL + sha256). A registry
 *   change to what an id runs requires a new confirmation. Confirmations are
 *   persisted in `<dataDir>/confirmed-kinds.json` only after the install /
 *   first launch succeeded.
 * - `BinaryInstaller`: download (https only) + sha256 (required) + extract
 *   registry binaries into `<dataDir>/bin/<id>/<version>/` using the
 *   platform's `tar` / `unzip`. Staging happens inside `<dataDir>/bin` (same
 *   file system, so the final `rename` cannot fail with `EXDEV`), and an
 *   existing install is only replaced once the new one is complete.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';

import type { AgentKind } from '@club-agents/protocol';
import { z } from 'zod';

import { HubError } from '../../errors.js';
import type { Logger } from '../../log.js';
import {
  binaryCommandPath,
  binaryInstallDir,
  isStrictlyInside,
  unverifiableReason,
  type BinaryDistribution,
  type RegistryEntry,
} from './registry.js';

export const CONFIRMED_KINDS_FILE = 'confirmed-kinds.json';
export const BIN_DIR = 'bin';
export const CONFIRMED_KINDS_VERSION = 2;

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
 * What the user confirms when they confirm a kind: the exact code it runs.
 * `dist` is the registry binary distribution for this platform, if any.
 */
export function launchFingerprint(kind: AgentKind, dist?: BinaryDistribution): string {
  switch (kind.launch.type) {
    case 'npx':
      return JSON.stringify(['npx', kind.launch.package, kind.launch.args]);
    case 'binary':
      return dist === undefined
        ? JSON.stringify(['binary', kind.launch.cmd, kind.launch.args])
        : JSON.stringify(['archive', dist.archive, dist.sha256 ?? null, dist.cmd, dist.args]);
    case 'command':
      return JSON.stringify(['command', kind.launch.cmd, kind.launch.args]);
  }
}

/**
 * `installed` semantics per launch type:
 * - `command`: the executable exists (test-agent: node + resolved bin);
 * - `binary`: the command is executable (extracted registry binary, or on
 *   `PATH` like `gemini`); a registry binary also needs its current
 *   fingerprint confirmed (otherwise it is reinstalled after confirmation);
 * - `npx`: the current fingerprint was confirmed and launched before.
 */
export function installedProbe(
  kind: AgentKind,
  isConfirmed: (kind: AgentKind) => boolean,
): boolean {
  switch (kind.launch.type) {
    case 'command':
      // Builtin command kinds decide `installed` themselves (resolved bin); only
      // confirm the interpreter still exists.
      return kind.installed && findExecutable(kind.launch.cmd) !== null;
    case 'binary':
      return (
        findExecutable(kind.launch.cmd) !== null &&
        (!requiresInstallConfirmation(kind) || isConfirmed(kind))
      );
    case 'npx':
      return isConfirmed(kind);
  }
}

/** Kinds that run code the user has not installed themselves need an explicit first-launch confirmation. */
export function requiresInstallConfirmation(kind: AgentKind): boolean {
  if (kind.launch.type === 'npx') return true;
  return kind.launch.type === 'binary' && kind.source === 'registry';
}

const ConfirmedFileSchema = z.object({
  version: z.literal(CONFIRMED_KINDS_VERSION),
  kinds: z.record(z.string(), z.string()),
});

export class InstallGate {
  private readonly file: string;
  /** kind id → confirmed launch fingerprint. */
  private readonly confirmed = new Map<string, string>();

  constructor(dataDir: string) {
    this.file = join(dataDir, CONFIRMED_KINDS_FILE);
    if (existsSync(this.file)) {
      try {
        const parsed = ConfirmedFileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
        // Anything else (corrupt, or the id-only v1 list) confirms nothing: the
        // user is asked again, now for an exact fingerprint.
        if (parsed.success) {
          for (const [id, fingerprint] of Object.entries(parsed.data.kinds)) {
            this.confirmed.set(id, fingerprint);
          }
        }
      } catch {
        // Corrupt file: treat as nothing confirmed; it is rewritten on next confirm.
      }
    }
  }

  get size(): number {
    return this.confirmed.size;
  }

  isConfirmed(kindId: string, fingerprint: string): boolean {
    return this.confirmed.get(kindId) === fingerprint;
  }

  /**
   * Throws `install_confirmation_required` unless `fingerprint` was confirmed
   * before or `confirmInstall` is true. Persists nothing: call
   * {@link confirm} once the install / launch succeeded.
   */
  check(
    kind: AgentKind,
    fingerprint: string,
    confirmInstall: boolean | undefined,
    description: string = describeLaunch(kind),
  ): void {
    if (!requiresInstallConfirmation(kind) || this.isConfirmed(kind.id, fingerprint)) return;
    if (confirmInstall !== true) {
      const changed = this.confirmed.has(kind.id)
        ? ' (what it runs changed since you confirmed it)'
        : '';
      throw new HubError(
        'install_confirmation_required',
        `launching ${kind.name}${changed} will ${description}; it needs confirmInstall: true`,
      );
    }
  }

  confirm(kindId: string, fingerprint: string): void {
    this.confirmed.set(kindId, fingerprint);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const kinds = Object.fromEntries(
      [...this.confirmed.entries()].sort(([a], [b]) => a.localeCompare(b)),
    );
    writeFileSync(this.file, JSON.stringify({ version: CONFIRMED_KINDS_VERSION, kinds }), {
      mode: 0o600,
    });
  }
}

/** Human-readable "what will run", shown in the confirmation prompt. */
export function describeLaunch(kind: AgentKind, dist?: BinaryDistribution): string {
  switch (kind.launch.type) {
    case 'npx':
      return `run \`npx -y ${[kind.launch.package, ...kind.launch.args].join(' ')}\``;
    case 'binary':
      if (dist !== undefined) {
        const sha = dist.sha256 === undefined ? 'no sha256' : `sha256 ${dist.sha256.toLowerCase()}`;
        return `download ${dist.archive} (${sha}) and run ${[dist.cmd, ...dist.args].join(' ')}`;
      }
      return `run \`${[kind.launch.cmd, ...kind.launch.args].join(' ')}\``;
    case 'command':
      return `run \`${[kind.launch.cmd, ...kind.launch.args].join(' ')}\``;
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
    try {
      return findExecutable(binaryCommandPath(this.installRoot, entry, dist)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Download, verify and extract (always fresh: an existing install of the
   * same version is replaced once the new one is complete); returns the
   * absolute command path. Throws `spawn_failed`.
   */
  async install(entry: RegistryEntry, dist: BinaryDistribution): Promise<string> {
    const unverifiable = unverifiableReason(dist);
    if (unverifiable !== null)
      throw new HubError('spawn_failed', `refusing to install: ${unverifiable}`);
    let target: string;
    let cmdPath: string;
    try {
      target = binaryInstallDir(this.installRoot, entry);
      cmdPath = binaryCommandPath(this.installRoot, entry, dist);
    } catch (error) {
      throw new HubError('spawn_failed', errorText(error));
    }
    if (!isStrictlyInside(this.installRoot, target)) {
      throw new HubError('spawn_failed', `install directory escapes ${this.installRoot}`);
    }
    const kind = archiveKind(dist.archive);
    if (kind === null) throw new HubError('spawn_failed', `unsupported archive ${dist.archive}`);
    await mkdir(this.installRoot, { recursive: true, mode: 0o700 });
    // Same file system as `target`: the final rename is atomic and never EXDEV.
    const staging = await mkdtemp(join(this.installRoot, '.staging-'));
    try {
      this.logger?.info({ kind: entry.id, archive: dist.archive }, 'downloading agent binary');
      const response = await this.fetch(dist.archive, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok)
        throw new HubError('spawn_failed', `download failed: HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const expected = (dist.sha256 ?? '').toLowerCase();
      if (sha256Hex(bytes) !== expected) {
        throw new HubError('spawn_failed', `sha256 mismatch for ${dist.archive}`);
      }
      const archivePath = join(staging, kind === 'zip' ? 'archive.zip' : 'archive.tar');
      await writeFile(archivePath, bytes, { mode: 0o600 });
      const extractDir = join(staging, 'extract');
      await mkdir(extractDir, { recursive: true, mode: 0o700 });
      await (kind === 'zip'
        ? run('unzip', ['-q', archivePath, '-d', extractDir])
        : run('tar', ['-xf', archivePath, '-C', extractDir]));
      const stagedCmd = join(extractDir, relative(target, cmdPath));
      await assertInsideReal(extractDir, stagedCmd, dist.cmd);
      await chmod(stagedCmd, 0o700);
      if (findExecutable(stagedCmd) === null) {
        throw new HubError('spawn_failed', `archive did not contain ${dist.cmd}`);
      }
      await this.swapInto(extractDir, target, join(staging, 'previous'));
      return cmdPath;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Move `ready` to `target`; an existing `target` is moved aside first and restored on failure. */
  private async swapInto(ready: string, target: string, aside: string): Promise<void> {
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const hadPrevious = existsSync(target);
    if (hadPrevious) await rename(target, aside);
    try {
      await rename(ready, target);
    } catch (error) {
      if (hadPrevious) await rename(aside, target).catch(() => undefined);
      throw new HubError('spawn_failed', `could not install into ${target}: ${errorText(error)}`);
    }
  }
}

/** `path` must exist, not be a symlink, and resolve inside `dir`. */
async function assertInsideReal(dir: string, path: string, label: string): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error('is a symlink');
    const [realDir, realPath] = await Promise.all([realpath(dir), realpath(path)]);
    if (!isStrictlyInside(realDir, realPath)) throw new Error('escapes the archive');
  } catch (error) {
    throw new HubError(
      'spawn_failed',
      `archive did not contain a usable ${label} (${errorText(error)})`,
    );
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
