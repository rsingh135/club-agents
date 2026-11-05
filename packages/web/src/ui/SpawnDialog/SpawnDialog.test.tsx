import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { createAppStore } from '../../state/store.js';
import { fakeCommands, renderWithStore } from '../../ui/testing/render.js';
import {
  agentId,
  TEST_KIND,
  UNINSTALLED_KIND,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { suggestName } from './names.js';
import { isAbsolutePath, loadRecentCwds, rememberCwd } from './recentCwds.js';
import { launchSummary, SpawnDialog, validateSpawn } from './SpawnDialog.js';

function memStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('validateSpawn', () => {
  it('requires a kind and an absolute cwd', () => {
    expect(
      validateSpawn({ kind: undefined, cwd: '', confirmInstall: false, displayName: '' }),
    ).toEqual({
      kind: 'Pick an agent kind.',
      cwd: 'Working directory is required.',
    });
    expect(
      validateSpawn({
        kind: TEST_KIND,
        cwd: 'relative/dir',
        confirmInstall: false,
        displayName: '',
      }).cwd,
    ).toMatch(/absolute/);
    expect(
      validateSpawn({ kind: TEST_KIND, cwd: '/ok', confirmInstall: false, displayName: '' }),
    ).toEqual({});
  });
  it('requires confirmInstall for uninstalled kinds', () => {
    expect(
      validateSpawn({ kind: UNINSTALLED_KIND, cwd: '/ok', confirmInstall: false, displayName: '' })
        .confirmInstall,
    ).toBeDefined();
    expect(
      validateSpawn({ kind: UNINSTALLED_KIND, cwd: '/ok', confirmInstall: true, displayName: '' }),
    ).toEqual({});
  });
});

describe('helpers', () => {
  it('isAbsolutePath accepts posix, home and windows paths', () => {
    expect(isAbsolutePath('/a')).toBe(true);
    expect(isAbsolutePath('~/a')).toBe(true);
    expect(isAbsolutePath('C:\\x')).toBe(true);
    expect(isAbsolutePath('a/b')).toBe(false);
  });
  it('recent cwds are deduped, newest first, capped', () => {
    const storage = memStorage();
    rememberCwd(storage, '/a');
    rememberCwd(storage, '/b');
    expect(rememberCwd(storage, '/a')).toEqual(['/a', '/b']);
    for (let i = 0; i < 20; i += 1) rememberCwd(storage, `/x${i}`);
    expect(loadRecentCwds(storage)).toHaveLength(8);
  });
  it('suggestName skips taken names', () => {
    expect(suggestName(['Waddles'])).toBe('Pebble');
    expect(suggestName([])).toBe('Waddles');
  });
});

describe('SpawnDialog', () => {
  it('shows validation errors and does not send', async () => {
    const user = userEvent.setup();
    const { world } = worldWithAgent();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store });
    renderWithStore(<SpawnDialog onClose={() => undefined} storage={memStorage()} />, {
      store,
      commands,
    });
    await user.clear(screen.getByRole('combobox', { name: 'Working directory' }));
    await user.click(screen.getByRole('button', { name: 'Spawn' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Working directory is required.');
    expect(commands.calls).toHaveLength(0);
  });

  it('requires install confirmation for an uninstalled kind, then spawns with confirmInstall', async () => {
    const user = userEvent.setup();
    const { world } = worldWithAgent();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store, manual: true });
    const onClose = vi.fn();
    const storage = memStorage();
    renderWithStore(<SpawnDialog onClose={onClose} storage={storage} />, { store, commands });

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Agent kind' }),
      UNINSTALLED_KIND.id,
    );
    expect(screen.getByText('not installed')).toBeInTheDocument();
    await user.type(screen.getByRole('combobox', { name: 'Working directory' }), '/Users/me/proj');
    await user.click(screen.getByRole('button', { name: 'Spawn' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/confirm the install/i);
    expect(commands.calls).toHaveLength(0);

    await user.click(screen.getByRole('checkbox'));
    await user.type(screen.getByRole('textbox', { name: /First prompt/ }), 'start here');
    const suggested = screen.getByRole('textbox', { name: /^Name/ }).getAttribute('placeholder');
    expect(suggested).not.toBe('Waddles'); // the only taken name is skipped
    await user.click(screen.getByRole('button', { name: 'Spawn' }));
    expect(commands.calls[0]).toEqual({
      type: 'agent.spawn',
      kindId: UNINSTALLED_KIND.id,
      cwd: '/Users/me/proj',
      displayName: suggested,
      confirmInstall: true,
    });
    expect(screen.getByRole('button', { name: 'Spawning…' })).toBeDisabled();

    await act(async () => {
      commands.resolveNext({ agentId: agentId(9) });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(commands.calls[1]).toMatchObject({ type: 'agent.prompt', agentId: agentId(9) });
    expect(onClose).toHaveBeenCalled();
    expect(loadRecentCwds(storage)).toEqual(['/Users/me/proj']);
    expect(store.getState().ui.selectedAgentId).toBe(agentId(9));
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithStore(<SpawnDialog onClose={onClose} storage={memStorage()} />, {
      store: createAppStore({ world: worldWithAgent().world }),
    });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('launchSummary', () => {
  it('shows the pinned npx spec once (no doubled version)', () => {
    expect(
      launchSummary({
        id: 'claude-acp' as never,
        name: 'Claude Agent',
        version: '0.100.0',
        source: 'registry',
        launch: { type: 'npx', package: '@agentclientprotocol/claude-agent-acp@0.100.0', args: [] },
        installed: false,
      }),
    ).toBe('npx @agentclientprotocol/claude-agent-acp@0.100.0');
  });
});
