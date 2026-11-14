import { describe, expect, it } from 'vitest';

import {
  fakeAgentId,
  fakePermissionId,
  fakeToolCallId,
  fakeTurnId,
  stamp,
} from './__fixtures__/scenario.js';
import {
  defaultPenguinColor,
  PENGUIN_COLORS,
  PLAYER_PENGUIN_COLOR,
  type Agent,
} from './schemas/world.js';
import { SCHEMA_VERSION, WORLD_SCHEMA_VERSION, checkInvariants, emptyWorld } from './world.js';

const agent = fakeAgentId(1);

describe('emptyWorld', () => {
  it('starts at seq 0 with the current schema version and empty collections', () => {
    const world = emptyWorld();
    expect(world.seq).toBe(0);
    expect(world.schemaVersion).toBe(SCHEMA_VERSION);
    expect(WORLD_SCHEMA_VERSION).toBe(SCHEMA_VERSION);
    expect(Object.keys(world.agents)).toHaveLength(0);
    expect(checkInvariants(world)).toEqual([]);
  });

  it('returns a fresh object each time', () => {
    expect(emptyWorld()).not.toBe(emptyWorld());
  });
});

describe('checkInvariants', () => {
  it('flags a busy agent without a current turn and vice versa', () => {
    const { worlds } = stamp(emptyWorld(), [
      {
        type: 'agent.spawned',
        agentId: agent,
        payload: {
          kindId: 'k' as Agent['kindId'],
          adapter: 'acp',
          displayName: 'P',
          appearance: { color: 1, seed: 1 },
          cwd: '/',
        },
      },
    ]);
    const world = worlds[0]!;
    const a = world.agents[agent]!;
    const busyNoTurn = { ...world, agents: { [agent]: { ...a, status: 'busy' as const } } };
    expect(checkInvariants(busyNoTurn).join('\n')).toMatch(/status busy but currentTurnId null/);
    const idleWithTurn = { ...world, agents: { [agent]: { ...a, currentTurnId: fakeTurnId(1) } } };
    expect(checkInvariants(idleWithTurn).join('\n')).toMatch(/status starting but currentTurnId/);
  });

  it('flags awaiting_permission without a pending permission and dangling references', () => {
    const world = emptyWorld();
    const broken = {
      ...world,
      agents: {
        [agent]: {
          id: agent,
          kindId: 'k' as Agent['kindId'],
          adapter: 'acp' as const,
          displayName: 'P',
          appearance: { color: 1, seed: 1 },
          cwd: '/',
          sessionId: null,
          status: 'awaiting_permission' as const,
          statusSince: 0,
          currentTurnId: fakeTurnId(1),
          queuedPrompts: [],
          caps: { prompt: true, cancel: true, setMode: false, loadSession: false, resume: false },
          commands: [],
          configOptions: [],
          plan: [],
          compacting: false,
          turnIds: [fakeTurnId(1)],
          messageIds: [],
          toolCallIds: [],
          restartCount: 0,
        },
      },
    };
    const problems = checkInvariants(broken);
    expect(problems.join('\n')).toMatch(/0 pending permissions/);
    expect(problems.join('\n')).toMatch(/currentTurnId missing/);
    expect(problems.join('\n')).toMatch(/dangling/);
  });
});

describe('checkInvariants: tool call / permission links', () => {
  it('flags a tool call whose permissionId points at another call, and a permission on a foreign call', () => {
    const { worlds } = stamp(emptyWorld(), [
      {
        type: 'agent.spawned',
        agentId: agent,
        payload: {
          kindId: 'k' as Agent['kindId'],
          adapter: 'acp',
          displayName: 'P',
          appearance: { color: 1, seed: 1 },
          cwd: '/',
        },
      },
      {
        type: 'agent.ready',
        agentId: agent,
        payload: {
          sessionId: 's',
          caps: { prompt: true, cancel: true, setMode: false, loadSession: false, resume: false },
        },
      },
      { type: 'turn.started', agentId: agent, payload: { turnId: fakeTurnId(1) } },
      {
        type: 'permission.requested',
        agentId: agent,
        payload: {
          permissionId: fakePermissionId(1),
          toolCallId: fakeToolCallId(agent, 1),
          turnId: fakeTurnId(1),
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        },
      },
      {
        type: 'permission.requested',
        agentId: agent,
        payload: {
          permissionId: fakePermissionId(2),
          toolCallId: fakeToolCallId(agent, 2),
          turnId: fakeTurnId(1),
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        },
      },
    ]);
    const world = worlds.at(-1)!;
    expect(checkInvariants(world)).toEqual([]);
    const c1 = fakeToolCallId(agent, 1);
    const crossLinked = {
      ...world,
      toolCalls: {
        ...world.toolCalls,
        [c1]: { ...world.toolCalls[c1]!, permissionId: fakePermissionId(2) },
      },
    };
    expect(checkInvariants(crossLinked).join('\n')).toMatch(/links permission .* of /);
    const p1 = fakePermissionId(1);
    const foreignAgent = {
      ...world,
      permissions: {
        ...world.permissions,
        [p1]: { ...world.permissions[p1]!, agentId: fakeAgentId(2) },
      },
    };
    expect(checkInvariants(foreignAgent).join('\n')).toMatch(/disagree on agent/);
  });
});

describe('defaultPenguinColor', () => {
  it('skips the player blue and colours already worn', () => {
    expect(defaultPenguinColor([])).toBe(0xd8292f);
    expect(defaultPenguinColor([0xd8292f])).toBe(0x2e9b3a);
    expect(defaultPenguinColor([0x2e9b3a])).toBe(0xd8292f);
  });

  it('cycles the agent colours once every colour is taken', () => {
    const agentColors = PENGUIN_COLORS.map((c) => c.color).filter(
      (c) => c !== PLAYER_PENGUIN_COLOR,
    );
    const next = defaultPenguinColor(agentColors);
    expect(next).not.toBe(PLAYER_PENGUIN_COLOR);
    expect(agentColors).toContain(next);
  });
});
