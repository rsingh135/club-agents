/**
 * ACP agent registry: fetch + cache + validate
 * `cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, and map its
 * entries onto `AgentKind`s for the current platform.
 *
 * The registry is remote input that ends up in file-system paths and process
 * launches, so it is validated per entry: `id` / `version` must be single
 * safe path segments, binary `cmd`s must stay inside their install directory,
 * and npx specs are pinned to an exact version. An entry that fails is
 * skipped (and reported), the rest of the registry still loads.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { asKindId, type AgentKind } from '@club-agents/protocol';
import { z } from 'zod';

import type { Logger } from '../../log.js';
import { isPinnedNpmSpec } from '../acp/process.js';

export const PLATFORM_KEYS = [
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-aarch64',
  'linux-x86_64',
  'windows-aarch64',
  'windows-x86_64',
] as const;
export type PlatformKey = (typeof PLATFORM_KEYS)[number];

/**
 * One safe path segment: starts with an alphanumeric (so never `.` / `..`),
 * then alphanumerics, `.`, `_`, `+`, `-`. Used for registry `id` / `version`,
 * which become `<dataDir>/bin/<id>/<version>`.
 */
export const PathSegmentSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/, 'must be a single safe path segment');

export const BinaryDistributionSchema = z.object({
  archive: z.url(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/i)
    .optional(),
  cmd: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
});
export type BinaryDistribution = z.infer<typeof BinaryDistributionSchema>;

export const RegistryEntrySchema = z.object({
  id: PathSegmentSchema,
  name: z.string().min(1),
  version: PathSegmentSchema,
  description: z.string().optional(),
  distribution: z.object({
    npx: z.object({ package: z.string().min(1), args: z.array(z.string()).default([]) }).optional(),
    binary: z.record(z.string(), BinaryDistributionSchema).optional(),
  }),
});
export type RegistryEntry = z.infer<typeof RegistryEntrySchema>;

/** The document shape; entries are validated one by one by {@link parseRegistry}. */
export const RegistryDocumentSchema = z.object({
  version: z.string(),
  agents: z.array(z.unknown()),
});

export interface Registry {
  readonly version: string;
  readonly agents: readonly RegistryEntry[];
}

export interface InvalidRegistryEntry {
  readonly index: number;
  readonly id: unknown;
  readonly reason: string;
}

/**
 * Validate a registry document. Throws `ZodError` when the document itself
 * is malformed; invalid entries are skipped and reported through `onInvalid`.
 */
export function parseRegistry(
  json: unknown,
  onInvalid?: (entry: InvalidRegistryEntry) => void,
): Registry {
  const doc = RegistryDocumentSchema.parse(json);
  const agents: RegistryEntry[] = [];
  doc.agents.forEach((raw, index) => {
    const parsed = RegistryEntrySchema.safeParse(raw);
    if (parsed.success) {
      agents.push(parsed.data);
      return;
    }
    const id = typeof raw === 'object' && raw !== null && 'id' in raw ? raw.id : undefined;
    onInvalid?.({ index, id, reason: z.prettifyError(parsed.error) });
  });
  return { version: doc.version, agents };
}

/** Registry platform key for this host, or `null` when unsupported. */
export function platformKey(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
): PlatformKey | null {
  const os =
    platform === 'darwin'
      ? 'darwin'
      : platform === 'linux'
        ? 'linux'
        : platform === 'win32'
          ? 'windows'
          : null;
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  if (os === null || cpu === null) return null;
  return `${os}-${cpu}`;
}

export interface EntryMappingOptions {
  readonly platform: PlatformKey | null;
  /** Where extracted binaries live: `<installRoot>/<id>/<version>/`. */
  readonly installRoot: string;
  readonly isInstalled: (kind: AgentKind) => boolean;
  /** Entries that cannot be launched safely (unpinnable npx spec, escaping paths). */
  readonly onRejected?: (entry: RegistryEntry, reason: string) => void;
}

