/**
 * @club-agents/cli
 *
 * Library surface of the `club-agents` command, exposed so the pieces are
 * testable and reusable: argument parsing, the `start` runner, `doctor`,
 * `db compact` and web-dist resolution. `main.ts` is the thin bin wrapper around `cli.ts`.
 */
export const CLI_NAME = 'club-agents' as const;

export { CLI_USAGE, parseCliArgs, UsageError, type CliArgs, type StartArgs } from './args.js';
export { cliVersion } from './version.js';
export { resolveWebDist, type WebDistResolution } from './web-dist.js';
export { defaultAdapters } from './adapters.js';
export { runStart, type StartDeps } from './start.js';
export {
  AGENT_CLIS,
  formatDoctorReport,
  runDoctor,
  type AgentCli,
  type DoctorCheck,
  type DoctorDeps,
  type DoctorReport,
  type DoctorStatus,
} from './doctor.js';
export { isSupportedNode, MIN_NODE_LABEL, MIN_NODE_VERSION } from './node-version.js';
export { compactDatabase, DB_FILE, type CompactResult } from './db.js';
