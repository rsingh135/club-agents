#!/usr/bin/env node
/**
 * `club-agents-hub` bin: flags/env → config, start, print the URL, stop on
 * SIGINT/SIGTERM (second signal forces exit).
 */
import { z } from 'zod';

import { createAcpAdapter } from './agents/acp/acp-adapter.js';
import {
  CLI_USAGE,
  configFromArgv,
  configFromEnv,
  resolveConfig,
  type HubConfig,
} from './config.js';
import { createLogger } from './log.js';
import { startHub } from './start.js';

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let config: HubConfig;
  try {
    const cli = configFromArgv(argv);
    if (cli.help) {
      process.stdout.write(CLI_USAGE);
      return 0;
    }
    config = resolveConfig(configFromEnv(), cli.config);
  } catch (error) {
    const message =
      error instanceof z.ZodError
        ? z.prettifyError(error)
        : error instanceof Error
          ? error.message
          : String(error);
    process.stderr.write(`club-agents-hub: ${message}\n\n${CLI_USAGE}`);
    return 2;
  }

  const logger = createLogger({ level: config.logLevel, pretty: process.stdout.isTTY });
  // Composition root: the ACP adapter covers every registry / builtin agent kind.
  const running = await startHub(config, {
    adapters: [createAcpAdapter(config, logger)],
    logger,
  });
  process.stdout.write(`\n  club-agents hub ready → ${running.url}\n\n`);

  return new Promise<number>((resolve) => {
    let stopping = false;
    const onSignal = (signal: NodeJS.Signals): void => {
      if (stopping) {
        logger.warn({ signal }, 'forced exit');
        resolve(130);
        return;
      }
      stopping = true;
      logger.info({ signal }, 'stopping');
      running.close(`signal ${signal}`).then(
        () => {
          resolve(0);
        },
        (error: unknown) => {
          logger.error({ err: error }, 'shutdown failed');
          resolve(1);
        },
      );
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  });
}

const invokedAsBin =
  process.argv[1] !== undefined &&
  (import.meta.url === new URL(`file://${process.argv[1]}`).href ||
    import.meta.url.endsWith('/dist/main.js') ||
    import.meta.url.endsWith('/src/main.ts'));

if (invokedAsBin) {
  main().then(
    (code) => {
      process.exit(code);
    },
    (error: unknown) => {
      process.stderr.write(
        `club-agents-hub: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
      process.exit(1);
    },
  );
}
