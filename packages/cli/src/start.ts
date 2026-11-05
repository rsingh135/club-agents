/**
 * `club-agents start`: resolve config (flags > env > defaults, web dist from
 * the `@club-agents/web` dependency), boot the hub in-process, print the
 * tokenized URL, open the browser, stop cleanly on SIGINT/SIGTERM (a second
 * signal forces exit). All I/O is injected so the flow is unit-testable.
 */
import type { EventEmitter } from 'node:events';

import {
  configFromEnv,
  createLogger,
  resolveConfig,
  startHub as realStartHub,
  type AgentAdapter,
  type HubConfig,
  type Logger,
  type RunningHub,
  type StartHubOptions,
} from '@club-agents/hub';
import { z } from 'zod';

import { defaultAdapters } from './adapters.js';
import type { StartArgs } from './args.js';
import { resolveWebDist } from './web-dist.js';

export interface StartDeps {
  readonly startHub: (config: HubConfig, options: StartHubOptions) => Promise<RunningHub>;
  readonly openBrowser: (url: string) => Promise<void>;
  readonly adapters: (config: HubConfig, logger: Logger) => AgentAdapter[];
  readonly logger: (config: HubConfig) => Logger;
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
    logger: (config) =>
      createLogger({
        level: config.logLevel,
        pretty: process.stderr.isTTY,
        destination: process.stderr,
      }),
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    signals: process,
  };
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

  const logger = deps.logger(config);
  let running: RunningHub;
  try {
    running = await deps.startHub(config, { adapters: deps.adapters(config, logger), logger });
  } catch (error) {
    deps.stderr.write(`club-agents: failed to start the hub: ${describeError(error)}\n`);
    return EXIT_FAILURE;
  }

  deps.stdout.write(
    [
      '',
      `  club-agents hub ready → ${running.url}`,
      `  data dir: ${config.dataDir}`,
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
