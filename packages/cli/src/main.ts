#!/usr/bin/env node
/**
 * `club-agents` bin. Checks the Node version and quiets the `node:sqlite`
 * experimental warning *before* loading the CLI (and with it the hub), then
 * runs the command and exits with its code.
 *
 *   club-agents [start] [--port n] [--data-dir p] [--web-dist p] [--no-open]
 *   club-agents doctor
 *   club-agents db compact [--force]
 *   club-agents --version | --help
 */
import {
  isSupportedNode,
  MIN_NODE_LABEL,
  silenceSqliteExperimentalWarning,
} from './node-version.js';

const EXIT_FAILURE = 1;

async function bin(): Promise<number> {
  if (!isSupportedNode(process.version)) {
    process.stderr.write(
      `club-agents: Node ${process.version} is too old; Node >= ${MIN_NODE_LABEL} is required (22 LTS or 24 LTS). See https://nodejs.org\n`,
    );
    return EXIT_FAILURE;
  }
  silenceSqliteExperimentalWarning();
  const { main } = await import('./cli.js');
  return main();
}

bin().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(
      `club-agents: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = EXIT_FAILURE;
  },
);
