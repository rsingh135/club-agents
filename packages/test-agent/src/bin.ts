#!/usr/bin/env node
/**
 * `club-agents-test-agent [--script <path.json>]`
 *
 * Speaks ACP (JSON-RPC 2.0, newline-delimited) over stdio and replays the
 * given script. Without `--script` it runs the bundled demo script, which is
 * also the hub's no-API-key demo mode. Diagnostics go to stderr only.
 */
import { readFile } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';

import { ndJsonStream } from '@agentclientprotocol/sdk';

import { runAgent, TEST_AGENT_NAME } from './agent.js';
import { ScriptSchema, type Script } from './script.js';

const DEFAULT_SCRIPT_URL = new URL('../scripts/demo.json', import.meta.url);

function usage(): string {
  return `Usage: ${TEST_AGENT_NAME} [--script <path.json>]\n`;
}

async function loadScript(location: string | URL): Promise<Script> {
  const raw: unknown = JSON.parse(await readFile(location, 'utf8'));
  const parsed = ScriptSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid script ${String(location)}:\n${parsed.error.message}`);
  }
  return parsed.data;
}

/** Flushes stdout before exiting so the client sees every update sent before the crash. */
function exitProcess(exitCode: number): Promise<never> {
  return new Promise(() => {
    process.stdout.write('', () => {
      process.exit(exitCode);
    });
  });
}

function writeRawLine(line: string): Promise<void> {
  return new Promise((resolveWrite, rejectWrite) => {
    process.stdout.write(`${line}\n`, (err) => {
      if (err) rejectWrite(err);
      else resolveWrite();
    });
  });
}

async function main(argv: string[]): Promise<number> {
  let values: { script?: string; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        script: { type: 'string', short: 's' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${usage()}`);
    return 2;
  }
  if (values.help) {
    process.stderr.write(usage());
    return 0;
  }

  const script = await loadScript(
    values.script !== undefined ? resolvePath(process.cwd(), values.script) : DEFAULT_SCRIPT_URL,
  );

  const stream = ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  );
  const connection = runAgent(stream, script, {
    exit: exitProcess,
    writeRaw: writeRawLine,
    log: (message) => {
      process.stderr.write(`[${TEST_AGENT_NAME}] ${message}\n`);
    },
  });

  await connection.closed;
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(
      `[${TEST_AGENT_NAME}] fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
