import { resolveConfig } from '@club-agents/hub';
import { describe, expect, it } from 'vitest';

import {
  AGENT_CLIS,
  findOnPath,
  formatBytes,
  formatDoctorReport,
  nodeMajor,
  runDoctor,
  type DoctorDeps,
} from './doctor.js';

const config = resolveConfig({
  dataDir: '/home/me/.club-agents',
  registryUrl: 'https://registry.test/registry.json',
  webDist: null,
});

function deps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    nodeVersion: 'v26.0.0',
    env: {},
    which: (cmd) => (cmd === 'claude' || cmd === 'codex' ? `/usr/local/bin/${cmd}` : null),
    version: (path) => Promise.resolve(path.endsWith('claude') ? '2.1.0 (Claude Code)' : null),
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ version: '1', agents: [{}, {}, {}] }), { status: 200 }),
      ),
    exists: () => false,
    stat: (path) =>
      path === config.dataDir ? { isDirectory: () => true, mode: 0o40700, size: 0 } : null,
    writable: () => true,
    webDist: () => null,
    runTokens: () => [],
    ...overrides,
  };
}

describe('runDoctor', () => {
  it('reports node, every agent CLI, the registry, the data dir and the web app', async () => {
    const report = await runDoctor(config, deps());
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId['node']).toMatchObject({ status: 'ok', detail: 'v26.0.0 (>= 26 required)' });
    for (const cli of AGENT_CLIS) expect(byId[`cli:${cli}`]).toBeDefined();
    expect(byId['cli:claude']).toMatchObject({
      status: 'ok',
      detail: '/usr/local/bin/claude — 2.1.0 (Claude Code)',
    });
    expect(byId['cli:codex']).toMatchObject({
      status: 'ok',
      detail: '/usr/local/bin/codex (version unknown)',
    });
    expect(byId['cli:gemini']).toMatchObject({ status: 'info', detail: 'not on PATH' });
    expect(byId['registry']).toMatchObject({
      status: 'ok',
      detail: 'https://registry.test/registry.json — 3 agents',
    });
    expect(byId['dataDir']).toMatchObject({
      status: 'ok',
      detail: '/home/me/.club-agents (mode 0700, writable)',
    });
    expect(byId['web']?.status).toBe('warn');
    expect(report.detectedAgentClis).toEqual(['claude', 'codex']);
    expect(report.ok).toBe(true);
  });

  it('fails on an old Node, an unwritable data dir; warns on loose permissions', async () => {
    const old = await runDoctor(config, deps({ nodeVersion: 'v22.11.0' }));
    expect(old.ok).toBe(false);
    expect(old.checks.find((c) => c.id === 'node')).toMatchObject({ status: 'fail' });

    const unwritable = await runDoctor(config, deps({ writable: () => false }));
    expect(unwritable.checks.find((c) => c.id === 'dataDir')).toMatchObject({
      status: 'fail',
      detail: '/home/me/.club-agents is not writable',
    });

    const loose = await runDoctor(
      config,
      deps({ stat: () => ({ isDirectory: () => true, mode: 0o40755, size: 0 }) }),
    );
    expect(loose.checks.find((c) => c.id === 'dataDir')).toMatchObject({ status: 'warn' });
    expect(loose.checks.find((c) => c.id === 'dataDir')?.detail).toContain('mode 0755');
  });

  it('treats a missing data dir as informational and lists the database and run tokens', async () => {
    const fresh = await runDoctor(config, deps({ stat: () => null }));
    expect(fresh.checks.find((c) => c.id === 'dataDir')).toMatchObject({ status: 'info' });
    expect(fresh.checks.some((c) => c.id === 'db')).toBe(false);

    const withDb = await runDoctor(
      config,
      deps({
        stat: (path) =>
          path.endsWith('hub.db')
            ? { isDirectory: () => false, mode: 0o100600, size: 2_621_440 }
            : { isDirectory: () => true, mode: 0o40700, size: 0 },
        runTokens: () => [4400],
      }),
    );
    expect(withDb.checks.find((c) => c.id === 'db')?.detail).toContain('(2.5 MB)');
    expect(withDb.checks.find((c) => c.id === 'running')?.detail).toContain('port 4400');
  });

  it('warns when the registry is unreachable, non-200 or not a registry document', async () => {
    const offline = await runDoctor(
      config,
      deps({ fetch: () => Promise.reject(new Error('ENOTFOUND')) }),
    );
    expect(offline.checks.find((c) => c.id === 'registry')).toMatchObject({ status: 'warn' });
    expect(offline.checks.find((c) => c.id === 'registry')?.detail).toContain('ENOTFOUND');
    expect(offline.ok).toBe(true);

    const notFound = await runDoctor(
      config,
      deps({ fetch: () => Promise.resolve(new Response('nope', { status: 404 })) }),
    );
    expect(notFound.checks.find((c) => c.id === 'registry')?.detail).toContain('HTTP 404');

    const garbage = await runDoctor(
      config,
      deps({ fetch: () => Promise.resolve(new Response('{"x":1}', { status: 200 })) }),
    );
    expect(garbage.checks.find((c) => c.id === 'registry')?.detail).toContain('not a registry');
  });

  it('finds the web app when the config names a dist or the default resolves', async () => {
    const named = await runDoctor(
      resolveConfig({ webDist: '/srv/web', dataDir: '/d' }),
      deps({ exists: (p) => p === '/srv/web/index.html' }),
    );
    expect(named.checks.find((c) => c.id === 'web')).toMatchObject({
      status: 'ok',
      detail: '/srv/web',
    });
    const resolved = await runDoctor(
      config,
      deps({ webDist: () => '/pkg/web/dist', exists: (p) => p === '/pkg/web/dist/index.html' }),
    );
    expect(resolved.checks.find((c) => c.id === 'web')).toMatchObject({ status: 'ok' });
  });
});

