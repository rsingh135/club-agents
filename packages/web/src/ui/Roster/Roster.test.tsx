import { screen, within } from '@testing-library/react';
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
    ).toEqual(['Stop']);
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
    ).toEqual(['Revive', 'Remove']);
    await user.click(within(dead).getByRole('menuitem', { name: 'Revive' }));
    expect(commands.calls[1]).toEqual({ type: 'agent.revive', agentId: agentId(2) });
  });

  it('shows the spawn empty state and opens the spawn panel', async () => {
    const user = userEvent.setup();
    const store = createAppStore();
    renderWithStore(<Roster />, { store });
    expect(screen.getByText(/no penguins yet/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '+ Spawn' }));
    expect(store.getState().ui.openPanel).toBe('spawn');
  });
});
