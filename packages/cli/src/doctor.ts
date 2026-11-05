/**
 * `club-agents doctor`: environment checks. `runDoctor` gathers facts through
 * injected probes (PATH lookup, `--version`, fetch, fs) into a `DoctorReport`;
 * `formatDoctorReport` renders it. Nothing here mutates the machine.
 */
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import { tokenPath, type HubConfig } from '@club-agents/hub';
import { z } from 'zod';

import { runningHubPorts } from './db.js';
import { resolveWebDist } from './web-dist.js';

export const MIN_NODE_MAJOR = 26;
export const AGENT_CLIS = ['claude', 'codex', 'gemini', 'grok', 'goose', 'opencode'] as const;
export type AgentCli = (typeof AGENT_CLIS)[number];
export const REGISTRY_TIMEOUT_MS = 5_000;
export const VERSION_TIMEOUT_MS = 8_000;

export type DoctorStatus = 'ok' | 'info' | 'warn' | 'fail';

export interface DoctorCheck {
  readonly id: string;
  readonly label: string;
  readonly status: DoctorStatus;
  readonly detail: string;
}

export interface DoctorReport {
  readonly checks: readonly DoctorCheck[];
  /** `true` when no check failed. */
  readonly ok: boolean;
  readonly detectedAgentClis: readonly AgentCli[];
}

export interface DoctorDeps {
  readonly nodeVersion: string;
  readonly env: NodeJS.ProcessEnv;
  /** Absolute path of `cmd` on PATH, or `null`. */
  readonly which: (cmd: string) => string | null;
  /** First line of `<path> --version`, or `null` when it fails. */
  readonly version: (path: string) => Promise<string | null>;
  readonly fetch: typeof fetch;
  readonly exists: (path: string) => boolean;
  readonly stat: (path: string) => { isDirectory(): boolean; mode: number; size: number } | null;
  readonly writable: (path: string) => boolean;
  /** Default web dist (used when the config did not name one). */
  readonly webDist: () => string | null;
  /** Ports with a `<dataDir>/run/<port>.token`. */
  readonly runTokens: (dataDir: string) => number[];
}

const RegistryShape = z.object({ agents: z.array(z.unknown()) });

