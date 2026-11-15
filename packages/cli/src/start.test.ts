import { EventEmitter } from 'node:events';

import {
  silentLogger,
  type HubConfig,
  type RunningHub,
  type StartHubOptions,
} from '@club-agents/hub';
import { describe, expect, it, vi, type Mock } from 'vitest';

import {
  EXIT_FAILURE,
  EXIT_FORCED,
  EXIT_OK,
  EXIT_USAGE,
  resolveCliConfig,
  runStart,
  type StartDeps,
} from './start.js';

interface Harness {
  deps: StartDeps;
  signals: EventEmitter;
  out: string[];
  err: string[];
  started: Array<{ config: HubConfig; options: StartHubOptions }>;
  close: Mock<(reason?: string) => Promise<void>>;
  openBrowser: Mock<(url: string) => Promise<void>>;
}

function harness(overrides: Partial<StartDeps> = {}): Harness {
  const signals = new EventEmitter();
  const out: string[] = [];
  const err: string[] = [];
  const started: Harness['started'] = [];
  const close = vi.fn<(reason?: string) => Promise<void>>(() => Promise.resolve());
  const openBrowser = vi.fn<(url: string) => Promise<void>>(() => Promise.resolve());
  const running = (port: number): RunningHub =>
    ({
      port,
      token: 'tok',
      url: `http://127.0.0.1:${port}/#t=tok`,
      close,
    }) as unknown as RunningHub;
  const deps: StartDeps = {
    startHub: (config, options) => {
      started.push({ config, options });
      return Promise.resolve(running(4411));
    },
    openBrowser,
    adapters: () => [],
    logger: () => silentLogger(),
    env: {},
    stdout: { write: (c: string) => out.push(c) },
    stderr: { write: (c: string) => err.push(c) },
    signals,
    webDist: () => '/pkg/web/dist',
    ...overrides,
  };
  return { deps, signals, out, err, started, close, openBrowser };
}

const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('resolveCliConfig', () => {
  it('layers: resolved web dist < env < flags', () => {
    const base = resolveCliConfig({}, {}, () => '/pkg/web/dist');
    expect(base.webDist).toBe('/pkg/web/dist');
    const env = resolveCliConfig(
      {},
      { CLUB_AGENTS_WEB_DIST: '/env/dist', CLUB_AGENTS_PORT: '5000' },
      () => '/pkg',
    );
    expect(env.webDist).toBe('/env/dist');
    expect(env.port).toBe(5000);
    const flags = resolveCliConfig(
      { webDist: '/flag/dist', port: 0 },
      { CLUB_AGENTS_WEB_DIST: '/env/dist', CLUB_AGENTS_PORT: '5000' },
      () => '/pkg',
    );
    expect(flags.webDist).toBe('/flag/dist');
    expect(flags.port).toBe(0);
    expect(resolveCliConfig({}, {}, () => null).webDist).toBeNull();
  });
});

