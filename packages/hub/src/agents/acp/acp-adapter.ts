/**
 * `AcpAdapter`: the one adapter for every ACP agent (docs/DESIGN.md "ACP
 * adapter behaviour").
 *
 * spawn: launch the kind's command → `initialize` (advertising
 * `fs:{read,write}` per the request, `terminal:false`) → `session/new {cwd,
 * mcpServers: []}` → `agent.ready`. attach: same, then `session/load` with
 * replay dropped. A failure before `agent.ready` rejects with an
 * {@link AdapterStartError} whose `code` becomes `agent.error.code`
 * (`auth_required` for ACP `-32000`, else `spawn_failed` / `resume_failed`),
 * with the agent's last stderr lines in the message.
 */
import { join } from 'node:path';

import { PROTOCOL_VERSION as ACP_PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';
import {
  JsonValueSchema,
  SessionModesSchema,
  type AgentCaps,
  type JsonValue,
} from '@club-agents/protocol';
import { z } from 'zod';

import type { Logger } from '../../log.js';
import {
  AdapterStartError,
  type AdapterSink,
  type AgentAdapter,
  type AttachRequest,
  type SpawnRequest,
} from '../adapter.js';
import { AcpHandle, type AdvertisedCapabilities } from './acp-handle.js';
import {
  spawnAgentProcess,
  type AgentProcessLike,
  type ProcessExit,
  type SpawnAgentProcessOptions,
} from './process.js';

export const ACP_CLIENT_NAME = 'club-agents';
export const ACP_CLIENT_VERSION = '0.0.0';
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 60_000;
export const DEFAULT_SESSION_TIMEOUT_MS = 60_000;
export const DEFAULT_LOAD_TIMEOUT_MS = 120_000;
export const SHUTDOWN_GRACE_MS = 1_000;
/** `<dataDir>/launch`: the empty, hub-owned cwd of npx launches. */
export const LAUNCHER_DIR = 'launch';

/** JSON-RPC error code ACP agents use for "authentication required". */
export const ACP_AUTH_REQUIRED_CODE = -32000;

export interface AcpAdapterOptions {
  /** Directory for per-agent stderr logs (`<agentId>.log`); `null` disables them. */
  readonly logsDir: string | null;
  /** Hub-owned working directory for npx launches (see `process.ts`). */
  readonly launcherCwd?: string;
  readonly logger?: Logger;
  readonly initializeTimeoutMs?: number;
  readonly sessionTimeoutMs?: number;
  readonly loadTimeoutMs?: number;
  readonly cancelEscalationMs?: number;
  /** Replace the real `child_process` spawn (tests run the agent in-process). */
  readonly spawnProcess?: (options: SpawnAgentProcessOptions) => AgentProcessLike;
  readonly env?: NodeJS.ProcessEnv;
}

const InitializeResponseSchema = z
  .object({
    protocolVersion: z.number().int(),
    agentCapabilities: z
      .object({
        loadSession: z.boolean().nullish(),
        sessionCapabilities: z
          .object({ resume: z.unknown().nullish(), close: z.unknown().nullish() })
          .loose()
          .nullish(),
      })
      .loose()
      .nullish(),
    authMethods: z.array(z.unknown()).nullish(),
    agentInfo: z.unknown().nullish(),
  })
  .loose();

const NewSessionResponseSchema = z
  .object({ sessionId: z.string().min(1), modes: z.unknown().nullish() })
  .loose();

const LoadSessionResponseSchema = z.object({ modes: z.unknown().nullish() }).loose().nullish();

class ProcessExitedError extends Error {
  readonly exit: ProcessExit;

  constructor(exit: ProcessExit, during: string) {
    super(
      `agent exited during ${during} (exit code ${String(exit.exitCode)}, signal ${String(exit.signal)})`,
    );
    this.name = 'ProcessExitedError';
    this.exit = exit;
  }
}

class TimeoutError extends Error {
  constructor(during: string, ms: number) {
    super(`agent did not answer ${during} within ${String(ms)}ms`);
    this.name = 'TimeoutError';
  }
}

function toJson(value: unknown): JsonValue {
  const parsed = JsonValueSchema.safeParse(JSON.parse(JSON.stringify(value ?? null)));
  return parsed.success ? parsed.data : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AcpAdapter implements AgentAdapter {
  readonly id = 'acp' as const;
  private readonly options: AcpAdapterOptions;
  private readonly live = new Set<AcpHandle>();
  /** Handles whose start (initialize / session) is still in flight. */
  private readonly starting = new Set<AcpHandle>();
  private closed = false;

  constructor(options: AcpAdapterOptions) {
    this.options = options;
  }

  /** Handles whose process is still running (tests / diagnostics). */
  get liveHandles(): readonly AcpHandle[] {
    return [...this.live];
  }

  spawn(req: SpawnRequest, sink: AdapterSink): Promise<AcpHandle> {
    return this.start(req, sink, null);
  }

  attach(req: AttachRequest, sink: AdapterSink): Promise<AcpHandle> {
    return this.start(req, sink, req.sessionId);
  }

  /** Stop every live handle and abort starts still in flight; later spawns are refused. */
  async shutdown(): Promise<void> {
    this.closed = true;
    const handles = [...this.live];
    const starting = [...this.starting];
    this.live.clear();
    this.starting.clear();
    await Promise.all([
      ...handles.map((handle) =>
        handle.stop({ graceMs: SHUTDOWN_GRACE_MS }).catch(() => undefined),
      ),
      ...starting.map((handle) => handle.abort().catch(() => undefined)),
    ]);
  }

  private async start(
    req: SpawnRequest,
    sink: AdapterSink,
    resumeSessionId: string | null,
  ): Promise<AcpHandle> {
    if (this.closed) throw new AdapterStartError('spawn_failed', 'the ACP adapter is shut down');
    const logsDir = this.options.logsDir;
    const process = (this.options.spawnProcess ?? spawnAgentProcess)({
      kind: req.kind,
      cwd: req.cwd,
      ...(this.options.launcherCwd !== undefined && { launcherCwd: this.options.launcherCwd }),
      logFile: logsDir === null ? null : join(logsDir, `${req.agentId}.log`),
      onStderrLine: (line) => {
        sink.log('debug', line, { stream: 'stderr' });
      },
      onStdoutNoise: (line) => {
        sink.log('warn', `non-JSON line on stdout ignored: ${line}`);
      },
      onLogError: (error) => {
        sink.log('warn', 'agent log file disabled', { err: errorMessage(error) });
      },
      ...(this.options.env !== undefined && { env: this.options.env }),
    });
    const handle = new AcpHandle({
      agentId: req.agentId,
      sink,
      process,
      cwd: req.cwd,
      fs: req.fs,
      ...(this.options.cancelEscalationMs !== undefined && {
        cancelEscalationMs: this.options.cancelEscalationMs,
      }),
    });
    const failCode = resumeSessionId === null ? 'spawn_failed' : 'resume_failed';
    this.starting.add(handle);
    try {
      const agent = handle.connect();
      const initRaw = await this.settle(
        process,
        agent.request('initialize', {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: req.fs.read, writeTextFile: req.fs.write },
            terminal: false,
          },
          clientInfo: { name: ACP_CLIENT_NAME, version: ACP_CLIENT_VERSION },
        }),
        this.options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
        'initialize',
      );
      const init = InitializeResponseSchema.parse(initRaw);
      if (init.protocolVersion !== ACP_PROTOCOL_VERSION) {
        sink.log('warn', 'agent speaks a different ACP protocol version', {
          agent: init.protocolVersion,
          hub: ACP_PROTOCOL_VERSION,
        });
      }
      const advertised: AdvertisedCapabilities = {
        protocolVersion: init.protocolVersion,
        agentCapabilities: toJson(init.agentCapabilities),
        authMethods: toJson(init.authMethods ?? []),
        agentInfo: toJson(init.agentInfo),
      };
      const loadSession = init.agentCapabilities?.loadSession === true;
      const sessionCaps = init.agentCapabilities?.sessionCapabilities;
      const caps: Omit<AgentCaps, 'setMode'> = {
        prompt: true,
        cancel: true,
        loadSession,
        resume: sessionCaps?.resume != null,
      };

      let sessionId: string;
      let modesRaw: unknown;
      if (resumeSessionId === null) {
        const created = NewSessionResponseSchema.parse(
          await this.settle(
            process,
            agent.request('session/new', { cwd: req.cwd, mcpServers: [] }),
            this.options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
            'session/new',
          ),
        );
        sessionId = created.sessionId;
        modesRaw = created.modes;
      } else {
        if (!loadSession) {
          throw new AdapterStartError('resume_failed', 'the agent does not support session/load');
        }
        handle.beginReplay();
        let loaded: z.infer<typeof LoadSessionResponseSchema>;
        try {
          loaded = LoadSessionResponseSchema.parse(
            await this.settle(
              process,
              agent.request('session/load', {
                sessionId: resumeSessionId,
                cwd: req.cwd,
                mcpServers: [],
              }),
              this.options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS,
              'session/load',
            ),
          );
        } finally {
          const dropped = handle.endReplay();
          sink.log('info', 'session/load finished; replayed history dropped', { dropped });
        }
        sessionId = resumeSessionId;
        modesRaw = loaded?.modes;
      }

      let modes = undefined;
      if (modesRaw != null) {
        const parsed = SessionModesSchema.safeParse(modesRaw);
        if (parsed.success) modes = parsed.data;
        else sink.log('debug', 'session modes ignored', { reason: z.prettifyError(parsed.error) });
      }

      if (this.isClosed()) {
        throw new AdapterStartError(failCode, 'the ACP adapter shut down during start');
      }
      handle.ready({
        sessionId,
        caps: { ...caps, setMode: modes !== undefined },
        ...(modes !== undefined && { modes }),
        closeSupported: sessionCaps?.close != null,
        advertised,
      });
      this.live.add(handle);
      void handle.exited.then(() => {
        this.live.delete(handle);
      });
      return handle;
    } catch (error) {
      await handle.abort().catch(() => undefined);
      throw this.startError(error, failCode, process);
    } finally {
      this.starting.delete(handle);
    }
  }

  /** Read through a method: `shutdown` may flip it while `start` awaits. */
  private isClosed(): boolean {
    return this.closed;
  }

  /** Race a request against the process dying and a timeout. */
  private settle<T>(
    process: AgentProcessLike,
    request: Promise<T>,
    timeoutMs: number,
    during: string,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        finish(() => {
          reject(new TimeoutError(during, timeoutMs));
        });
      }, timeoutMs);
      const finish = (fn: () => void): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn();
      };
      request.then(
        (value) => {
          finish(() => {
            resolve(value);
          });
        },
        (error: unknown) => {
          // A closed stream usually means the process died: prefer that diagnosis.
          void process.waitExit(250).then((exit) => {
            finish(() => {
              reject(
                exit === null
                  ? error instanceof Error
                    ? error
                    : new Error(String(error))
                  : new ProcessExitedError(exit, during),
              );
            });
          });
        },
      );
      void process.exited.then((exit) => {
        finish(() => {
          reject(new ProcessExitedError(exit, during));
        });
      });
    });
  }

  private startError(
    error: unknown,
    failCode: 'spawn_failed' | 'resume_failed',
    process: AgentProcessLike,
  ): AdapterStartError {
    if (error instanceof AdapterStartError) return error;
    const stderr = process.recentStderr(8);
    const tail = stderr.length === 0 ? '' : `\n${stderr.join('\n')}`;
    if (error instanceof RequestError && error.code === ACP_AUTH_REQUIRED_CODE) {
      return new AdapterStartError(
        'auth_required',
        `${error.message || 'the agent requires authentication'}${tail}`,
        { cause: error },
      );
    }
    const spawnError = process.spawnError;
    const message =
      spawnError !== null
        ? `could not start the agent: ${spawnError.message}`
        : `${errorMessage(error)}${tail}`;
    this.options.logger?.debug({ err: error }, 'agent start failed');
    return new AdapterStartError(failCode, message, { cause: error });
  }
}

/** The adapter the composition root (and the CLI) wires: logs under `<dataDir>/logs`. */
export function createAcpAdapter(
  config: { readonly dataDir: string },
  logger?: Logger,
): AcpAdapter {
  return new AcpAdapter({
    logsDir: join(config.dataDir, 'logs'),
    launcherCwd: join(config.dataDir, LAUNCHER_DIR),
    ...(logger !== undefined && { logger }),
  });
}
