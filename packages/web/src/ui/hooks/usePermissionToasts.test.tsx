import { act } from '@testing-library/react';
import type { AgentId, HubEventInput } from '@club-agents/protocol';
import { describe, expect, it } from 'vitest';

import {
  applyInputs,
  callId,
  permissionId,
  turnId,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { renderWithStore } from '../testing/render.js';
import { usePermissionToasts } from './usePermissionToasts.js';

function Probe(): null {
  usePermissionToasts();
  return null;
}

function requestInputs(id: AgentId, n: number): HubEventInput[] {
  return [
    {
      type: 'toolCall.upserted',
      agentId: id,
      payload: {
        toolCallId: callId(id, n),
        turnId: turnId(1),
        acpId: `call_${n}`,
        title: `Edit file ${n}`,
        kind: 'edit',
        status: 'pending',
        locations: [],
        content: [],
        rawInput: {},
        truncated: { rawInput: false, rawOutput: false },
      },
    },
    {
      type: 'permission.requested',
      agentId: id,
      payload: {
        permissionId: permissionId(n),
        toolCallId: callId(id, n),
        turnId: turnId(1),
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      },
    },
  ];
}

describe('usePermissionToasts', () => {
  it('stays quiet for permissions already pending in a snapshot, toasts live ones', () => {
    const { world: base, id } = worldWithAgent('Waddles');
    const started = applyInputs(base, [
      { type: 'turn.started', agentId: id, payload: { turnId: turnId(1) } },
    ]).world;
    const withFirst = applyInputs(started, requestInputs(id, 1));
    const { store } = renderWithStore(<Probe />);

    // Page load / reconnect: the snapshot already holds a pending permission.
    act(() => {
      store.getState().hub.applySnapshot(withFirst.world);
    });
    expect(store.getState().ui.toasts).toEqual([]);

    // A permission arriving live does toast.
    const withSecond = applyInputs(withFirst.world, requestInputs(id, 2));
    act(() => {
      store.getState().hub.applyEvents(withSecond.events);
    });
    expect(store.getState().ui.toasts).toHaveLength(1);
    expect(store.getState().ui.toasts[0]).toMatchObject({
      title: 'Waddles asks permission',
      detail: 'Edit file 2',
    });
  });
});
