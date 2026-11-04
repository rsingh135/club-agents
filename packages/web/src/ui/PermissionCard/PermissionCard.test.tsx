import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createAppStore } from '../../state/store.js';
import { fakeCommands, renderWithStore } from '../../ui/testing/render.js';
import {
  applyInputs,
  callId,
  permissionId,
  turnId,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { PermissionCard } from './PermissionCard.js';
import { PermissionBadge, PermissionStack } from './PermissionStack.js';

function pendingWorld() {
  const { world: base, id } = worldWithAgent('Waddles');
  const { world } = applyInputs(base, [
    { type: 'turn.started', agentId: id, payload: { turnId: turnId(1) } },
    {
      type: 'toolCall.upserted',
      agentId: id,
      payload: {
        toolCallId: callId(id, 1),
        turnId: turnId(1),
        acpId: 'call_1',
        title: 'Write hello.txt',
        kind: 'edit',
        status: 'pending',
        locations: [],
        content: [],
        rawInput: { path: 'hello.txt' },
        truncated: { rawInput: false, rawOutput: false },
      },
    },
    {
      type: 'permission.requested',
      agentId: id,
      payload: {
        permissionId: permissionId(1),
        toolCallId: callId(id, 1),
        turnId: turnId(1),
        options: [
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        ],
      },
    },
  ]);
  const permission = world.permissions[permissionId(1)]!;
  return { world, id, permission };
}

describe('PermissionCard', () => {
  it('renders as an alertdialog with one button per option, allow first', () => {
    const { world, permission } = pendingWorld();
    renderWithStore(<PermissionCard permission={permission} hotkeys />, {
      store: createAppStore({ world }),
    });
    const dialog = screen.getByRole('alertdialog', { name: /waddles asks permission/i });
    expect(dialog).toHaveFocus();
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.slice(0, 3)).toEqual(['Allow', 'Always allow', 'Reject']);
  });

  it('disables every option while the resolve command is pending', async () => {
    const user = userEvent.setup();
    const { world, permission } = pendingWorld();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store, manual: true });
    renderWithStore(<PermissionCard permission={permission} />, { store, commands });

    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(commands.calls[0]).toEqual({
      type: 'permission.resolve',
      permissionId: permission.id,
      choice: { type: 'option', optionId: 'allow' },
    });
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
    expect(screen.getByRole('alertdialog')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      commands.resolveNext({});
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('asks for confirmation on always-variants', async () => {
    const user = userEvent.setup();
    const { world, permission } = pendingWorld();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store });
    renderWithStore(<PermissionCard permission={permission} />, { store, commands });
    await user.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(commands.calls).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Confirm: Always allow' }));
    expect(commands.calls[0]).toMatchObject({ choice: { type: 'option', optionId: 'always' } });
  });

  it('Y allows and N rejects via keyboard only on the hotkey card, never while typing', async () => {
    const user = userEvent.setup();
    const { world, permission } = pendingWorld();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store });
    renderWithStore(
      <>
        <input aria-label="other" />
        <PermissionCard permission={permission} hotkeys />
      </>,
      { store, commands },
    );
    await user.keyboard('y');
    expect(commands.calls[0]).toMatchObject({ choice: { optionId: 'allow' } });
    await user.keyboard('n');
    expect(commands.calls[1]).toMatchObject({ choice: { optionId: 'reject' } });
    await user.click(screen.getByRole('textbox', { name: 'other' }));
    await user.keyboard('y');
    expect(commands.calls).toHaveLength(2);
  });

  it('stack + badge reflect the global pending count', () => {
    const { world, id } = pendingWorld();
    const store = createAppStore({ world });
    renderWithStore(
      <>
        <PermissionBadge />
        <PermissionStack />
      </>,
      { store },
    );
    expect(
      screen.getByRole('button', { name: '1 pending permission request' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    const { events } = applyInputs(world, [
      {
        type: 'permission.resolved',
        agentId: id,
        payload: {
          permissionId: permissionId(1),
          decision: { type: 'selected', optionId: 'allow' },
        },
      },
    ]);
    act(() => {
      store.getState().hub.applyEvents(events);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /pending permission/ })).toBeNull();
  });
});
