/**
 * Hub configuration: zod-validated, built from (in order of precedence) CLI
 * flags, `CLUB_AGENTS_*` environment variables and defaults.
 *
 * The bind host is fixed to `127.0.0.1` (docs/DESIGN.md "Security"); it is part
 * of the schema only so every consumer reads it from one place.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { LOG_LEVELS } from './log.js';

export const DEFAULT_PORT = 4400;
export const HUB_HOST = '127.0.0.1' as const;
export const DEFAULT_REGISTRY_URL =
  'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

/** `packages/web/dist`, relative to this file (same depth from `src/` and `dist/`). */
export function defaultWebDist(): string {
  return fileURLToPath(new URL('../../web/dist/', import.meta.url)).replace(/\/$/, '');
}

export function defaultDataDir(): string {
  return join(homedir(), '.club-agents');
}

export const HubConfigSchema = z.object({
  port: z.int().min(0).max(65535).default(DEFAULT_PORT),
  host: z.literal(HUB_HOST).default(HUB_HOST),
  dataDir: z.string().min(1).default(defaultDataDir),
  /** Re-attach (`session/load`) agents that were live when the hub last stopped. */
  autoResume: z.boolean().default(true),
  acp: z
    .object({
      fs: z
        .object({
          read: z.boolean().default(true),
          write: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  /** Auto-cancel a permission request after this long; `null` = never. */
  permissionTimeoutMs: z.int().positive().nullable().default(null),
  registryUrl: z.url().default(DEFAULT_REGISTRY_URL),
  /** Built SPA to serve; `null` serves a placeholder page. */
  webDist: z.string().min(1).nullable().default(defaultWebDist),
  logLevel: z.enum(LOG_LEVELS).default('info'),
  /** Folder the spawn dialog suggests for new agents: where the hub was started. */
  workspaceDir: z
    .string()
    .min(1)
    .default(() => process.cwd()),
});

export type HubConfig = z.infer<typeof HubConfigSchema>;
export type HubConfigInput = z.input<typeof HubConfigSchema>;

const ENV_PREFIX = 'CLUB_AGENTS_';

function envBool(value: string): boolean | undefined {
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return undefined;
}

function envInt(value: string): number | undefined {
  const n = Number.parseInt(value, 10);
  return Number.isNaN(n) ? undefined : n;
}

/** Read `CLUB_AGENTS_*` variables into a partial config (unset / blank = absent). */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): HubConfigInput {
  const out: Record<string, unknown> = {};
  const read = (name: string): string | undefined => {
    const v = env[`${ENV_PREFIX}${name}`];
    return v === undefined || v.trim() === '' ? undefined : v;
  };
  const port = read('PORT');
  if (port !== undefined) out['port'] = envInt(port);
  const dataDir = read('DATA_DIR');
  if (dataDir !== undefined) out['dataDir'] = dataDir;
  const autoResume = read('AUTO_RESUME');
  if (autoResume !== undefined) out['autoResume'] = envBool(autoResume);
  const timeout = read('PERMISSION_TIMEOUT_MS');
  if (timeout !== undefined) out['permissionTimeoutMs'] = envInt(timeout);
  const registryUrl = read('REGISTRY_URL');
  if (registryUrl !== undefined) out['registryUrl'] = registryUrl;
  const webDist = read('WEB_DIST');
  if (webDist !== undefined) out['webDist'] = webDist;
  const logLevel = read('LOG_LEVEL');
  if (logLevel !== undefined) out['logLevel'] = logLevel;
  const fsRead = read('ACP_FS_READ');
  const fsWrite = read('ACP_FS_WRITE');
  if (fsRead !== undefined || fsWrite !== undefined) {
    out['acp'] = {
      fs: {
        ...(fsRead !== undefined && { read: envBool(fsRead) }),
        ...(fsWrite !== undefined && { write: envBool(fsWrite) }),
      },
    };
  }
  return out;
}

export const CLI_USAGE = `Usage: club-agents-hub [options]

Options:
  --port <n>                    TCP port on 127.0.0.1 (default ${DEFAULT_PORT}, 0 = random)
  --data-dir <path>             State directory (default ~/.club-agents)
  --no-auto-resume              Do not re-attach agents after a restart
  --permission-timeout-ms <n>   Auto-cancel permission prompts after n ms
  --registry-url <url>          ACP agent registry JSON
  --web-dist <path>             Built web app to serve
  --log-level <level>           ${LOG_LEVELS.join('|')}
  -h, --help                    Show this help

Environment: CLUB_AGENTS_PORT, CLUB_AGENTS_DATA_DIR, CLUB_AGENTS_AUTO_RESUME,
CLUB_AGENTS_PERMISSION_TIMEOUT_MS, CLUB_AGENTS_REGISTRY_URL, CLUB_AGENTS_WEB_DIST,
CLUB_AGENTS_LOG_LEVEL, CLUB_AGENTS_ACP_FS_READ, CLUB_AGENTS_ACP_FS_WRITE.
`;

export interface CliParse {
  readonly config: HubConfigInput;
  readonly help: boolean;
}

/** Parse `club-agents-hub` flags into a partial config. Throws on unknown flags. */
export function configFromArgv(argv: readonly string[]): CliParse {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      port: { type: 'string' },
      'data-dir': { type: 'string' },
      'no-auto-resume': { type: 'boolean' },
      'permission-timeout-ms': { type: 'string' },
      'registry-url': { type: 'string' },
      'web-dist': { type: 'string' },
      'log-level': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const out: Record<string, unknown> = {};
  if (values.port !== undefined) out['port'] = envInt(values.port);
  if (values['data-dir'] !== undefined) out['dataDir'] = values['data-dir'];
  if (values['no-auto-resume'] === true) out['autoResume'] = false;
  if (values['permission-timeout-ms'] !== undefined)
    out['permissionTimeoutMs'] = envInt(values['permission-timeout-ms']);
  if (values['registry-url'] !== undefined) out['registryUrl'] = values['registry-url'];
  if (values['web-dist'] !== undefined) out['webDist'] = values['web-dist'];
  if (values['log-level'] !== undefined) out['logLevel'] = values['log-level'];
  return { config: out, help: values.help === true };
}

/** Merge partial configs (later wins, `undefined` ignored) and validate. Throws `ZodError`. */
export function resolveConfig(...layers: readonly HubConfigInput[]): HubConfig {
  const merged: Record<string, unknown> = {};
  let acp: Record<string, unknown> | undefined;
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      if (key === 'acp' && typeof value === 'object') {
        const fs = (value as { fs?: Record<string, unknown> }).fs ?? {};
        const prevFs = (acp?.['fs'] as Record<string, unknown> | undefined) ?? {};
        acp = { fs: { ...prevFs, ...stripUndefined(fs) } };
        continue;
      }
      merged[key] = value;
    }
  }
  if (acp !== undefined) merged['acp'] = acp;
  return HubConfigSchema.parse(merged);
}

function stripUndefined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined));
}
