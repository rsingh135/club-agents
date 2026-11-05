import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createAppStore } from '../../state/store.js';
import {
  agentId,
  applyInputs,
  spawnInputs,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { fakeCommands, renderWithStore } from '../testing/render.js';
import { Inspector } from './Inspector.js';

function twoAgents() {
  const { world: base, id: a } = worldWithAgent('Waddles');
  const b = agentId(2);
  const { world } = applyInputs(base, spawnInputs(b, 'Pebble', { seed: 2 }));
  return { world, a, b };
}

describe('Inspector', () => {
  it('drops fetched logs when the selected agent changes', async () => {
    const user = userEvent.setup();
    const { world, a, b } = twoAgents();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store, manual: true });
    store.getState().ui.select(a);
    renderWithStore(<Inspector />, { store, commands });
    await user.click(screen.getByRole('tab', { name: 'Logs' }));

    await user.click(screen.getByRole('button', { name: 'Fetch logs' }));
    await act(async () => {
      commands.resolveNext({ lines: ['waddles stderr'] });
      await Promise.resolve();
    });
    expect(screen.getByText('waddles stderr')).toBeInTheDocument();

    act(() => {
      store.getState().ui.select(b);
    });
    expect(screen.getByText(/stderr tail for Pebble/)).toBeInTheDocument();
    expect(screen.queryByText('waddles stderr')).toBeNull();

    // A fetch for B still in flight when the user goes back to A must not show up under A.
    await user.click(screen.getByRole('button', { name: 'Fetch logs' }));
    act(() => {
      store.getState().ui.select(a);
    });
    await act(async () => {
      commands.resolveNext({ lines: ['pebble stderr'] });
      await Promise.resolve();
    });
    expect(screen.getByText(/stderr tail for Waddles/)).toBeInTheDocument();
    expect(screen.queryByText('pebble stderr')).toBeNull();
  });

  it('renders event payloads lazily and keeps rows open while events stream', async () => {
    const user = userEvent.setup();
    const { world: base, a } = twoAgents();
    const store = createAppStore({ world: base });
    store.getState().ui.setOpenPanel('inspector');
    const { container } = renderWithStore(<Inspector />, { store });
    const { world, events } = applyInputs(base, [
      { type: 'agent.renamed', agentId: a, payload: { displayName: 'Payload-One' } },
    ]);
    act(() => {
      store.getState().hub.applyEvents(events);
    });
    expect(container.querySelectorAll('.insp-event')).toHaveLength(1);
    expect(container.querySelector('.insp-event pre')).toBeNull();

    await user.click(screen.getByText('agent.renamed'));
    expect(container.querySelector('.insp-event pre')?.textContent).toContain('Payload-One');

    const { events: more } = applyInputs(world, [
      { type: 'agent.renamed', agentId: a, payload: { displayName: 'Payload-Two' } },
    ]);
    act(() => {
      store.getState().hub.applyEvents(more);
    });
    const pres = container.querySelectorAll('.insp-event pre');
    expect(pres).toHaveLength(1);
    expect(pres[0]?.textContent).toContain('Payload-One');
  });
});
