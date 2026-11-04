import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { buildScenario } from '../__fixtures__/scenario.js';
import { type AgentStatus, WorldSchema } from '../schemas/world.js';
import { checkInvariants, emptyWorld } from '../world.js';
import { reduce, replay } from './reduce.js';
import { TRANSITIONS, transition, triggerOf } from './transitions.js';

// `size: 'max'` makes lengths span the whole range; the default biases towards ~10 items.
const choices = (maxLength: number) =>
  fc.array(fc.nat({ max: 100_000 }), { minLength: 1, maxLength, size: 'max' });

describe('reducer properties', () => {
  it('never throws on generated logs and keeps every invariant after every step', () => {
    fc.assert(
      fc.property(choices(120), (cs) => {
        const events = buildScenario(cs, { maxAgents: 3 });
        let world = emptyWorld();
        for (const event of events) {
          world = reduce(world, event);
          expect(world.seq).toBe(event.seq);
          const problems = checkInvariants(world);
          if (problems.length > 0)
            throw new Error(`after ${event.type} #${event.seq}: ${problems.join('; ')}`);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('snapshot/replay equivalence: fold(events) == fold(parse(json(fold(events[..k]))), events[k..]) for all k', () => {
    fc.assert(
      fc.property(choices(70), (cs) => {
        const events = buildScenario(cs);
        const worlds = [emptyWorld()];
        for (const event of events) worlds.push(reduce(worlds[worlds.length - 1]!, event));
        const final = worlds[worlds.length - 1]!;
        for (let k = 0; k < worlds.length; k += 1) {
          const snapshot = WorldSchema.parse(JSON.parse(JSON.stringify(worlds[k])));
          expect(replay(snapshot, events.slice(k))).toEqual(final);
        }
      }),
      { numRuns: 60 },
    );
  });

  it('status only changes along TRANSITIONS edges, only for the addressed agent', () => {
    fc.assert(
      fc.property(choices(120), (cs) => {
        const events = buildScenario(cs);
        let world = emptyWorld();
        for (const event of events) {
          const next = reduce(world, event);
          for (const before of Object.values(world.agents)) {
            const after = next.agents[before.id];
            if (!after) {
              expect(event.type).toBe('agent.removed');
              expect(event.agentId).toBe(before.id);
              continue;
            }
            if (after.status === before.status) {
              expect(after.statusSince).toBe(before.statusSince);
              continue;
            }
            expect(event.agentId).toBe(before.id);
            expect(after.status).toBe(transition(before.status, triggerOf(event)));
            expect(after.statusSince).toBe(event.ts);
          }
          for (const after of Object.values(next.agents)) {
            if (!(after.id in world.agents)) {
              expect(event.type).toBe('agent.spawned');
              expect(after.status).toBe('starting');
            }
          }
          world = next;
        }
      }),
      { numRuns: 150 },
    );
  });

  it('structural sharing: entities not addressed by the event keep their identity', () => {
    fc.assert(
      fc.property(choices(100), (cs) => {
        const events = buildScenario(cs);
        let world = emptyWorld();
        for (const event of events) {
          const next = reduce(world, event);
          for (const agent of Object.values(world.agents)) {
            if (agent.id !== event.agentId) expect(next.agents[agent.id]).toBe(agent);
          }
          if (event.agentId === undefined) {
            expect(next.agents).toBe(world.agents);
            expect(next.turns).toBe(world.turns);
            expect(next.messages).toBe(world.messages);
            expect(next.toolCalls).toBe(world.toolCalls);
            expect(next.permissions).toBe(world.permissions);
            if (event.type !== 'kinds.replaced') expect(next.kinds).toBe(world.kinds);
          } else {
            expect(next.kinds).toBe(world.kinds);
            for (const turn of Object.values(world.turns)) {
              if (turn.agentId !== event.agentId) expect(next.turns[turn.id]).toBe(turn);
            }
            for (const message of Object.values(world.messages)) {
              if (message.agentId !== event.agentId)
                expect(next.messages[message.id]).toBe(message);
            }
            for (const toolCall of Object.values(world.toolCalls)) {
              if (toolCall.agentId !== event.agentId)
                expect(next.toolCalls[toolCall.id]).toBe(toolCall);
            }
          }
          world = next;
        }
      }),
      { numRuns: 100 },
    );
  });

  it('bounds are respected with tiny limits and messages are pruned oldest-first', () => {
    const bounds = { maxMessagesPerAgent: 4, maxToolCallsPerAgent: 3, maxTurnsPerAgent: 2 };
    fc.assert(
      fc.property(choices(160), (cs) => {
        const events = buildScenario(cs, { maxAgents: 2, bounds });
        let world = emptyWorld();
        for (const event of events) {
          const next = reduce(world, event, { bounds });
          const problems = checkInvariants(next, bounds);
          if (problems.length > 0)
            throw new Error(`after ${event.type} #${event.seq}: ${problems.join('; ')}`);
          for (const before of Object.values(world.agents)) {
            const after = next.agents[before.id];
            if (!after) continue;
            const kept = new Set(after.messageIds);
            const survivors = before.messageIds.filter((id) => kept.has(id));
            expect(survivors).toEqual(
              before.messageIds.slice(before.messageIds.length - survivors.length),
            );
            expect(after.messageIds.slice(0, survivors.length)).toEqual(survivors);
          }
          world = next;
        }
      }),
      { numRuns: 100 },
    );
  });

  it('every transition target is a valid status and the table has no self-loops', () => {
    const statuses = new Set<string>([
      'starting',
      'idle',
      'busy',
      'awaiting_permission',
      'cancelling',
      'stopping',
      'stopped',
      'crashed',
      'error',
      'detached',
    ]);
    for (const [trigger, edges] of Object.entries(TRANSITIONS)) {
      for (const [from, to] of Object.entries(edges)) {
        expect(statuses.has(from), `${trigger} from ${from}`).toBe(true);
        expect(statuses.has(to), `${trigger} to ${to}`).toBe(true);
        expect(from, `${trigger} self-loop`).not.toBe(to);
      }
    }
    for (const from of statuses) {
      expect(transition(from as AgentStatus, 'agent.renamed')).toBe(from);
    }
  });
});
