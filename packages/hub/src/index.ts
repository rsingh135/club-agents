/**
 * @club-agents/hub
 *
 * Programmatic entry point used by `@club-agents/cli` and by tests to boot a
 * hub in-process: `startHub(resolveConfig({...}))`. The `club-agents-hub` bin
 * in `main.ts` is a thin wrapper.
 */
import { PROTOCOL_VERSION } from '@club-agents/protocol';

export const HUB_NAME = 'club-agents-hub' as const;
/** Default dev port; the Vite dev server proxies `/ws` and `/api` here. */
export const DEFAULT_DEV_PORT = 4400 as const;
export const hubProtocolVersion: number = PROTOCOL_VERSION;

export {
  CLI_USAGE,
  configFromArgv,
  configFromEnv,
  DEFAULT_PORT,
  DEFAULT_REGISTRY_URL,
  defaultDataDir,
  defaultWebDist,
  HUB_HOST,
  HubConfigSchema,
  resolveConfig,
  type HubConfig,
  type HubConfigInput,
} from './config.js';
export { createLogger, silentLogger, type Logger, type LogLevel } from './log.js';
export { HubError, isHubError } from './errors.js';
export { startHub, type RunningHub, type StartHubOptions } from './start.js';
export { Hub, type CatalogPort, type HubOptions, type HubPort } from './core/hub.js';
export { type CommandOutcome } from './core/command-handler.js';
export type {
  AdapterLogLevel,
  AdapterSink,
  AgentAdapter,
  AgentEventInput,
  AgentHandle,
  AttachRequest,
  SpawnRequest,
  StopOptions,
  TurnOutcome,
} from './agents/adapter.js';
export { AdapterStartError } from './agents/adapter.js';
export { AgentManager, type AgentManagerOptions, type KindSource } from './agents/agent-manager.js';
export { AcpAdapter, createAcpAdapter, type AcpAdapterOptions } from './agents/acp/acp-adapter.js';
export { KindCatalog, type KindCatalogOptions } from './agents/catalog/catalog.js';
export { hubUrl, tokenPath } from './server/http.js';
