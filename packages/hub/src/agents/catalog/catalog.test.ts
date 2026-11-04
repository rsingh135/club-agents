import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asKindId, type AgentKind } from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HubError } from '../../errors.js';
import { resolveTestAgentBin, testAgentKind } from './builtin.js';
import { KindCatalog } from './catalog.js';
import {
  archiveKind,
  findExecutable,
  InstallGate,
  requiresInstallConfirmation,
} from './install.js';
import {
  binaryCommandPath,
  entryToKind,
  loadRegistry,
  parseRegistry,
  platformKey,
} from './registry.js';

const fixtureUrl = new URL('./__fixtures__/registry.json', import.meta.url);
const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));

function fakeFetch(body: unknown, status = 200): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
}

const offline: typeof fetch = () => Promise.reject(new Error('offline'));

describe('registry parsing', () => {
  it('validates the fixture and tolerates extra fields', () => {
    const registry = parseRegistry(fixture);
    expect(registry.agents.map((a) => a.id)).toEqual([
      'claude-acp',
      'gemini',
      'goose',
      'windows-only',
    ]);
    expect(registry.agents[0]?.distribution.npx).toEqual({
      package: '@agentclientprotocol/claude-agent-acp@0.100.0',
      args: [],
    });
    expect(registry.agents[2]?.distribution.binary?.['linux-x86_64']?.env).toEqual({
      GOOSE_MODE: 'acp',
    });
  });

  it('rejects malformed documents', () => {
    expect(() => parseRegistry({ version: '1', agents: [{ id: 'x' }] })).toThrow();
    expect(() =>
      parseRegistry({
        version: '1',
        agents: [
          {
            id: 'x',
            name: 'X',
            version: '1',
            distribution: { binary: { 'darwin-aarch64': { archive: 'not a url', cmd: 'x' } } },
          },
        ],
      }),
    ).toThrow();
  });

  it('maps platform keys', () => {
    expect(platformKey('darwin', 'arm64')).toBe('darwin-aarch64');
    expect(platformKey('linux', 'x64')).toBe('linux-x86_64');
    expect(platformKey('win32', 'x64')).toBe('windows-x86_64');
    expect(platformKey('freebsd', 'x64')).toBeNull();
    expect(platformKey('darwin', 'ia32')).toBeNull();
  });

  it('maps entries to AgentKinds for the current platform', () => {
    const registry = parseRegistry(fixture);
    const options = {
      platform: 'darwin-aarch64' as const,
      installRoot: '/data/bin',
      isInstalled: () => false,
    };
    const claude = entryToKind(registry.agents[0]!, options);
    expect(claude).toMatchObject({
      id: 'claude-acp',
      source: 'registry',
      launch: { type: 'npx', package: '@agentclientprotocol/claude-agent-acp@0.100.0', args: [] },
      installed: false,
    });
    const gemini = entryToKind(registry.agents[1]!, options);
    expect(gemini?.launch).toEqual({
      type: 'npx',
      package: '@google/gemini-cli@0.67.0',
      args: ['--acp'],
    });
    const goose = entryToKind(registry.agents[2]!, options);
    expect(goose?.launch).toEqual({
      type: 'binary',
      cmd: '/data/bin/goose/1.57.0/goose',
      args: ['acp'],
    });
    expect(goose?.env).toBeUndefined();
    expect(entryToKind(registry.agents[2]!, { ...options, platform: 'linux-x86_64' })?.env).toEqual(
      { GOOSE_MODE: 'acp' },
    );
    expect(entryToKind(registry.agents[3]!, options)).toBeNull();
    expect(entryToKind(registry.agents[2]!, { ...options, platform: null })).toBeNull();
    expect(
      binaryCommandPath('/r', registry.agents[2]!, {
        archive: 'https://x/y.zip',
        cmd: '.\\goose-package\\goose.exe',
        args: [],
      }),
    ).toBe('/r/goose/1.57.0/goose-package/goose.exe');
  });
});