describe('formatDoctorReport', () => {
  it('aligns labels, tags statuses and summarises', async () => {
    const text = formatDoctorReport(await runDoctor(config, deps()));
    expect(text).toMatchInlineSnapshot(`
      "club-agents doctor

        ok    Node.js       v26.0.0 (>= 26 required)
        ok    claude        /usr/local/bin/claude — 2.1.0 (Claude Code)
        ok    codex         /usr/local/bin/codex (version unknown)
        --    gemini        not on PATH
        --    grok          not on PATH
        --    goose         not on PATH
        --    opencode      not on PATH
        ok    ACP registry  https://registry.test/registry.json — 3 agents
        ok    Data dir      /home/me/.club-agents (mode 0700, writable)
        warn  Web app       not built; run \`pnpm --filter @club-agents/web build\` (the hub serves a placeholder page)

      2 agent CLIs on PATH: claude, codex.
      No blocking problems; 1 warning.
      "
    `);
  });

  it('counts problems and handles the no-agents case', async () => {
    const report = await runDoctor(
      config,
      deps({
        nodeVersion: 'v20.0.0',
        which: () => null,
        webDist: () => '/w',
        exists: (p) => p === '/w/index.html',
      }),
    );
    const text = formatDoctorReport(report);
    expect(text).toContain('FAIL  Node.js');
    expect(text).toContain('No agent CLIs on PATH (the built-in test-agent still works).');
    expect(text).toContain('1 problem found.');
    expect(report.ok).toBe(false);
  });

  it('says "All checks passed." when nothing is wrong', async () => {
    const report = await runDoctor(
      config,
      deps({ webDist: () => '/w', exists: (p) => p === '/w/index.html' }),
    );
    expect(formatDoctorReport(report)).toContain('All checks passed.');
  });
});

describe('helpers', () => {
  it('nodeMajor parses v-prefixed and bare versions', () => {
    expect(nodeMajor('v26.0.0')).toBe(26);
    expect(nodeMajor('22.1.0')).toBe(22);
    expect(nodeMajor('garbage')).toBe(0);
  });

  it('formatBytes picks a unit', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2_621_440)).toBe('2.5 MB');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB');
  });

  it('findOnPath locates node itself and ignores missing dirs', () => {
    const nodeDir = process.execPath.slice(0, process.execPath.lastIndexOf('/'));
    const env = { PATH: `/definitely/not/here:${nodeDir}` };
    expect(findOnPath('node', env)).toBe(process.execPath);
    expect(findOnPath('no-such-binary-xyz', env)).toBeNull();
    expect(findOnPath('node', { PATH: '' })).toBeNull();
  });
});
