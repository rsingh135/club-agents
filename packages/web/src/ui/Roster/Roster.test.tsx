import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { createAppStore } from '../../state/store.js';
import { fakeCommands, renderWithStore } from '../../ui/testing/render.js';
import {
  agentId,
  applyInputs,
  spawnInputs,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { useSetWorldApi, type WorldApi } from '../WorldApiContext.js';
import { Roster } from './Roster.js';

function RegisterWorld({ api }: { api: WorldApi }) {
  const set = useSetWorldApi();
  // Register once; cheap and deterministic in tests.
  set(api);
  return null;
}

describe('Roster', () => {
  it('lists agents and selects + focuses on click', async () => {
    const user = userEvent.setup();
    const { world: base, id } = worldWithAgent('Waddles');
    const { world } = applyInputs(base, spawnInputs(agentId(2), 'Pebble', { seed: 2 }));
    const store = createAppStore({ world });
    const api: WorldApi = { focusAgent: vi.fn(), debugEntities: () => [] };
    renderWithStore(
      <>
        <RegisterWorld api={api} />
        <Roster />
      </>,
      { store },
    );
    expect(screen.getByRole('heading', { name: 'Penguins (2)' })).toBeInTheDocument();
    const row = screen.getByRole('button', { name: /^Waddles, Test agent, Idle/ });
    await user.click(row);
    expect(store.getState().ui.selectedAgentId).toBe(id);
    expect(api.focusAgent).toHaveBeenCalledWith(id);
    expect(row).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Pebble/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('offers Stop for live agents (with confirm) and Revive/Remove for dead ones', async () => {
    const user = userEvent.setup();
    const { world: base, id } = worldWithAgent('Waddles');
    const { world } = applyInputs(base, [
      ...spawnInputs(agentId(2), 'Frosty', { seed: 2 }),
      {
        type: 'agent.exited',
        agentId: agentId(2),
        payload: { exitCode: 1, signal: null, intended: false },
      },
    ]);
    const store = createAppStore({ world });
    const commands = fakeCommands({ store });
    renderWithStore(<Roster />, { store, commands });

    await user.click(screen.getByRole('button', { name: 'Actions for Waddles' }));
    const menu = screen.getByRole('menu', { name: 'Actions for Waddles' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Open chat', 'Stop']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    expect(commands.calls).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(commands.calls[0]).toEqual({ type: 'agent.stop', agentId: id });

    await user.click(screen.getByRole('button', { name: 'Actions for Frosty' }));
    const dead = screen.getByRole('menu', { name: 'Actions for Frosty' });
    expect(
      within(dead)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Open chat', 'Revive', 'Remove']);
    await user.click(within(dead).getByRole('menuitem', { name: 'Revive' }));
    expect(commands.calls[1]).toEqual({ type: 'agent.revive', agentId: agentId(2) });
  });

  it('shows the spawn empty state and opens the spawn panel', async () => {
    const user = userEvent.setup();
    const store = createAppStore();
    renderWithStore(<Roster />, { store });
    expect(screen.getByText(/no penguins yet/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add your first penguin' }));
    expect(store.getState().ui.openPanel).toBe('spawn');
  });

  it('is keyboard operable: focus enters the menu, arrows move, confirm is a dialog, focus returns', async () => {
    const user = userEvent.setup();
    const { world, id } = worldWithAgent('Waddles');
    const store = createAppStore({ world });
    const commands = fakeCommands({ store, manual: true });
    renderWithStore(<Roster />, { store, commands });

    const trigger = screen.getByRole('button', { name: 'Actions for Waddles' });
    act(() => {
      trigger.focus();
    });
    await user.keyboard('{Enter}');
    const menu = screen.getByRole('menu', { name: 'Actions for Waddles' });
    const [chat, stop] = within(menu).getAllByRole('menuitem');
    expect(chat).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(stop).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(chat).toHaveFocus();
    await user.keyboard('{End}');
    expect(stop).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();

    // ArrowUp opens on the last item; Stop asks for confirmation outside the menu.
    await user.keyboard('{ArrowUp}');
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Stop' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    const dialog = screen.getByRole('alertdialog', { name: 'Stop Waddles?' });
    expect(within(dialog).getByRole('button', { name: 'Back' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(commands.calls[0]).toEqual({ type: 'agent.stop', agentId: id });

    // While the stop is pending the trigger stays focused (aria-disabled, not disabled).
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens chat from the keyboard via the menu or Enter on the selected row', async () => {
    const user = userEvent.setup();
    const { world, id } = worldWithAgent('Waddles');
    const store = createAppStore({ world });
    renderWithStore(<Roster />, { store });

    const row = screen.getByRole('button', { name: /^Waddles, Test agent, Idle/ });
    act(() => {
      row.focus();
    });
    await user.keyboard('{Enter}');
    expect(store.getState().ui.selectedAgentId).toBe(id);
    expect(store.getState().ui.openPanel).not.toBe('chat');
    await user.keyboard('{Enter}');
    expect(store.getState().ui.openPanel).toBe('chat');

    act(() => {
      store.getState().ui.setOpenPanel(null);
    });
    await user.click(screen.getByRole('button', { name: 'Actions for Waddles' }));
    await user.click(screen.getByRole('menuitem', { name: 'Open chat' }));
    expect(store.getState().ui.openPanel).toBe('chat');
    expect(screen.getByRole('button', { name: 'Actions for Waddles' })).toHaveFocus();
  });
});
