import type { PermissionDecision, PermissionId, ToolCallId, TurnId } from '@club-agents/protocol';
import { describe, expect, it } from 'vitest';

import { PendingPermissions } from './permissions.js';

const TOOL = 'ag_01ARZ3NDEKTSV4RRFFQ69G5FAV:call_1' as ToolCallId;
const TURN = 'tn_01ARZ3NDEKTSV4RRFFQ69G5FAV' as TurnId;
const OPTIONS = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' as const }];

describe('PendingPermissions', () => {
  it('open → resolve settles the decision before reporting it', async () => {
    const order: string[] = [];
    const pending = new PendingPermissions((id, decision) => {
      order.push(`resolved:${id}:${decision.type}`);
    });
    const opened = pending.open(TOOL, TURN, OPTIONS);
    expect(opened.permissionId).toMatch(/^pm_/);
    expect(pending.size).toBe(1);
    expect(pending.get(opened.permissionId)).toMatchObject({ toolCallId: TOOL, turnId: TURN });
    void opened.decision.then((d) => order.push(`decided:${d.type}`));

    expect(pending.resolve(opened.permissionId, { type: 'selected', optionId: 'allow' })).toBe(
      true,
    );
    expect(pending.size).toBe(0);
    await expect(opened.decision).resolves.toEqual({ type: 'selected', optionId: 'allow' });
    // The deferred is settled (synchronously) before `onResolved` fires; the
    // awaiting handler then runs as a microtask.
    expect(order).toEqual([`resolved:${opened.permissionId}:selected`, 'decided:selected']);
  });

  it('resolve is idempotent and false for unknown ids', () => {
    const pending = new PendingPermissions(() => undefined);
    const opened = pending.open(TOOL, null, OPTIONS);
    expect(
      pending.resolve('pm_01ARZ3NDEKTSV4RRFFQ69G5FAV' as PermissionId, cancelled('user')),
    ).toBe(false);
    expect(pending.resolve(opened.permissionId, cancelled('user'))).toBe(true);
    expect(pending.resolve(opened.permissionId, cancelled('user'))).toBe(false);
  });

  it('settleAll cancels everything with the reason, oldest first', async () => {
    const seen: Array<[PermissionId, PermissionDecision]> = [];
    const pending = new PendingPermissions((id, decision) => {
      seen.push([id, decision]);
    });
    const a = pending.open(TOOL, TURN, OPTIONS);
    const b = pending.open(TOOL, TURN, OPTIONS);
    expect(pending.settleAll('agent_exited')).toEqual([a.permissionId, b.permissionId]);
    expect(pending.ids).toEqual([]);
    expect(seen).toEqual([
      [a.permissionId, cancelled('agent_exited')],
      [b.permissionId, cancelled('agent_exited')],
    ]);
    await expect(a.decision).resolves.toEqual(cancelled('agent_exited'));
    expect(pending.settleAll('hub_shutdown')).toEqual([]);
  });
});

function cancelled(reason: 'user' | 'agent_exited' | 'hub_shutdown'): PermissionDecision {
  return { type: 'cancelled', reason };
}
