import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentId, HubEventInput, PermissionOptionKind } from '@club-agents/protocol';

import { createAppStore } from '../../state/store.js';
import { fakeCommands, renderWithStore } from '../../ui/testing/render.js';
import {
  applyInputs,
  callId,
  permissionId,
  turnId,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { HOTKEY_ARM_DELAY_MS, PermissionCard } from './PermissionCard.js';
import { PermissionBadge, PermissionStack } from './PermissionStack.js';

type Options = Array<{ optionId: string; name: string; kind: PermissionOptionKind }>;

const DEFAULT_OPTIONS: Options = [
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
];

function requestInputs(id: AgentId, n: number, options: Options): HubEventInput[] {
  return [
    {
      type: 'toolCall.upserted',
      agentId: id,
      payload: {
        toolCallId: callId(id, n),
        turnId: turnId(1),
        acpId: `call_${n}`,
        title: n === 1 ? 'Write hello.txt' : `Tool ${n}`,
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
        permissionId: permissionId(n),
        toolCallId: callId(id, n),
        turnId: turnId(1),
        options,
      },
    },
  ];
}

function pendingWorld(options: Options = DEFAULT_OPTIONS) {
  const { world: base, id } = worldWithAgent('Waddles');
  const { world } = applyInputs(base, [
    { type: 'turn.started', agentId: id, payload: { turnId: turnId(1) } },
    ...requestInputs(id, 1, options),
  ]);
  const permission = world.permissions[permissionId(1)]!;
  return { world, id, permission };
}

afterEach(() => {
  vi.useRealTimers();
});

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
        <PermissionCard permission={permission} hotkeys armDelayMs={0} />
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

  it('never steals focus from an input, so typing cannot answer a request', async () => {
    const user = userEvent.setup();
    const { world: base, id } = worldWithAgent('Waddles');
    const { world: busy } = applyInputs(base, [
      { type: 'turn.started', agentId: id, payload: { turnId: turnId(1) } },
    ]);
    const store = createAppStore({ world: busy });
    const commands = fakeCommands({ store });
    renderWithStore(
      <>
        <textarea aria-label="prompt" />
        <PermissionStack armDelayMs={0} />
      </>,
      { store, commands },
    );
    const textarea = screen.getByRole('textbox', { name: 'prompt' });
    await user.click(textarea);
    await user.keyboard('ok');
    const { events } = applyInputs(busy, requestInputs(id, 1, DEFAULT_OPTIONS));
    act(() => {
      store.getState().hub.applyEvents(events);
    });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(textarea).toHaveFocus();
    await user.keyboard(' yes');
    expect(textarea).toHaveValue('ok yes');
    expect(commands.calls).toHaveLength(0);
  });

  it('binds Y/N to the card that holds focus, and passes focus on when it resolves', async () => {
    const user = userEvent.setup();
    const { world: one, id } = pendingWorld();
    const { world } = applyInputs(one, requestInputs(id, 2, DEFAULT_OPTIONS));
    const store = createAppStore({ world });
    const commands = fakeCommands({ store, manual: true });
    renderWithStore(<PermissionStack armDelayMs={0} />, { store, commands });
    const front = document.querySelector<HTMLElement>(`[data-permission-id="${permissionId(1)}"]`);
    const back = document.querySelector<HTMLElement>(`[data-permission-id="${permissionId(2)}"]`);
    expect(front).toHaveFocus();

    // Focus the other (newer) card: Y must answer that one, not the front card.
    act(() => {
      back?.focus();
    });
    await user.keyboard('y');
    expect(commands.calls).toEqual([
      {
        type: 'permission.resolve',
        permissionId: permissionId(2),
        choice: { type: 'option', optionId: 'allow' },
      },
    ]);

    // The front card resolves and unmounts; the remaining card takes over focus.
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
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(back).toHaveFocus();
  });

  it('ignores Y/N during the arming delay after a card appears', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    const { world, permission } = pendingWorld();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store });
    renderWithStore(<PermissionCard permission={permission} hotkeys />, { store, commands });
    await user.keyboard('y');
    expect(commands.calls).toHaveLength(0);
    vi.setSystemTime(Date.now() + HOTKEY_ARM_DELAY_MS + 1);
    await user.keyboard('y');
    expect(commands.calls[0]).toMatchObject({ choice: { optionId: 'allow' } });
  });

  it('disarms Y/N while an always-variant is being confirmed', async () => {
    const user = userEvent.setup();
    const { world, permission } = pendingWorld();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store });
    renderWithStore(<PermissionCard permission={permission} hotkeys armDelayMs={0} />, {
      store,
      commands,
    });
    await user.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(screen.queryByText(/allow ·/)).toBeNull();
    await user.keyboard('y');
    await user.keyboard('n');
    expect(commands.calls).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Confirm: Always allow' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Confirm: Always allow' })).toBeNull();
  });

  it('only shows hotkey hints for options that exist', () => {
    const { world, permission } = pendingWorld([
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'never', name: 'Never', kind: 'reject_always' },
    ]);
    const { container } = renderWithStore(<PermissionCard permission={permission} hotkeys />, {
      store: createAppStore({ world }),
    });
    expect(container.querySelector('.perm__keys')).toBeNull();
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
