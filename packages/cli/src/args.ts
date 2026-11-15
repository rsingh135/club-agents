/**
 * `club-agents` argument parsing. Pure: argv in, a typed command out (or a
 * `UsageError`). Hub flags map onto `HubConfigInput`; validation of values
 * such as the log level happens in `resolveConfig`.
 */
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import { DEFAULT_PORT, type HubConfigInput } from '@club-agents/hub';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface StartArgs {
  readonly command: 'start';
  /** Open the browser once the hub is listening (`--no-open` disables). */
  readonly open: boolean;
  readonly hub: HubConfigInput;
}

export interface DoctorArgs {
  readonly command: 'doctor';
  readonly hub: HubConfigInput;
}

export interface DbCompactArgs {
  readonly command: 'db compact';
  readonly hub: HubConfigInput;
  /** Compact even when a run token suggests a hub is still running. */
  readonly force: boolean;
}

export interface VersionArgs {
  readonly command: 'version';
}

export interface HelpArgs {
  readonly command: 'help';
}

export type CliArgs = StartArgs | DoctorArgs | DbCompactArgs | VersionArgs | HelpArgs;

export const CLI_USAGE = `Usage: club-agents [command] [options]

Commands:
  start (default)   Start the hub on 127.0.0.1 and open the world in your browser
  doctor            Check Node, agent CLIs on PATH, registry reachability, data dir
  db compact        VACUUM the hub database (stop the hub first)

Options for start:
  --port <n>                    TCP port (default ${DEFAULT_PORT}, 0 = random)
  --data-dir <path>             State directory (default ~/.club-agents)
  --web-dist <path>             Built web app to serve (default: @club-agents/web/dist)
  --no-open                     Print the URL instead of opening a browser
  --no-auto-resume              Do not re-attach agents after a restart
  --permission-timeout-ms <n>   Auto-cancel permission prompts after n ms
  --registry-url <url>          ACP agent registry JSON
  --log-level <level>           trace|debug|info|warn|error|fatal|silent

Options for doctor:      --data-dir, --registry-url, --web-dist
Options for db compact:  --data-dir, --force (ignore a stale run token)

  -h, --help                    Show this help
  -v, --version                 Print the version

Environment (lower precedence than flags): CLUB_AGENTS_PORT, CLUB_AGENTS_DATA_DIR,
CLUB_AGENTS_AUTO_RESUME, CLUB_AGENTS_PERMISSION_TIMEOUT_MS, CLUB_AGENTS_REGISTRY_URL,
CLUB_AGENTS_WEB_DIST, CLUB_AGENTS_LOG_LEVEL, CLUB_AGENTS_ACP_FS_READ, CLUB_AGENTS_ACP_FS_WRITE.
`;

const COMMON: ParseArgsOptionsConfig = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  'data-dir': { type: 'string' },
};

const START_OPTIONS: ParseArgsOptionsConfig = {
  ...COMMON,
  port: { type: 'string' },
  'web-dist': { type: 'string' },
  'no-open': { type: 'boolean' },
  'no-auto-resume': { type: 'boolean' },
  'permission-timeout-ms': { type: 'string' },
  'registry-url': { type: 'string' },
  'log-level': { type: 'string' },
};

const DOCTOR_OPTIONS: ParseArgsOptionsConfig = {
  ...COMMON,
  'registry-url': { type: 'string' },
  'web-dist': { type: 'string' },
};

const DB_COMPACT_OPTIONS: ParseArgsOptionsConfig = {
  ...COMMON,
  force: { type: 'boolean' },
};

type Values = Record<string, string | boolean | Array<string | boolean> | undefined>;

function parse(args: readonly string[], options: ParseArgsOptionsConfig): Values {
  try {
    return parseArgs({ args: [...args], options, strict: true, allowPositionals: false }).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

function str(values: Values, key: string): string | undefined {
  const v = values[key];
  return typeof v === 'string' ? v : undefined;
}

function flag(values: Values, key: string): boolean {
  return values[key] === true;
}

function int(values: Values, key: string): number | undefined {
  const raw = str(values, key);
  if (raw === undefined) return undefined;
  if (!/^-?\d+$/.test(raw.trim()))
    throw new UsageError(`--${key} must be an integer, got "${raw}"`);
  return Number.parseInt(raw, 10);
}

/** Hub config fields shared by every command. */
function commonHub(values: Values): HubConfigInput {
  const out: Record<string, unknown> = {};
  const dataDir = str(values, 'data-dir');
  if (dataDir !== undefined) out['dataDir'] = dataDir;
  return out;
}

function parseStart(args: readonly string[]): CliArgs {
  const values = parse(args, START_OPTIONS);
  if (flag(values, 'help')) return { command: 'help' };
  if (flag(values, 'version')) return { command: 'version' };
  const hub: Record<string, unknown> = { ...commonHub(values) };
  const port = int(values, 'port');
  if (port !== undefined) hub['port'] = port;
  const webDist = str(values, 'web-dist');
  if (webDist !== undefined) hub['webDist'] = webDist;
  if (flag(values, 'no-auto-resume')) hub['autoResume'] = false;
  const timeout = int(values, 'permission-timeout-ms');
  if (timeout !== undefined) hub['permissionTimeoutMs'] = timeout;
  const registryUrl = str(values, 'registry-url');
  if (registryUrl !== undefined) hub['registryUrl'] = registryUrl;
  const logLevel = str(values, 'log-level');
  if (logLevel !== undefined) hub['logLevel'] = logLevel;
  return { command: 'start', open: !flag(values, 'no-open'), hub };
}

function parseDoctor(args: readonly string[]): CliArgs {
  const values = parse(args, DOCTOR_OPTIONS);
  if (flag(values, 'help')) return { command: 'help' };
  if (flag(values, 'version')) return { command: 'version' };
  const hub: Record<string, unknown> = { ...commonHub(values) };
  const registryUrl = str(values, 'registry-url');
  if (registryUrl !== undefined) hub['registryUrl'] = registryUrl;
  const webDist = str(values, 'web-dist');
  if (webDist !== undefined) hub['webDist'] = webDist;
  return { command: 'doctor', hub };
}

function parseDbCompact(args: readonly string[]): CliArgs {
  const values = parse(args, DB_COMPACT_OPTIONS);
  if (flag(values, 'help')) return { command: 'help' };
  if (flag(values, 'version')) return { command: 'version' };
  return { command: 'db compact', hub: commonHub(values), force: flag(values, 'force') };
}

/**
 * Parse `process.argv.slice(2)`. The command word(s) come first; everything
 * after is flags. Throws `UsageError` on unknown commands or flags.
 */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  const [first, ...rest] = argv;
  if (first === undefined || first.startsWith('-')) return parseStart(argv);
  switch (first) {
    case 'start':
      return parseStart(rest);
    case 'doctor':
      return parseDoctor(rest);
    case 'db': {
      const [sub, ...dbRest] = rest;
      if (sub === 'compact') return parseDbCompact(dbRest);
      if (sub === undefined || sub === '--help' || sub === '-h') return { command: 'help' };
      throw new UsageError(`unknown db subcommand "${sub}" (expected: compact)`);
    }
    case 'help':
      return { command: 'help' };
    case 'version':
      return { command: 'version' };
    default:
      throw new UsageError(`unknown command "${first}"`);
  }
}