describe('loadRegistry', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-registry-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('fetches, caches (0600) and falls back to the cache when offline', async () => {
    const first = await loadRegistry({
      url: 'https://example.com/r.json',
      cacheDir: dir,
      fetch: fakeFetch(fixture),
    });
    expect(first.origin).toBe('network');
    expect(first.registry?.agents).toHaveLength(4);
    expect(statSync(join(dir, 'registry.json')).mode & 0o777).toBe(0o600);
    const second = await loadRegistry({
      url: 'https://example.com/r.json',
      cacheDir: dir,
      fetch: offline,
    });
    expect(second.origin).toBe('cache');
    expect(second.registry?.agents).toHaveLength(4);
  });

  it('returns none when offline without a cache, or when the payload is invalid', async () => {
    expect(
      await loadRegistry({ url: 'https://example.com/r.json', cacheDir: dir, fetch: offline }),
    ).toEqual({ registry: null, origin: 'none' });
    expect(
      (
        await loadRegistry({
          url: 'https://example.com/r.json',
          cacheDir: dir,
          fetch: fakeFetch({ nope: 1 }),
        })
      ).origin,
    ).toBe('none');
    expect(
      (
        await loadRegistry({
          url: 'https://example.com/r.json',
          cacheDir: dir,
          fetch: fakeFetch(fixture, 500),
        })
      ).origin,
    ).toBe('none');
    expect(existsSync(join(dir, 'registry.json'))).toBe(false);
  });
});

describe('builtin kinds', () => {
  it('resolves the test agent bin through the workspace', () => {
    const bin = resolveTestAgentBin();
    expect(bin).toMatch(/test-agent\/dist\/bin\.js$/);
    const kind = testAgentKind('/usr/bin/node');
    expect(kind.launch).toEqual({ type: 'command', cmd: '/usr/bin/node', args: [bin] });
    expect(kind.installed).toBe(existsSync(bin ?? ''));
  });
});

describe('install gate', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-gate-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const npxKind: AgentKind = {
    id: asKindId('claude-acp'),
    name: 'Claude',
    source: 'registry',
    launch: { type: 'npx', package: 'x@1', args: [] },
    installed: false,
  };

  it('requires confirmation for npx / registry binaries, never for builtin commands', () => {
    expect(requiresInstallConfirmation(npxKind)).toBe(true);
    expect(
      requiresInstallConfirmation({
        ...npxKind,
        source: 'registry',
        launch: { type: 'binary', cmd: '/x', args: [] },
      }),
    ).toBe(true);
    expect(
      requiresInstallConfirmation({
        ...npxKind,
        source: 'builtin',
        launch: { type: 'binary', cmd: 'gemini', args: [] },
      }),
    ).toBe(false);
    expect(requiresInstallConfirmation(testAgentKind())).toBe(false);
  });

  it('throws install_confirmation_required once, then persists the confirmation (0600)', () => {
    const gate = new InstallGate(dir);
    expect(() => {
      gate.check(npxKind, undefined);
    }).toThrow(HubError);
    try {
      gate.check(npxKind, false);
    } catch (error) {
      expect((error as HubError).code).toBe('install_confirmation_required');
    }
    gate.check(npxKind, true);
    gate.check(npxKind, undefined);
    expect(statSync(join(dir, 'confirmed-kinds.json')).mode & 0o777).toBe(0o600);
    expect(new InstallGate(dir).isConfirmed('claude-acp')).toBe(true);
  });

  it('survives a corrupt confirmation file', () => {
    writeFileSync(join(dir, 'confirmed-kinds.json'), '{not json');
    expect(new InstallGate(dir).confirmedIds.size).toBe(0);
  });

  it('helpers: archiveKind + findExecutable', () => {
    expect(archiveKind('https://x/y.tar.bz2')).toBe('tar');
    expect(archiveKind('https://x/y.tgz')).toBe('tar');
    expect(archiveKind('https://x/y.zip')).toBe('zip');
    expect(archiveKind('https://x/y.exe')).toBeNull();
    expect(findExecutable(process.execPath)).toBe(process.execPath);
    expect(findExecutable('definitely-not-a-real-binary-xyz')).toBeNull();
    const script = join(dir, 'tool');
    writeFileSync(script, '#!/bin/sh\n');
    chmodSync(script, 0o700);
    expect(findExecutable('tool', { PATH: `/nonexistent:${dir}` })).toBe(script);
  });
});