describe('runStart', () => {
  it('starts the hub with the resolved config, prints the URL, opens the browser, stops on SIGINT', async () => {
    const h = harness();
    const exit = runStart(
      { command: 'start', open: true, hub: { port: 0, dataDir: '/tmp/ca' } },
      h.deps,
    );
    await settle();
    expect(h.started).toHaveLength(1);
    expect(h.started[0]?.config).toMatchObject({
      port: 0,
      dataDir: '/tmp/ca',
      webDist: '/pkg/web/dist',
    });
    expect(h.started[0]?.options.adapters).toEqual([]);
    expect(h.out.join('')).toContain('Club Agents is running → http://127.0.0.1:4411/#t=tok');
    expect(h.out.join('')).toContain('data: /tmp/ca');
    expect(h.out.join('')).toContain('logs: /tmp/ca/hub.log');
    expect(h.openBrowser).toHaveBeenCalledWith('http://127.0.0.1:4411/#t=tok');
    expect(h.err).toEqual([]);

    h.signals.emit('SIGINT', 'SIGINT');
    expect(await exit).toBe(EXIT_OK);
    expect(h.out.join('')).toContain('stopping Club Agents');
    expect(h.close).toHaveBeenCalledWith('signal SIGINT');
    expect(h.signals.listenerCount('SIGINT')).toBe(0);
    expect(h.signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('--no-open skips the browser; a failing opener is a warning, not a failure', async () => {
    const quiet = harness();
    const exit = runStart({ command: 'start', open: false, hub: {} }, quiet.deps);
    await settle();
    expect(quiet.openBrowser).not.toHaveBeenCalled();
    quiet.signals.emit('SIGTERM', 'SIGTERM');
    expect(await exit).toBe(EXIT_OK);

    const broken = harness({ openBrowser: () => Promise.reject(new Error('no display')) });
    const exit2 = runStart({ command: 'start', open: true, hub: {} }, broken.deps);
    await settle();
    expect(broken.err.join('')).toContain('could not open a browser (no display)');
    expect(broken.out.join('')).toContain('Club Agents is running');
    broken.signals.emit('SIGINT', 'SIGINT');
    expect(await exit2).toBe(EXIT_OK);
  });

  it('warns when no web build was found and the hub will serve the placeholder', async () => {
    const h = harness({ webDist: () => null });
    const exit = runStart({ command: 'start', open: false, hub: {} }, h.deps);
    await settle();
    expect(h.started[0]?.config.webDist).toBeNull();
    expect(h.err.join('')).toContain('web app is not built');
    h.signals.emit('SIGINT', 'SIGINT');
    await exit;
  });

  it('returns usage exit code on invalid configuration and failure when the hub does not start', async () => {
    const bad = harness();
    expect(
      await runStart(
        { command: 'start', open: false, hub: { logLevel: 'loud' as never } },
        bad.deps,
      ),
    ).toBe(EXIT_USAGE);
    expect(bad.err.join('')).toContain('invalid configuration');
    expect(bad.started).toHaveLength(0);

    const busy = harness({
      startHub: () => Promise.reject(new Error('EADDRINUSE 127.0.0.1:4400')),
    });
    expect(await runStart({ command: 'start', open: false, hub: {} }, busy.deps)).toBe(
      EXIT_FAILURE,
    );
    expect(busy.err.join('')).toContain('failed to start the hub: EADDRINUSE');
  });

  it('a second signal while stopping forces exit 130; a failing close exits 1', async () => {
    let release: () => void = () => {};
    const hanging = harness();
    hanging.close.mockImplementation(() => new Promise<void>((r) => (release = r)));
    const exit = runStart({ command: 'start', open: false, hub: {} }, hanging.deps);
    await settle();
    hanging.signals.emit('SIGINT', 'SIGINT');
    hanging.signals.emit('SIGINT', 'SIGINT');
    expect(await exit).toBe(EXIT_FORCED);
    release();

    const failing = harness();
    failing.close.mockImplementation(() => Promise.reject(new Error('stuck')));
    const exit2 = runStart({ command: 'start', open: false, hub: {} }, failing.deps);
    await settle();
    failing.signals.emit('SIGTERM', 'SIGTERM');
    expect(await exit2).toBe(EXIT_FAILURE);
  });

  it('keeps the terminal at warn unless a log level is asked for', async () => {
    const levels: string[] = [];
    const logger = (_config: unknown, level: string) => {
      levels.push(level);
      return silentLogger();
    };
    for (const [hub, env] of [
      [{}, {}],
      [{ logLevel: 'debug' as const }, {}],
      [{}, { CLUB_AGENTS_LOG_LEVEL: 'trace' }],
    ] as const) {
      const h = harness({ logger, env });
      const exit = runStart({ command: 'start', open: false, hub }, h.deps);
      await settle();
      h.signals.emit('SIGINT', 'SIGINT');
      await exit;
    }
    expect(levels).toEqual(['warn', 'debug', 'trace']);
  });
});
