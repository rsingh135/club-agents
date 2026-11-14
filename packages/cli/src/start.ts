/**
 * `club-agents start`: resolve config (flags > env > defaults, web dist from
 * the `@club-agents/web` dependency), boot the hub in-process, print the
 * tokenized URL, open the browser, stop cleanly on SIGINT/SIGTERM (a second
 * signal forces exit). All I/O is injected so the flow is unit-testable.
 */
import type { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  configFromEnv,
  createLogger,
  resolveConfig,
  startHub as realStartHub,
  type AgentAdapter,
  type HubConfig,
  type Logger,
  type LogLevel,
  type RunningHub,
  type StartHubOptions,
} from '@club-agents/hub';
import { z } from 'zod';

import { defaultAdapters } from './adapters.js';
import type { StartArgs } from './args.js';
import { PACKAGED_TEST_AGENT, packagedPath } from './packaged.js';
import { resolveWebDist } from './web-dist.js';

export interface StartDeps {
  readonly startHub: (config: HubConfig, options: StartHubOptions) => Promise<RunningHub>;
  readonly openBrowser: (url: string) => Promise<void>;
  readonly adapters: (config: HubConfig, logger: Logger) => AgentAdapter[];
  /**
   * `terminalLevel` is what reaches stderr; the full log (at `config.logLevel`)
   * goes to `logFilePath(config)`.
   */
  readonly logger: (config: HubConfig, terminalLevel: LogLevel) => Logger;
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: { write(chunk: string): unknown };
  readonly stderr: { write(chunk: string): unknown };
  /** Source of `SIGINT` / `SIGTERM`; `process` in production. */
  readonly signals: Pick<EventEmitter, 'on' | 'off'>;
  /** Default web dist when neither `--web-dist` nor `CLUB_AGENTS_WEB_DIST` is set. */
  readonly webDist?: () => string | null;
}

export function productionStartDeps(): StartDeps {
  return {
    startHub: realStartHub,
    openBrowser: async (url) => {
      const { default: open } = await import('open');
      await open(url);
    },
    adapters: defaultAdapters,
    logger: (config, terminalLevel) => {
      const file = logFilePath(config);
      prepareLogFile(config.dataDir, file);
      return createLogger({
        level: terminalLevel,
        pretty: process.stderr.isTTY,
        destination: process.stderr,
        file: { path: file, level: config.logLevel },
      });
    },
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    signals: process,
  };
}

/** Rotate `hub.log` to `hub.log.1` on start once it passes this size. */
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;

/** Terminal log level when neither `--log-level` nor `CLUB_AGENTS_LOG_LEVEL` is set. */
export const DEFAULT_TERMINAL_LOG_LEVEL: LogLevel = 'warn';

export function logFilePath(config: Pick<HubConfig, 'dataDir'>): string {
  return join(config.dataDir, 'hub.log');
}

function prepareLogFile(dataDir: string, file: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (existsSync(file) && statSync(file).size > LOG_ROTATE_BYTES) renameSync(file, `${file}.1`);
}

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;
export const EXIT_FORCED = 130;

function describeError(error: unknown): string {
  if (error instanceof z.ZodError) return z.prettifyError(error);
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Resolve the hub config for `start`/`doctor`/`db compact` from flags, env and the web dist. */
export function resolveCliConfig(
  flags: StartArgs['hub'],
  env: NodeJS.ProcessEnv,
  webDist: () => string | null = () => resolveWebDist().path,
): HubConfig {
  const fromEnv = configFromEnv(env);
  const needsDefaultDist = flags.webDist === undefined && fromEnv.webDist === undefined;
  return resolveConfig(needsDefaultDist ? { webDist: webDist() } : {}, fromEnv, flags);
}

export async function runStart(args: StartArgs, deps: StartDeps): Promise<number> {
  let config: HubConfig;
  try {
    config = resolveCliConfig(args.hub, deps.env, deps.webDist);
  } catch (error) {
    deps.stderr.write(`club-agents: invalid configuration\n${describeError(error)}\n`);
    return EXIT_USAGE;
  }

  const explicitLevel =
    args.hub.logLevel !== undefined || deps.env['CLUB_AGENTS_LOG_LEVEL'] !== undefined;
  const logger = deps.logger(config, explicitLevel ? config.logLevel : DEFAULT_TERMINAL_LOG_LEVEL);
  let running: RunningHub;
  try {
    const testAgentBin = packagedPath(PACKAGED_TEST_AGENT);
    running = await deps.startHub(config, {
      adapters: deps.adapters(config, logger),
      logger,
      ...(testAgentBin !== null && { testAgentBin }),
    });
  } catch (error) {
    deps.stderr.write(`club-agents: failed to start the hub: ${describeError(error)}\n`);
    return EXIT_FAILURE;
  }

  deps.stdout.write(
    [
      '',
      `  Club Agents is running → ${running.url}`,
      `  data: ${config.dataDir}`,
      `  logs: ${logFilePath(config)}`,
      '  press Ctrl-C to stop',
      '',
    ].join('\n'),
  );
  if (config.webDist === null) {
    deps.stderr.write(
      'club-agents: the web app is not built; the hub serves a placeholder page. Run `pnpm --filter @club-agents/web build`.\n',
    );
  }
  if (args.open) {
    try {
      await deps.openBrowser(running.url);
    } catch (error) {
      deps.stderr.write(
        `club-agents: could not open a browser (${describeError(error)}); open the URL above manually.\n`,
      );
    }
  }

  return new Promise<number>((resolve) => {
    let stopping = false;
    const onSignal = (signal: NodeJS.Signals): void => {
      if (stopping) {
        logger.warn({ signal }, 'forced exit');
        finish(EXIT_FORCED);
        return;
      }
      stopping = true;
      deps.stdout.write('\n  stopping Club Agents…\n');
      logger.info({ signal }, 'stopping');
      running.close(`signal ${signal}`).then(
        () => {
          finish(EXIT_OK);
        },
        (error: unknown) => {
          logger.error({ err: error }, 'shutdown failed');
          finish(EXIT_FAILURE);
        },
      );
    };
    const finish = (code: number): void => {
      deps.signals.off('SIGINT', onSignal);
      deps.signals.off('SIGTERM', onSignal);
      resolve(code);
    };
    deps.signals.on('SIGINT', onSignal);
    deps.signals.on('SIGTERM', onSignal);
  });
}
