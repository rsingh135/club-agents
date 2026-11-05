#!/usr/bin/env node
/**
 * `club-agents` bin: parse the command, run it, exit with its code.
 *
 *   club-agents [start] [--port n] [--data-dir p] [--web-dist p] [--no-open]
 *   club-agents doctor
 *   club-agents db compact [--force]
 *   club-agents --version | --help
 */
import { z } from 'zod';

import { CLI_USAGE, parseCliArgs, UsageError, type CliArgs } from './args.js';
import { compactDatabase, CompactError } from './db.js';
import { formatBytes, formatDoctorReport, productionDoctorDeps, runDoctor } from './doctor.js';
import {
  EXIT_FAILURE,
  EXIT_OK,
  EXIT_USAGE,
  productionStartDeps,
  resolveCliConfig,
  runStart,
} from './start.js';
import { cliVersion } from './version.js';

function fail(message: string, code: number): number {
  process.stderr.write(`club-agents: ${message}\n`);
  return code;
}

function describe(error: unknown): string {
  if (error instanceof z.ZodError) return z.prettifyError(error);
  return error instanceof Error ? error.message : String(error);
}

async function run(args: CliArgs): Promise<number> {
  switch (args.command) {
    case 'help':
      process.stdout.write(CLI_USAGE);
      return EXIT_OK;
    case 'version':
      process.stdout.write(`${cliVersion()}\n`);
      return EXIT_OK;
    case 'start':
      return runStart(args, productionStartDeps());
    case 'doctor': {
      const deps = productionDoctorDeps();
      const config = resolveCliConfig(args.hub, process.env, deps.webDist);
      const report = await runDoctor(config, deps);
      process.stdout.write(formatDoctorReport(report));
      return report.ok ? EXIT_OK : EXIT_FAILURE;
    }
    case 'db compact': {
      const config = resolveCliConfig(args.hub, process.env, () => null);
      const result = compactDatabase({ dataDir: config.dataDir, force: args.force });
      process.stdout.write(
        `compacted ${result.dbPath}: ${formatBytes(result.beforeBytes)} → ${formatBytes(result.afterBytes)}\n`,
      );
      return EXIT_OK;
    }
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    return fail(`${describe(error)}\n\n${CLI_USAGE}`, EXIT_USAGE);
  }
  try {
    return await run(args);
  } catch (error) {
    if (error instanceof z.ZodError)
      return fail(`invalid configuration\n${describe(error)}`, EXIT_USAGE);
    if (error instanceof UsageError) return fail(describe(error), EXIT_USAGE);
    if (error instanceof CompactError) return fail(describe(error), EXIT_FAILURE);
    throw error;
  }
}

const invokedAsBin =
  process.argv[1] !== undefined &&
  (import.meta.url === new URL(`file://${process.argv[1]}`).href ||
    import.meta.url.endsWith('/dist/main.js') ||
    import.meta.url.endsWith('/src/main.ts'));

if (invokedAsBin) {
  main().then(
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
}
