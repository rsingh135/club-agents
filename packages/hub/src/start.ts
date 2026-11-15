/**
 * `startHub(config)`: open the data directory and database, build the
 * catalog and core `Hub`, bind HTTP + WebSocket on 127.0.0.1, write the
 * launch token. Returns a handle with the URL to open and `close()`.
 *
 * Adapters are injected so the ACP adapter (agents/acp) can be wired by
 * `main.ts` without this module depending on it.
 */
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import type { AgentAdapter } from './agents/adapter.js';
import { KindCatalog } from './agents/catalog/catalog.js';
import type { HubConfig } from './config.js';
import { Hub, type CatalogPort } from './core/hub.js';
import { createLogger, type Logger } from './log.js';
import { ensurePrivateDir, HubDatabase } from './persistence/sqlite.js';
import { createHttpServer, hubUrl, removeRunToken, writeRunToken } from './server/http.js';
import { ClientSession } from './server/session.js';
import { attachWebSocketServer, CLOSE_GOING_AWAY } from './server/ws.js';

export const DB_FILE = 'hub.db';
export const LOGS_DIR = 'logs';

export interface StartHubOptions {
  readonly adapters?: readonly AgentAdapter[];
  readonly logger?: Logger;
  /** Injected for tests (registry + binary downloads). */
  readonly fetch?: typeof fetch;
  /** Replace the `KindCatalog` (tests pin the launchable kinds). */
  readonly catalog?: CatalogPort;
  /** `':memory:'` for tests; defaults to `<dataDir>/hub.db`. */
  readonly dbPath?: string;
  readonly authTimeoutMs?: number;
  /** Where the scripted test agent lives when it is not the workspace package. */
  readonly testAgentBin?: string;
}

export interface RunningHub {
  readonly hub: Hub;
  readonly port: number;
  readonly token: string;
  /** `http://127.0.0.1:<port>/#t=<token>` */
  readonly url: string;
  readonly logger: Logger;
  readonly sessions: ReadonlySet<ClientSession>;
  close(reason?: string): Promise<void>;
}

export async function startHub(
  config: HubConfig,
  options: StartHubOptions = {},
): Promise<RunningHub> {
  const logger = options.logger ?? createLogger({ level: config.logLevel });
  ensurePrivateDir(config.dataDir);
  ensurePrivateDir(join(config.dataDir, LOGS_DIR));

  const db = HubDatabase.open(options.dbPath ?? join(config.dataDir, DB_FILE));
  const catalog =
    options.catalog ??
    new KindCatalog({
      dataDir: config.dataDir,
      registryUrl: config.registryUrl,
      logger,
      ...(options.fetch !== undefined && { fetch: options.fetch }),
      ...(options.testAgentBin !== undefined && { testAgentBin: options.testAgentBin }),
    });

  const sessions = new Set<ClientSession>();
  let closing: Promise<void> | null = null;
  let boundPort = config.port;

  const hub = new Hub({
    config,
    db,
    adapters: options.adapters ?? [],
    catalog,
    logger,
    onShutdownRequested: () => {
      void close('hub.shutdown command');
    },
  });

  const server = createHttpServer({
    port: () => boundPort,
    webDist: config.webDist,
    health: () => ({
      ok: true,
      hubId: hub.hubId,
      headSeq: hub.headSeq,
      agents: Object.keys(hub.world.agents).length,
    }),
    logger,
  });

  let token = '';
  attachWebSocketServer({
    server,
    port: () => boundPort,
    logger,
    onConnection: (transport) => {
      const session = new ClientSession(transport, hub, {
        token,
        logger,
        defaultCwd: config.workspaceDir,
        ...(options.authTimeoutMs !== undefined && { authTimeoutMs: options.authTimeoutMs }),
      });
      sessions.add(session);
      return {
        onMessage: (data) => {
          session.onMessage(data);
        },
        onClose: () => {
          session.onClose();
          sessions.delete(session);
        },
      };
    },
  });

  const close = (reason = 'shutdown'): Promise<void> => {
    if (closing !== null) return closing;
    closing = (async () => {
      logger.info({ reason }, 'hub closing');
      for (const session of [...sessions]) session.close(CLOSE_GOING_AWAY, 'hub shutting down');
      sessions.clear();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
      await hub.stop(reason);
      removeRunToken(config.dataDir, boundPort);
    })();
    return closing;
  };

  try {
    await hub.start();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    boundPort = (server.address() as AddressInfo).port;
    token = writeRunToken(config.dataDir, boundPort);
  } catch (error) {
    await hub.stop('startup failed');
    throw error;
  }

  const url = hubUrl(boundPort, token);
  logger.info({ port: boundPort, dataDir: config.dataDir }, 'hub listening');
  return { hub, port: boundPort, token, url, logger, sessions, close };
}
