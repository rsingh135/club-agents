import { describe, expect, it } from 'vitest';

import { fakeAgentId, fakeTurnId, stamp } from './__fixtures__/scenario.js';
import type { Agent } from './schemas/world.js';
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
