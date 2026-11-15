import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAppStore } from '../../state/store.js';
import { FixtureHub } from './FixtureHub.js';
import { createFixtureScript } from './fixtureWorld.js';

describe('FixtureHub', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('boots the canned world, streams the timeline and answers commands', async () => {
    const store = createAppStore();
    const script = createFixtureScript();
    const hub = new FixtureHub(store, { script, latencyMs: 10 });
    hub.start();

    expect(store.getState().hub.connection.status).toBe('fixture');
    expect(Object.keys(store.getState().hub.world.agents)).toHaveLength(4);
    expect(store.getState().hub.world.agents[script.ids.frosty]?.status).toBe('crashed');

    await vi.advanceTimersByTimeAsync(5000);
    const permission = store.getState().hub.world.permissions[script.pendingPermissionId];
    expect(permission?.state).toBe('pending');
    expect(store.getState().hub.world.agents[script.ids.waddles]?.status).toBe(
      'awaiting_permission',
    );

    const resolved = hub.send({
      type: 'permission.resolve',
      permissionId: script.pendingPermissionId,
      choice: { type: 'option', optionId: 'allow' },
    });
    await vi.advanceTimersByTimeAsync(20);
    await expect(resolved).resolves.toEqual({});
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().hub.world.agents[script.ids.waddles]?.status).toBe('idle');

    const prompt = hub.send({
      type: 'agent.prompt',
      agentId: script.ids.pebble,
      blocks: [{ type: 'text', text: 'please edit the readme' }],
    });
    await vi.advanceTimersByTimeAsync(20);
    const { turnId } = await prompt;
    await vi.advanceTimersByTimeAsync(5000);
    const pebble = store.getState().hub.world.agents[script.ids.pebble];
    expect(pebble?.currentTurnId).toBe(turnId);
    expect(pebble?.status).toBe('awaiting_permission');

    const refused = hub.send({ type: 'agent.spawn', kindId: 'codex-acp' as never, cwd: '/x' });
    const assertion = expect(refused).rejects.toMatchObject({
      code: 'install_confirmation_required',
    });
    await vi.advanceTimersByTimeAsync(20);
    await assertion;

    hub.dispose();
  });

  it('accepts a first prompt while starting and follow-ups while awaiting permission', async () => {
    const store = createAppStore();
    const hub = new FixtureHub(store, { script: createFixtureScript(), latencyMs: 10 });
    hub.start();

    const spawned = hub.send({ type: 'agent.spawn', kindId: 'test-agent' as never, cwd: '/w' });
    await vi.advanceTimersByTimeAsync(20);
    const { agentId } = await spawned;
    expect(store.getState().hub.world.agents[agentId]?.status).toBe('starting');

    // SpawnDialog sends the first prompt right away, before agent.ready.
    const first = hub.send({
      type: 'agent.prompt',
      agentId,
      blocks: [{ type: 'text', text: 'edit the readme' }],
    });
    await vi.advanceTimersByTimeAsync(20);
    const { turnId } = await first;
    await vi.advanceTimersByTimeAsync(6000);
    let agent = store.getState().hub.world.agents[agentId];
    expect(agent?.currentTurnId).toBe(turnId);
    expect(agent?.status).toBe('awaiting_permission');
    const userText = Object.values(store.getState().hub.world.messages).find(
      (m) => m.turnId === turnId && m.role === 'user',
    )?.text;
    expect(userText).toBe('edit the readme');

    // A follow-up while the permission is pending is queued, not rejected.
    const followUp = hub.send({
      type: 'agent.prompt',
      agentId,
      blocks: [{ type: 'text', text: 'then run the tests' }],
    });
    await vi.advanceTimersByTimeAsync(20);
    const { turnId: nextTurn } = await followUp;
    const permission = Object.values(store.getState().hub.world.permissions).find(
      (p) => p.agentId === agentId && p.state === 'pending',
    );
    expect(permission).toBeDefined();
    const resolved = hub.send({
      type: 'permission.resolve',
      permissionId: permission!.id,
      choice: { type: 'option', optionId: 'allow' },
    });
    await vi.advanceTimersByTimeAsync(20);
    await resolved;
    await vi.advanceTimersByTimeAsync(1000);
    agent = store.getState().hub.world.agents[agentId];
    expect(agent?.currentTurnId).toBe(nextTurn);
    await vi.advanceTimersByTimeAsync(6000);
    expect(store.getState().hub.world.agents[agentId]?.status).toBe('idle');

    hub.dispose();
  });
});
