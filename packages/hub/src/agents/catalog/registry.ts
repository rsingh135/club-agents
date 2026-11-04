/**
 * ACP agent registry: fetch + cache + validate
 * `cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, and map its
 * entries onto `AgentKind`s for the current platform.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { asKindId, type AgentKind } from '@club-agents/protocol';
import { z } from 'zod';

import type { Logger } from '../../log.js';

export const PLATFORM_KEYS = [
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-aarch64',
  'linux-x86_64',
  'windows-aarch64',
  'windows-x86_64',
] as const;
export type PlatformKey = (typeof PLATFORM_KEYS)[number];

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
  id: z.string().min(1).max(200),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  distribution: z.object({
    npx: z.object({ package: z.string().min(1), args: z.array(z.string()).default([]) }).optional(),
    binary: z.record(z.string(), BinaryDistributionSchema).optional(),
  }),
});
export type RegistryEntry = z.infer<typeof RegistryEntrySchema>;

export const RegistrySchema = z.object({
  version: z.string(),
  agents: z.array(RegistryEntrySchema),
});
export type Registry = z.infer<typeof RegistrySchema>;

/** Validate a registry document. Throws `ZodError`. */
export function parseRegistry(json: unknown): Registry {
  return RegistrySchema.parse(json);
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
}

export function binaryInstallDir(
  installRoot: string,
  entry: Pick<RegistryEntry, 'id' | 'version'>,
): string {
  return join(installRoot, entry.id, entry.version);
}

/** Resolve an entry's `cmd` to an absolute path under its install directory. */
export function binaryCommandPath(
  installRoot: string,
  entry: RegistryEntry,
  dist: BinaryDistribution,
): string {
  return join(binaryInstallDir(installRoot, entry), dist.cmd.replace(/\\/g, '/'));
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
    const kind: AgentKind = {
      ...base,
      launch: {
        type: 'npx',
        package: entry.distribution.npx.package,
        args: entry.distribution.npx.args,
      },
      installed: false,
    };
    return { ...kind, installed: options.isInstalled(kind) };
  }
  const dist =
    options.platform === null ? undefined : entry.distribution.binary?.[options.platform];
  if (dist === undefined) return null;
  const kind: AgentKind = {
    ...base,
    launch: {
      type: 'binary',
      cmd: binaryCommandPath(options.installRoot, entry, dist),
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

/** Fetch the registry (then cache it); fall back to the cache; else `null`. */
export async function loadRegistry(options: RegistryLoaderOptions): Promise<LoadedRegistry> {
  const cachePath = join(options.cacheDir, REGISTRY_CACHE_FILE);
  const doFetch = options.fetch ?? globalThis.fetch;
  try {
    const response = await doFetch(options.url, {
      signal: AbortSignal.timeout(options.timeoutMs ?? REGISTRY_FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json: unknown = await response.json();
    const registry = parseRegistry(json);
    try {
      writeFileSync(cachePath, JSON.stringify(json), { mode: 0o600 });
    } catch (error) {
      options.logger?.warn({ err: error, cachePath }, 'could not cache registry');
    }
    return { registry, origin: 'network' };
  } catch (error) {
    options.logger?.warn({ err: error, url: options.url }, 'registry fetch failed');
  }
  if (existsSync(cachePath)) {
    try {
      const registry = parseRegistry(JSON.parse(readFileSync(cachePath, 'utf8')));
      return { registry, origin: 'cache' };
    } catch (error) {
      options.logger?.warn({ err: error, cachePath }, 'cached registry unreadable');
    }
  }
  return { registry: null, origin: 'none' };
}