describe('KindCatalog', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-catalog-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('online: registry kinds for this platform + test-agent; fallback builtins hidden', async () => {
    const catalog = new KindCatalog({
      dataDir: dir,
      registryUrl: 'https://x/r.json',
      fetch: fakeFetch(fixture),
      platform: 'darwin-aarch64',
    });
    const kinds = await catalog.refresh();
    expect(catalog.registryOrigin).toBe('network');
    expect(kinds.map((k) => k.id).sort()).toEqual(['claude-acp', 'gemini', 'goose', 'test-agent']);
    expect(catalog.get(asKindId('goose'))?.installed).toBe(false);
    expect(catalog.get(asKindId('claude-acp'))?.installed).toBe(false);
  });

  it('offline without cache: builtin fallbacks + test-agent', async () => {
    const catalog = new KindCatalog({
      dataDir: dir,
      registryUrl: 'https://x/r.json',
      fetch: offline,
      platform: 'darwin-aarch64',
    });
    const kinds = await catalog.refresh();
    expect(catalog.registryOrigin).toBe('none');
    expect(kinds.map((k) => k.id).sort()).toEqual([
      'claude-code',
      'codex',
      'gemini-cli',
      'test-agent',
    ]);
    expect(kinds.find((k) => k.id === 'gemini-cli')?.installed).toBe(
      findExecutable('gemini') !== null,
    );
  });

  it('prepareLaunch: unknown kind, confirmation gate, then installed flag flips for npx kinds', async () => {
    const catalog = new KindCatalog({
      dataDir: dir,
      registryUrl: 'https://x/r.json',
      fetch: fakeFetch(fixture),
      platform: 'darwin-aarch64',
    });
    await catalog.refresh();
    await expect(catalog.prepareLaunch(asKindId('nope'), true)).rejects.toMatchObject({
      code: 'unknown_kind',
    });
    await expect(catalog.prepareLaunch(asKindId('claude-acp'), undefined)).rejects.toMatchObject({
      code: 'install_confirmation_required',
    });
    const kind = await catalog.prepareLaunch(asKindId('claude-acp'), true);
    expect(kind.installed).toBe(true);
    expect(catalog.get(asKindId('claude-acp'))?.installed).toBe(true);
    // Second launch needs no confirmation.
    await expect(catalog.prepareLaunch(asKindId('claude-acp'), undefined)).resolves.toMatchObject({
      installed: true,
    });
  });

  it('prepareLaunch: test-agent needs no confirmation; a missing binary is spawn_failed', async () => {
    const missing: AgentKind = {
      ...testAgentKind(),
      id: asKindId('ghost'),
      launch: { type: 'command', cmd: '/nonexistent/node', args: [] },
      installed: false,
    };
    const catalog = new KindCatalog({
      dataDir: dir,
      registryUrl: 'https://x/r.json',
      fetch: offline,
      platform: 'darwin-aarch64',
      builtins: [testAgentKind(), missing],
    });
    await catalog.refresh();
    await expect(catalog.prepareLaunch(asKindId('test-agent'), undefined)).resolves.toMatchObject({
      id: 'test-agent',
    });
    await expect(catalog.prepareLaunch(asKindId('ghost'), true)).rejects.toMatchObject({
      code: 'spawn_failed',
    });
  });
});
