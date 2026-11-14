import { PENGUIN_COLORS } from '@club-agents/protocol';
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
import {
  folderName,
  launchSummary,
  matchesKind,
  SpawnDialog,
  sortKinds,
  validateSpawn,
  withInlineCode,
} from './SpawnDialog.js';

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
      kind: 'Pick an agent.',
      cwd: 'Project folder is required.',
    });
    expect(
      validateSpawn({
        kind: TEST_KIND,
        cwd: 'relative/dir',
        confirmInstall: false,
        displayName: '',
      }).cwd,
    ).toMatch(/full path/);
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

describe('kind ordering and search', () => {
  const kind = (id: string, name: string, installed: boolean) => ({
    ...UNINSTALLED_KIND,
    id: id as never,
    name,
    installed,
  });
  it('puts real agents first: installed, then featured, then A–Z; demo kinds last', () => {
    const sorted = sortKinds([
      TEST_KIND,
      kind('zeta', 'Zeta', false),
      kind('amp-acp', 'Amp', false),
      kind('codex-acp', 'Codex', false),
      kind('claude-acp', 'Claude Agent', false),
      kind('mine', 'Mine', true),
    ]).map((item) => item.id);
    expect(sorted).toEqual(['mine', 'claude-acp', 'codex-acp', 'amp-acp', 'zeta', 'test-agent']);
  });
  it('matches name, id or description, case-insensitively', () => {
    expect(matchesKind(TEST_KIND, 'TEST')).toBe(true);
    expect(matchesKind(UNINSTALLED_KIND, 'codex-acp')).toBe(true);
    expect(matchesKind(UNINSTALLED_KIND, 'nope')).toBe(false);
    expect(matchesKind(UNINSTALLED_KIND, '  ')).toBe(true);
  });
  it('folderName keeps the last path segment', () => {
    expect(folderName('/Users/me/proj/')).toBe('proj');
    expect(folderName('C:\\work\\app')).toBe('app');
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
    await user.clear(screen.getByRole('combobox', { name: 'Project folder' }));
    await user.click(screen.getByRole('button', { name: 'Add penguin' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Project folder is required.');
    expect(commands.calls).toHaveLength(0);
  });

  it('prefills the folder from the hub when there is no recent one', () => {
    const store = createAppStore({ world: worldWithAgent().world });
    store.getState().hub.setConnection({ defaultCwd: '/srv/hub-start' });
    renderWithStore(<SpawnDialog onClose={() => undefined} storage={memStorage()} />, { store });
    expect(screen.getByRole('combobox', { name: 'Project folder' })).toHaveValue('/srv/hub-start');
  });

  it('prefers the most recent folder over the hub default', () => {
    const store = createAppStore({ world: worldWithAgent().world });
    store.getState().hub.setConnection({ defaultCwd: '/srv/hub-start' });
    const storage = memStorage();
    rememberCwd(storage, '/Users/me/recent');
    renderWithStore(<SpawnDialog onClose={() => undefined} storage={storage} />, { store });
    expect(screen.getByRole('combobox', { name: 'Project folder' })).toHaveValue(
      '/Users/me/recent',
    );
  });

  it('requires download confirmation for an uninstalled kind, then spawns with colour and first task', async () => {
    const user = userEvent.setup();
    const { world } = worldWithAgent();
    const store = createAppStore({ world });
    const commands = fakeCommands({ store, manual: true });
    const onClose = vi.fn();
    const storage = memStorage();
    renderWithStore(<SpawnDialog onClose={onClose} storage={storage} />, { store, commands });

    await user.click(screen.getByRole('radio', { name: /Codex/ }));
    expect(screen.getByRole('radio', { name: /Codex/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Purple' }));
    await user.type(screen.getByRole('combobox', { name: 'Project folder' }), '/Users/me/proj');
    await user.click(screen.getByRole('button', { name: 'Add penguin' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/confirm the download/i);
    expect(commands.calls).toHaveLength(0);

    await user.click(screen.getByRole('checkbox'));
    await user.type(screen.getByRole('textbox', { name: /First task/ }), 'start here');
    const suggested = screen.getByRole('textbox', { name: 'Name' }).getAttribute('placeholder');
    expect(suggested).not.toBe('Waddles'); // the only taken name is skipped
    await user.click(screen.getByRole('button', { name: 'Add penguin' }));
    expect(commands.calls[0]).toEqual({
      type: 'agent.spawn',
      kindId: UNINSTALLED_KIND.id,
      cwd: '/Users/me/proj',
      displayName: suggested,
      color: PENGUIN_COLORS.find((item) => item.name === 'Purple')?.color,
      confirmInstall: true,
    });
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled();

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

  it('lists the demo kind last and picks the first real agent', () => {
    const store = createAppStore({ world: worldWithAgent().world });
    const commands = fakeCommands({ store });
    renderWithStore(<SpawnDialog onClose={() => undefined} storage={memStorage()} />, {
      store,
      commands,
    });
    // Only two kinds in this world, so no search box: the demo kind is listed last.
    expect(screen.queryByRole('searchbox')).toBeNull();
    const radios = screen.getAllByRole('radio', { name: /Codex|Test agent/ });
    expect(radios.map((radio) => radio.getAttribute('value'))).toEqual(['codex-acp', 'test-agent']);
    expect(radios[0]).toBeChecked();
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

describe('withInlineCode', () => {
  it('turns backtick spans into <code> and leaves the rest as text', () => {
    const parts = withInlineCode('Claude Code (needs `claude login`).');
    expect(parts[0]).toBe('Claude Code (needs ');
    expect(parts[1]).toMatchObject({ type: 'code', props: { children: 'claude login' } });
    expect(parts[2]).toBe(').');
    expect(withInlineCode('no code here')).toEqual(['no code here']);
    expect(withInlineCode('stray ` tick')).toEqual(['stray ` tick']);
  });
});
