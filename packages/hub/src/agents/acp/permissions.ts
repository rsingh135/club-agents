/**
 * Pending `session/request_permission` calls of one ACP handle.
 *
 * Each open request owns a deferred decision; the JSON-RPC handler awaits it
 * and turns it into the ACP response. `resolve` / `settleAll` settle that
 * deferred *first* and only then report the decision through `onResolved`
 * (→ `permission.resolved`), so the agent's answer is dispatched before the
 * hub records the resolution and no update the agent sends afterwards can
 * overtake it. Every exit path (cancel, crash, stop, shutdown, timeout) goes
 * through {@link PendingPermissions.settleAll}.
 */
import {
  newId,
  type PermissionCancelReason,
  type PermissionDecision,
  type PermissionId,
  type PermissionOption,
  type ToolCallId,
  type TurnId,
} from '@club-agents/protocol';

export interface OpenedPermission {
  readonly permissionId: PermissionId;
  /** Resolves with the hub's decision; never rejects. */
  readonly decision: Promise<PermissionDecision>;
}

export interface PendingPermissionInfo {
  readonly permissionId: PermissionId;
  readonly toolCallId: ToolCallId;
  readonly turnId: TurnId | null;
  readonly options: readonly PermissionOption[];
}

interface Entry extends PendingPermissionInfo {
  readonly settle: (decision: PermissionDecision) => void;
}

export type PermissionResolvedListener = (
  permissionId: PermissionId,
  decision: PermissionDecision,
) => void;

export class PendingPermissions {
  private readonly pending = new Map<PermissionId, Entry>();
  private readonly onResolved: PermissionResolvedListener;

  constructor(onResolved: PermissionResolvedListener) {
    this.onResolved = onResolved;
  }

  get size(): number {
    return this.pending.size;
  }

  get ids(): PermissionId[] {
    return [...this.pending.keys()];
  }

  get(permissionId: PermissionId): PendingPermissionInfo | undefined {
    return this.pending.get(permissionId);
  }

  /** Register a new request; the caller emits `permission.requested` with the returned id. */
  open(
    toolCallId: ToolCallId,
    turnId: TurnId | null,
    options: readonly PermissionOption[],
  ): OpenedPermission {
    const permissionId = newId('pm');
    let settle: (decision: PermissionDecision) => void = () => undefined;
    const decision = new Promise<PermissionDecision>((resolve) => {
      settle = resolve;
    });
    this.pending.set(permissionId, { permissionId, toolCallId, turnId, options, settle });
    return { permissionId, decision };
  }

  /** Answer one request. `false` when the id is unknown or already settled. */
  resolve(permissionId: PermissionId, decision: PermissionDecision): boolean {
    const entry = this.pending.get(permissionId);
    if (entry === undefined) return false;
    this.pending.delete(permissionId);
    entry.settle(decision);
    this.onResolved(permissionId, decision);
    return true;
  }

  /** Cancel every open request with `reason`; returns the ids settled (oldest first). */
  settleAll(reason: PermissionCancelReason): PermissionId[] {
    const ids = this.ids;
    for (const permissionId of ids) {
      this.resolve(permissionId, { type: 'cancelled', reason });
    }
    return ids;
  }
}