export function findOnPath(cmd: string, env: NodeJS.ProcessEnv): string | null {
  const path = env['PATH'] ?? env['Path'] ?? '';
  const exts =
    process.platform === 'win32' ? (env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue;
    for (const ext of exts) {
      const candidate = join(dir, cmd + ext);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

const execFileAsync = promisify(execFile);

async function versionOf(path: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(path, ['--version'], {
      timeout: VERSION_TIMEOUT_MS,
      encoding: 'utf8',
      windowsHide: true,
    });
    const line = `${stdout}\n${stderr}`
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '');
    return line === undefined ? null : line.slice(0, 80);
  } catch {
    return null;
  }
}

export function productionDoctorDeps(): DoctorDeps {
  return {
    nodeVersion: process.version,
    env: process.env,
    which: (cmd) => findOnPath(cmd, process.env),
    version: versionOf,
    fetch: globalThis.fetch,
    exists: existsSync,
    stat: (path) => {
      try {
        return statSync(path);
      } catch {
        return null;
      }
    },
    writable: (path) => {
      try {
        accessSync(path, constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    webDist: () => resolveWebDist().path,
    runTokens: runningHubPorts,
  };
}

export function nodeMajor(version: string): number {
  const match = /^v?(\d+)/.exec(version);
  return match?.[1] === undefined ? 0 : Number.parseInt(match[1], 10);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit] ?? 'TB'}`;
}

function checkNode(deps: DoctorDeps): DoctorCheck {
  const major = nodeMajor(deps.nodeVersion);
  const ok = major >= MIN_NODE_MAJOR;
  return {
    id: 'node',
    label: 'Node.js',
    status: ok ? 'ok' : 'fail',
    detail: ok
      ? `${deps.nodeVersion} (>= ${MIN_NODE_MAJOR} required)`
      : `${deps.nodeVersion} is too old; club-agents needs Node >= ${MIN_NODE_MAJOR} (node:sqlite)`,
  };
}

async function checkAgentCli(cli: AgentCli, deps: DoctorDeps): Promise<DoctorCheck> {
  const path = deps.which(cli);
  if (path === null) {
    return { id: `cli:${cli}`, label: cli, status: 'info', detail: 'not on PATH' };
  }
  const version = await deps.version(path);
  return {
    id: `cli:${cli}`,
    label: cli,
    status: 'ok',
    detail: version === null ? `${path} (version unknown)` : `${path} — ${version}`,
  };
}

async function checkRegistry(url: string, deps: DoctorDeps): Promise<DoctorCheck> {
  const base = { id: 'registry', label: 'ACP registry' };
  try {
    const res = await deps.fetch(url, {
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!res.ok) {
      return { ...base, status: 'warn', detail: `${url} answered HTTP ${res.status}` };
    }
    const parsed = RegistryShape.safeParse(await res.json());
    if (!parsed.success) {
      return { ...base, status: 'warn', detail: `${url} is not a registry document` };
    }
    return { ...base, status: 'ok', detail: `${url} — ${parsed.data.agents.length} agents` };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ...base,
      status: 'warn',
      detail: `unreachable (${reason}); the hub falls back to its cache or builtin kinds`,
    };
  }
}

function modeString(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, '0');
}

function checkDataDir(config: HubConfig, deps: DoctorDeps): DoctorCheck[] {
  const dir = config.dataDir;
  const base = { id: 'dataDir', label: 'Data dir' };
  const stat = deps.stat(dir);
  if (stat === null) {
    return [
      { ...base, status: 'info', detail: `${dir} does not exist yet (created 0700 on start)` },
    ];
  }
  if (!stat.isDirectory()) {
    return [{ ...base, status: 'fail', detail: `${dir} exists but is not a directory` }];
  }
  if (!deps.writable(dir)) {
    return [{ ...base, status: 'fail', detail: `${dir} is not writable` }];
  }
  const mode = modeString(stat.mode);
  const checks: DoctorCheck[] = [
    mode === '0700'
      ? { ...base, status: 'ok', detail: `${dir} (mode 0700, writable)` }
      : {
          ...base,
          status: 'warn',
          detail: `${dir} has mode ${mode}; expected 0700 (the hub tightens it on start)`,
        },
  ];
  const db = deps.stat(join(dir, 'hub.db'));
  if (db !== null) {
    checks.push({
      id: 'db',
      label: 'Database',
      status: 'info',
      detail: `${join(dir, 'hub.db')} (${formatBytes(db.size)})`,
    });
  }
  const ports = deps.runTokens(dir);
  if (ports.length > 0) {
    checks.push({
      id: 'running',
      label: 'Hub running',
      status: 'info',
      detail: `run token for port ${ports.join(', ')} (${tokenPath(dir, ports[0] ?? 0)}); a crashed hub leaves one behind`,
    });
  }
  return checks;
}

function checkWebDist(config: HubConfig, deps: DoctorDeps): DoctorCheck {
  const base = { id: 'web', label: 'Web app' };
  const dist = config.webDist ?? deps.webDist();
  if (dist !== null && deps.exists(join(dist, 'index.html'))) {
    return { ...base, status: 'ok', detail: dist };
  }
  return {
    ...base,
    status: 'warn',
    detail:
      dist === null
        ? 'not built; run `pnpm --filter @club-agents/web build` (the hub serves a placeholder page)'
        : `${dist} has no index.html; run \`pnpm --filter @club-agents/web build\``,
  };
}

export async function runDoctor(config: HubConfig, deps: DoctorDeps): Promise<DoctorReport> {
  const [clis, registry] = await Promise.all([
    Promise.all(AGENT_CLIS.map((cli) => checkAgentCli(cli, deps))),
    checkRegistry(config.registryUrl, deps),
  ]);
  const checks: DoctorCheck[] = [
    checkNode(deps),
    ...clis,
    registry,
    ...checkDataDir(config, deps),
    checkWebDist(config, deps),
  ];
  return {
    checks,
    ok: checks.every((c) => c.status !== 'fail'),
    detectedAgentClis: AGENT_CLIS.filter((cli, i) => clis[i]?.status === 'ok'),
  };
}

const STATUS_TAG: Readonly<Record<DoctorStatus, string>> = {
  ok: 'ok  ',
  info: '--  ',
  warn: 'warn',
  fail: 'FAIL',
};

export function formatDoctorReport(report: DoctorReport): string {
  const width = Math.max(...report.checks.map((c) => c.label.length));
  const lines = report.checks.map(
    (c) => `  ${STATUS_TAG[c.status]}  ${c.label.padEnd(width)}  ${c.detail}`,
  );
  const fails = report.checks.filter((c) => c.status === 'fail').length;
  const warns = report.checks.filter((c) => c.status === 'warn').length;
  const agents =
    report.detectedAgentClis.length === 0
      ? 'No agent CLIs on PATH (the built-in test-agent still works).'
      : `${report.detectedAgentClis.length} agent CLI${report.detectedAgentClis.length === 1 ? '' : 's'} on PATH: ${report.detectedAgentClis.join(', ')}.`;
  const verdict =
    fails > 0
      ? `${fails} problem${fails === 1 ? '' : 's'} found.`
      : warns > 0
        ? `No blocking problems; ${warns} warning${warns === 1 ? '' : 's'}.`
        : 'All checks passed.';
  return ['club-agents doctor', '', ...lines, '', agents, verdict, ''].join('\n');
}
