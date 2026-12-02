/**
 * The `AgentAdapter` contract (docs/DESIGN.md "AgentAdapter contract").
 *
 * An adapter turns one integration (ACP subprocess today, Claude Code hooks
 * observer later) into `AgentHandle`s. Adapters emit *un-sequenced* domain
 * events for their own agent through the `AdapterSink`; the `AgentManager`
 * stamps and persists them. Adapters never touch persistence or sockets.
 *
 * Ownership of event types:
 * - adapter: `agent.ready`, `agent.error` (pre-ready / resume failures),
 *   `agent.exited`, `agent.modeChanged`, `agent.commandsReplaced`,
 *   `agent.configOptionsReplaced`, `agent.infoUpdated`, `agent.planReplaced`,
 *   `agent.usageUpdated`, `agent.notice`, `agent.compaction`, `message.*`,
 *   `toolCall.*`, `permission.requested`, `permission.resolved`.
 * - manager: `agent.spawned`, `agent.stopRequested`, `agent.detached`,
 *   `agent.removed`, `agent.renamed`, `turn.*`. Adapters emitting these are
 *   dropped with a warning.
 */
import type {
  AdapterId,
  AgentCaps,
  AgentId,
  AgentKind,
  ContentBlock,
  HubEventInput,
  PermissionDecision,
  PermissionId,
  StopReason,
  TurnId,
} from '@club-agents/protocol';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An agent-scoped `HubEventInput` without `agentId`; the sink adds its agent's id. */
export type AgentEventInput = DistributiveOmit<
  Extract<HubEventInput, { agentId: AgentId }>,
  'agentId'
>;

export type AdapterLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AdapterSink {
  emit(ev: AgentEventInput): void;
  /** Diagnostics (incl. the agent's stderr lines) → hub log + per-agent ring for `agent.getLogs`. */
  log(level: AdapterLogLevel, msg: string, data?: Record<string, unknown>): void;
}

export interface SpawnRequest {
  readonly agentId: AgentId;
  readonly kind: AgentKind;
  readonly cwd: string;
  /** Auto-cancel permission prompts after this long; `null` = never. */
  readonly permissionTimeoutMs: number | null;
  /** Client file-system capability to advertise. */
  readonly fs: { readonly read: boolean; readonly write: boolean };
}

export interface AttachRequest extends SpawnRequest {
  /** Session to `session/load`; history replay must be dropped by the adapter. */
  readonly sessionId: string;
}

export interface TurnOutcome {
  readonly stopReason: StopReason;
  readonly error?: string;
}

export interface StopOptions {
  /** Time allowed for a graceful exit before escalating to SIGKILL. */
  readonly graceMs: number;
}

export interface AgentHandle {
  readonly agentId: AgentId;
  readonly caps: AgentCaps;
  /** One turn in flight per handle; the manager queues above. */
  prompt(turnId: TurnId, blocks: readonly ContentBlock[]): Promise<TurnOutcome>;
  cancel(): Promise<void>;
  /** Answer a pending permission request; `false` when the id is unknown / already settled. */
  resolvePermission(permissionId: PermissionId, decision: PermissionDecision): boolean;
  setMode?(modeId: string): Promise<void>;
  /** Idempotent. Must end with `agent.exited{intended:true}` unless the sink is closed. */
  stop(options: StopOptions): Promise<void>;
}

export interface AgentAdapter {
  readonly id: AdapterId;
  spawn?(req: SpawnRequest, sink: AdapterSink): Promise<AgentHandle>;
  attach?(req: AttachRequest, sink: AdapterSink): Promise<AgentHandle>;
  /** Release everything (processes already stopped by the manager). */
  shutdown(): Promise<void>;
}

/**
 * Rejection of `spawn` / `attach` with a stable code that the manager puts in
 * `agent.error.code` (`auth_required`, `spawn_failed`, `resume_failed`, ...).
 * Any other rejection is reported as `spawn_failed` / `resume_failed`.
 */
export class AdapterStartError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AdapterStartError';
    this.code = code;
  }
}