/** `true` when `candidate` lies strictly below `dir` (both resolved). */
export function isStrictlyInside(dir: string, candidate: string): boolean {
  const rel = relative(resolve(dir), resolve(candidate));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** `<installRoot>/<id>/<version>`; throws when that would leave `installRoot`. */
export function binaryInstallDir(
  installRoot: string,
  entry: Pick<RegistryEntry, 'id' | 'version'>,
): string {
  const dir = join(installRoot, entry.id, entry.version);
  if (!isStrictlyInside(installRoot, dir) || !isStrictlyInside(join(installRoot, entry.id), dir)) {
    throw new Error(`registry entry ${entry.id}@${entry.version} escapes the install directory`);
  }
  return dir;
}

/** Resolve an entry's `cmd` to an absolute path under its install directory; throws when it escapes. */
export function binaryCommandPath(
  installRoot: string,
  entry: RegistryEntry,
  dist: BinaryDistribution,
): string {
  const dir = binaryInstallDir(installRoot, entry);
  const cmd = dist.cmd.replace(/\\/g, '/');
  if (isAbsolute(cmd)) throw new Error(`registry entry ${entry.id}: cmd must be relative`);
  const path = join(dir, cmd);
  if (!isStrictlyInside(dir, path)) {
    throw new Error(`registry entry ${entry.id}: cmd ${dist.cmd} escapes the install directory`);
  }
  return path;
}

/**
 * Why a binary distribution cannot be installed safely (`null` when it can):
 * the archive must come over https and carry a sha256 to verify.
 */
export function unverifiableReason(dist: BinaryDistribution): string | null {
  if (new URL(dist.archive).protocol !== 'https:') {
    return `archive ${dist.archive} is not served over https`;
  }
  if (dist.sha256 === undefined) return `archive ${dist.archive} has no sha256 to verify`;
  return null;
}

/** The npx spec to run: pinned as given, else `<package>@<entry version>`; `null` when unpinnable. */
export function pinnedNpxPackage(spec: string, version: string | undefined): string | null {
  if (isPinnedNpmSpec(spec)) return spec;
  if (version === undefined) return null;
  const at = spec.lastIndexOf('@');
  const bare = at > 0 ? spec.slice(0, at) : spec;
  const pinned = `${bare}@${version}`;
  return isPinnedNpmSpec(pinned) ? pinned : null;
}

/**
 * Map a registry entry to an `AgentKind`. npx distributions win (portable);
 * binaries are used when there is one for this platform. Returns `null` when
 * nothing launches here.
 */
export function entryToKind(entry: RegistryEntry, options: EntryMappingOptions): AgentKind | null {
  const base = {
    id: asKindId(entry.id),
    name: entry.name,
    version: entry.version,
    ...(entry.description !== undefined && { description: entry.description }),
    source: 'registry' as const,
  };
  if (entry.distribution.npx !== undefined) {
    const pkg = pinnedNpxPackage(entry.distribution.npx.package, entry.version);
    if (pkg === null) {
      options.onRejected?.(entry, `npx package ${entry.distribution.npx.package} is not pinned`);
      return null;
    }
    const kind: AgentKind = {
      ...base,
      launch: {
        type: 'npx',
        package: pkg,
        args: entry.distribution.npx.args,
      },
      installed: false,
    };
    return { ...kind, installed: options.isInstalled(kind) };
  }
  const dist =
    options.platform === null ? undefined : entry.distribution.binary?.[options.platform];
  if (dist === undefined) return null;
  const unverifiable = unverifiableReason(dist);
  if (unverifiable !== null) {
    options.onRejected?.(entry, unverifiable);
    return null;
  }
  let cmd: string;
  try {
    cmd = binaryCommandPath(options.installRoot, entry, dist);
  } catch (error) {
    options.onRejected?.(entry, error instanceof Error ? error.message : String(error));
    return null;
  }
  const kind: AgentKind = {
    ...base,
    launch: {
      type: 'binary',
      cmd,
      args: dist.args,
    },
    ...(dist.env !== undefined && { env: dist.env }),
    installed: false,
  };
  return { ...kind, installed: options.isInstalled(kind) };
}

export const REGISTRY_CACHE_FILE = 'registry.json';
export const REGISTRY_FETCH_TIMEOUT_MS = 5000;

export interface RegistryLoaderOptions {
  readonly url: string;
  /** Directory for the cached copy. */
  readonly cacheDir: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
}

export type RegistryOrigin = 'network' | 'cache' | 'none';

export interface LoadedRegistry {
  readonly registry: Registry | null;
  readonly origin: RegistryOrigin;
}

/** One short line for logs: "timed out after 5s", "HTTP 404", "getaddrinfo ENOTFOUND …". */
function describeFetchError(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return 'request timed out';
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message;
  }
  return String(error);
}

/** Fetch the registry (then cache it); fall back to the cache; else `null`. */
export async function loadRegistry(options: RegistryLoaderOptions): Promise<LoadedRegistry> {
  const cachePath = join(options.cacheDir, REGISTRY_CACHE_FILE);
  const doFetch = options.fetch ?? globalThis.fetch;
  let fetchFailure: string;
  try {
    const response = await doFetch(options.url, {
      signal: AbortSignal.timeout(options.timeoutMs ?? REGISTRY_FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json: unknown = await response.json();
    const registry = parseRegistry(json, (bad) => {
      options.logger?.warn(bad, 'invalid registry entry skipped');
    });
    try {
      writeFileSync(cachePath, JSON.stringify(json), { mode: 0o600 });
    } catch (error) {
      options.logger?.warn({ err: error, cachePath }, 'could not cache registry');
    }
    return { registry, origin: 'network' };
  } catch (error) {
    fetchFailure = describeFetchError(error);
    options.logger?.debug({ err: error, url: options.url }, 'registry fetch failed');
  }
  if (existsSync(cachePath)) {
    try {
      const registry = parseRegistry(JSON.parse(readFileSync(cachePath, 'utf8')), (bad) => {
        options.logger?.warn(bad, 'invalid cached registry entry skipped');
      });
      options.logger?.info(
        { url: options.url, reason: fetchFailure },
        'agent registry unreachable; using the cached agent list',
      );
      return { registry, origin: 'cache' };
    } catch (error) {
      options.logger?.warn({ err: error, cachePath }, 'cached registry unreadable');
    }
  }
  options.logger?.warn(
    { url: options.url, reason: fetchFailure },
    'agent registry unreachable; only the built-in agents are offered',
  );
  return { registry: null, origin: 'none' };
}
