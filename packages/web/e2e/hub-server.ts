/**
 * Playwright `webServer`: builds the SPA (`vite build --mode e2e`, skipped
 * with CLUB_AGENTS_E2E_SKIP_BUILD=1), then boots the real hub in-process on a
 * fixed port with a throw-away data dir, a catalog that only offers
 * `test-agent` and the real ACP adapter (so every spawn is a real
 * `test-agent` child process speaking ACP over stdio). A tiny control server
 * lets the specs read the launch token and stop/restart the hub.
 *
 * Run from packages/web:
 *   node --conditions=@club-agents/source --import tsx e2e/hub-server.ts
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createAcpAdapter,
  createLogger,
  resolveConfig,
  startHub,
  type RunningHub,
} from '@club-agents/hub';

import {
  controlOrigin,
  E2E_CONTROL_PORT,
  E2E_HUB_PORT,
  E2E_SKIP_BUILD_ENV,
  e2eDataDir,
  hubOrigin,
} from './constants.js';

const WEB_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
/** The control server answers 404: the registry fetch fails fast and the cached (empty) registry wins. */
const UNREACHABLE_REGISTRY = `${controlOrigin()}/registry.json`;

function log(message: string): void {
  process.stderr.write(`[e2e-hub] ${message}\n`);
}

function buildWeb(): void {
  if (process.env[E2E_SKIP_BUILD_ENV] === '1') {
    log('skipping vite build');
    return;
  }
  log('building the web app (vite build --mode e2e)');
  const result = spawnSync('pnpm', ['exec', 'vite', 'build', '--mode', 'e2e'], {
    cwd: WEB_ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (result.status !== 0) {
    throw new Error(`vite build failed with status ${String(result.status)}`);
  }
}

/** An empty cached registry = no registry kinds, no fallback builtins: only `test-agent`. */
function writeTestAgentOnlyCatalog(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, 'registry.json'), JSON.stringify({ version: '1', agents: [] }), {
    mode: 0o600,
  });
}

class HubController {
  private running: RunningHub | null = null;
  private transition: Promise<void> = Promise.resolve();
  private readonly dataDir: string;
  private readonly logger = createLogger({
    level: 'warn',
    pretty: false,
    destination: process.stderr,
  });

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  get token(): string | null {
    return this.running?.token ?? null;
  }

  get isRunning(): boolean {
    return this.running !== null;
  }

  start(): Promise<void> {
    this.transition = this.transition.then(async () => {
      if (this.running !== null) return;
      const config = resolveConfig({
        port: E2E_HUB_PORT,
        dataDir: this.dataDir,
        registryUrl: UNREACHABLE_REGISTRY,
        webDist: resolve(WEB_ROOT, 'dist'),
        autoResume: false,
        logLevel: 'warn',
      });
      this.running = await startHub(config, {
        adapters: [createAcpAdapter(config, this.logger)],
        logger: this.logger,
      });
      log(`hub ready → ${this.running.url}`);
    });
    return this.transition;
  }

  stop(reason: string): Promise<void> {
    this.transition = this.transition.then(async () => {
      const running = this.running;
      if (running === null) return;
      this.running = null;
      await running.close(reason);
      log(`hub stopped (${reason})`);
    });
    return this.transition;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

async function handleControl(
  hub: HubController,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${E2E_CONTROL_PORT}`);
  switch (`${req.method ?? 'GET'} ${url.pathname}`) {
    case 'GET /ready':
      sendJson(res, hub.isRunning ? 200 : 503, { ready: hub.isRunning });
      return;
    case 'GET /token': {
      const token = hub.token;
      if (token === null) {
        sendJson(res, 503, { error: 'hub is not running' });
        return;
      }
      sendJson(res, 200, { token, url: `${hubOrigin()}/#t=${token}` });
      return;
    }
    case 'POST /stop':
      await hub.stop('e2e control: stop');
      sendJson(res, 200, { running: false });
      return;
    case 'POST /start':
      await hub.start();
      sendJson(res, 200, { running: true, token: hub.token });
      return;
    default:
      sendJson(res, 404, { error: 'unknown control route' });
  }
}

async function main(): Promise<void> {
  const dataDir = e2eDataDir();
  log(`data dir ${dataDir}`);
  writeTestAgentOnlyCatalog(dataDir);
  buildWeb();

  const hub = new HubController(dataDir);
  const control = createServer((req, res) => {
    handleControl(hub, req, res).catch((error: unknown) => {
      log(`control request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'control failure' });
      else res.end();
    });
  });
  await new Promise<void>((done, fail) => {
    control.once('error', fail);
    control.listen(E2E_CONTROL_PORT, '127.0.0.1', () => {
      control.off('error', fail);
      done();
    });
  });
  await hub.start();

  let closing = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (closing) return;
    closing = true;
    log(`${signal}: shutting down`);
    control.close();
    control.closeAllConnections();
    hub.stop(`signal ${signal}`).then(
      () => {
        process.exit(0);
      },
      (error: unknown) => {
        log(`shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  log(`fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exit(1);
});
