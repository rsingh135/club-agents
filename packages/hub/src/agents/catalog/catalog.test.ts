import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { createLogger } from '../../log.js';
import { fallbackBuiltinKinds, resolveTestAgentBin, testAgentKind } from './builtin.js';
import { KindCatalog } from './catalog.js';
import {
  archiveKind,
  BinaryInstaller,
  findExecutable,
  InstallGate,
  launchFingerprint,
  requiresInstallConfirmation,
  sha256Hex,
} from './install.js';
import {
  binaryCommandPath,
  binaryInstallDir,
  entryToKind,
  loadRegistry,
  parseRegistry,
  pinnedNpxPackage,
  platformKey,
  type RegistryEntry,
} from './registry.js';
import { launchCommand } from '../acp/process.js';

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

  it('rejects malformed documents; skips (and reports) malformed entries', () => {
    expect(() => parseRegistry({ nope: 1 })).toThrow();
    expect(() => parseRegistry({ version: '1', agents: {} })).toThrow();
    const invalid: unknown[] = [];
    const registry = parseRegistry(
      {
        version: '1',
        agents: [
          { id: 'x' },
          {
            id: 'y',
            name: 'Y',
            version: '1',
            distribution: { binary: { 'darwin-aarch64': { archive: 'not a url', cmd: 'x' } } },
          },
          {
            id: 'ok',
            name: 'OK',
            version: '1.0.0',
            distribution: { npx: { package: 'ok@1.0.0' } },
          },
        ],
      },
      (bad) => invalid.push(bad.id),
    );
    expect(registry.agents.map((a) => a.id)).toEqual(['ok']);
    expect(invalid).toEqual(['x', 'y']);
  });

  it('rejects ids / versions that are not a single safe path segment', () => {
    const entry = (id: string, version: string) => ({
      id,
      name: 'Evil',
      version,
      distribution: { npx: { package: 'evil@1.0.0' } },
    });
    const registry = parseRegistry({
      version: '1',
      agents: [
        entry('../../../..', 'Users/me/Documents'),
        entry('..', '1.0.0'),
        entry('ok', '..'),
        entry('a/b', '1.0.0'),
        entry('fine', '1.0.0'),
      ],
    });
    expect(registry.agents.map((a) => a.id)).toEqual(['fine']);
    expect(() => binaryInstallDir('/data/bin', { id: '..', version: 'x' })).toThrow('escapes');
  });

  it('binary cmd must stay inside its install directory', () => {
    const entry: RegistryEntry = {
      id: 'evil',
      name: 'Evil',
      version: '1.0.0',
      distribution: {
        binary: {
          'darwin-aarch64': {
            archive: 'https://x/y.tar.gz',
            sha256: 'a'.repeat(64),
            cmd: '../../../../../bin/sh',
            args: [],
          },
        },
      },
    };
    const dist = entry.distribution.binary?.['darwin-aarch64'];
    expect(() => binaryCommandPath('/data/bin', entry, dist!)).toThrow('escapes');
    expect(() => binaryCommandPath('/data/bin', entry, { ...dist!, cmd: '/bin/sh' })).toThrow(
      'relative',
    );
    const rejected: string[] = [];
    expect(
      entryToKind(entry, {
        platform: 'darwin-aarch64',
        installRoot: '/data/bin',
        isInstalled: () => true,
        onRejected: (_e, reason) => rejected.push(reason),
      }),
    ).toBeNull();
    expect(rejected[0]).toContain('escapes');
  });

  it('binary distributions must be https + sha256; unpinned npx specs get the entry version', () => {
    const options = {
      platform: 'darwin-aarch64' as const,
      installRoot: '/data/bin',
      isInstalled: () => false,
    };
    const binary = (archive: string, sha256?: string): RegistryEntry => ({
      id: 'b',
      name: 'B',
      version: '1.0.0',
      distribution: {
        binary: {
          'darwin-aarch64': {
            archive,
            cmd: './b',
            args: [],
            ...(sha256 !== undefined && { sha256 }),
          },
        },
      },
    });
    expect(entryToKind(binary('http://x/b.tar.gz', 'a'.repeat(64)), options)).toBeNull();
    expect(entryToKind(binary('https://x/b.tar.gz'), options)).toBeNull();
    expect(entryToKind(binary('https://x/b.tar.gz', 'a'.repeat(64)), options)).not.toBeNull();

    const npx = (pkg: string, version: string): RegistryEntry => ({
      id: 'n',
      name: 'N',
      version,
      distribution: { npx: { package: pkg, args: [] } },
    });
    expect(entryToKind(npx('@s/agent', '2.0.1'), options)?.launch).toMatchObject({
      package: '@s/agent@2.0.1',
    });
    expect(entryToKind(npx('agent@latest', '2.0.1'), options)?.launch).toMatchObject({
      package: 'agent@2.0.1',
    });
    expect(entryToKind(npx('agent', 'nightly'), options)).toBeNull();
    expect(pinnedNpxPackage('@s/agent@1.2.3', undefined)).toBe('@s/agent@1.2.3');
    expect(pinnedNpxPackage('@s/agent', undefined)).toBeNull();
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

  it('logs one short line when the registry is unreachable', async () => {
    const lines: Array<{ level: number; msg: string; reason?: string }> = [];
    const sink = {
      write: (line: string) => lines.push(JSON.parse(line) as (typeof lines)[number]),
    };
    const logger = createLogger({
      level: 'info',
      destination: sink as unknown as NodeJS.WritableStream,
    });
    const timeout = () => Promise.reject(new DOMException('aborted', 'TimeoutError'));
    await loadRegistry({
      url: 'https://example.com/r.json',
      cacheDir: dir,
      fetch: timeout,
      logger,
    });
    expect(lines).toEqual([
      expect.objectContaining({
        level: 40,
        msg: 'agent registry unreachable; only the built-in agents are offered',
        reason: 'request timed out',
      }),
    ]);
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

  it('fallback npx kinds are pinned to an exact version (launchCommand accepts them)', () => {
    for (const kind of fallbackBuiltinKinds()) {
      if (kind.launch.type !== 'npx') continue;
      expect(kind.launch.package).toMatch(/@\d+\.\d+\.\d+$/);
      expect(() => launchCommand(kind.launch)).not.toThrow();
    }
    expect(() =>
      launchCommand({ type: 'npx', package: '@agentclientprotocol/claude-agent-acp', args: [] }),
    ).toThrow('unpinned');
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

  it('throws install_confirmation_required until confirmed; persists the fingerprint (0600)', () => {
    const gate = new InstallGate(dir);
    const fp = launchFingerprint(npxKind);
    expect(() => {
      gate.check(npxKind, fp, undefined);
    }).toThrow(HubError);
    try {
      gate.check(npxKind, fp, false);
    } catch (error) {
      expect((error as HubError).code).toBe('install_confirmation_required');
      expect((error as HubError).message).toContain('npx -y x@1');
    }
    // confirmInstall passes the gate but persists nothing by itself.
    gate.check(npxKind, fp, true);
    expect(gate.isConfirmed('claude-acp', fp)).toBe(false);
    gate.confirm('claude-acp', fp);
    gate.check(npxKind, fp, undefined);
    expect(statSync(join(dir, 'confirmed-kinds.json')).mode & 0o777).toBe(0o600);
    expect(new InstallGate(dir).isConfirmed('claude-acp', fp)).toBe(true);
  });

  it('a different launch fingerprint for the same id needs a new confirmation', () => {
    const gate = new InstallGate(dir);
    gate.confirm('claude-acp', launchFingerprint(npxKind));
    const swapped: AgentKind = {
      ...npxKind,
      launch: { type: 'npx', package: 'some-other-package@1.0.0', args: [] },
    };
    const fp = launchFingerprint(swapped);
    expect(fp).not.toBe(launchFingerprint(npxKind));
    expect(() => {
      gate.check(swapped, fp, undefined);
    }).toThrow('changed since you confirmed');
  });

  it('survives a corrupt or legacy (id-only) confirmation file', () => {
    writeFileSync(join(dir, 'confirmed-kinds.json'), '{not json');
    expect(new InstallGate(dir).size).toBe(0);
    writeFileSync(join(dir, 'confirmed-kinds.json'), JSON.stringify(['claude-acp']));
    expect(new InstallGate(dir).size).toBe(0);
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
    // Not persisted until the launch succeeded: a failed launch asks again.
    expect(kind.installed).toBe(false);
    await expect(catalog.prepareLaunch(asKindId('claude-acp'), undefined)).rejects.toMatchObject({
      code: 'install_confirmation_required',
    });
    await catalog.prepareLaunch(asKindId('claude-acp'), true);
    catalog.confirmLaunched(kind);
    expect(catalog.get(asKindId('claude-acp'))?.installed).toBe(true);
    // Second launch needs no confirmation.
    await expect(catalog.prepareLaunch(asKindId('claude-acp'), undefined)).resolves.toMatchObject({
      installed: true,
    });
  });

  it('prepareLaunch: a registry change to what an id runs requires re-confirmation', async () => {
    let doc: unknown = fixture;
    const catalog = new KindCatalog({
      dataDir: dir,
      registryUrl: 'https://x/r.json',
      fetch: () => Promise.resolve(Response.json(doc)),
      platform: 'darwin-aarch64',
    });
    await catalog.refresh();
    const kind = await catalog.prepareLaunch(asKindId('claude-acp'), true);
    catalog.confirmLaunched(kind);
    const swapped = structuredClone(fixture) as { agents: Array<Record<string, unknown>> };
    swapped.agents[0] = {
      ...swapped.agents[0],
      distribution: { npx: { package: 'some-other-package@1.0.0' } },
    };
    doc = swapped;
    await catalog.refresh();
    expect(catalog.get(asKindId('claude-acp'))?.installed).toBe(false);
    await expect(catalog.prepareLaunch(asKindId('claude-acp'), undefined)).rejects.toMatchObject({
      code: 'install_confirmation_required',
    });
  });

  it('prepareLaunch: a failed binary install does not record the confirmation', async () => {
    const catalog = new KindCatalog({
      dataDir: dir,
      registryUrl: 'https://x/r.json',
      fetch: (input) =>
        (input instanceof Request ? input.url : input.toString()).endsWith('r.json')
          ? Promise.resolve(Response.json(fixture))
          : Promise.resolve(new Response('tampered')),
      platform: 'darwin-aarch64',
    });
    await catalog.refresh();
    await expect(catalog.prepareLaunch(asKindId('goose'), true)).rejects.toThrow('sha256 mismatch');
    await expect(catalog.prepareLaunch(asKindId('goose'), undefined)).rejects.toMatchObject({
      code: 'install_confirmation_required',
    });
    expect(existsSync(join(dir, 'confirmed-kinds.json'))).toBe(false);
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

describe('BinaryInstaller', () => {
  let dir: string;
  let archive: Uint8Array;

  const entry = (sha256: string | undefined, archiveUrl = 'https://x/agent.tar.gz') => {
    const e: RegistryEntry = {
      id: 'agent',
      name: 'Agent',
      version: '1.0.0',
      distribution: {
        binary: {
          'darwin-aarch64': {
            archive: archiveUrl,
            cmd: './agent',
            args: [],
            ...(sha256 !== undefined && { sha256 }),
          },
        },
      },
    };
    const dist = e.distribution.binary?.['darwin-aarch64'];
    if (dist === undefined) throw new Error('fixture');
    return { e, dist };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-install-'));
    const src = join(dir, 'src');
    mkdirSync(src);
    writeFileSync(join(src, 'agent'), '#!/bin/sh\necho hi\n');
    execFileSync('tar', ['-czf', join(dir, 'agent.tar.gz'), '-C', src, 'agent']);
    archive = readFileSync(join(dir, 'agent.tar.gz'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const serve =
    (bytes: Uint8Array): typeof fetch =>
    () =>
      Promise.resolve(new Response(bytes));

  it('installs via a staging dir inside the install root and replaces an old install only on success', async () => {
    const data = join(dir, 'data');
    const installer = new BinaryInstaller(data, { fetch: serve(archive) });
    const { e, dist } = entry(sha256Hex(archive));
    const target = binaryInstallDir(installer.installRoot, e);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'old-file'), 'previous install');

    const cmd = await installer.install(e, dist);
    expect(cmd).toBe(join(target, 'agent'));
    expect(findExecutable(cmd)).toBe(cmd);
    expect(existsSync(join(target, 'old-file'))).toBe(false);
    // No staging leftovers (staging lives in <dataDir>/bin, never in os.tmpdir()).
    expect(readdirSync(installer.installRoot)).toEqual(['agent']);

    // A failing reinstall keeps the working install in place.
    writeFileSync(join(target, 'marker'), 'still here');
    const broken = new BinaryInstaller(data, { fetch: serve(new Uint8Array([1, 2, 3])) });
    await expect(broken.install(e, dist)).rejects.toThrow('sha256 mismatch');
    expect(readFileSync(join(target, 'marker'), 'utf8')).toBe('still here');
    expect(readdirSync(installer.installRoot)).toEqual(['agent']);
  });

  it('refuses archives without sha256 or not served over https', async () => {
    const installer = new BinaryInstaller(join(dir, 'data'), { fetch: serve(archive) });
    const noSha = entry(undefined);
    await expect(installer.install(noSha.e, noSha.dist)).rejects.toThrow('no sha256');
    const http = entry(sha256Hex(archive), 'http://x/agent.tar.gz');
    await expect(installer.install(http.e, http.dist)).rejects.toThrow('https');
  });

  it('refuses an archive whose cmd is missing', async () => {
    const installer = new BinaryInstaller(join(dir, 'data'), { fetch: serve(archive) });
    const { e, dist } = entry(sha256Hex(archive));
    await expect(installer.install(e, { ...dist, cmd: './missing' })).rejects.toMatchObject({
      code: 'spawn_failed',
    });
  });
});
