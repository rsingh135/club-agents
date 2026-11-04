import { emptyWorld } from '@club-agents/protocol';
import { describe, expect, it } from 'vitest';

import {
  TEST_KIND,
  agentId,
  applyInputs,
  messageId,
  spawnInputs,
  turnId,
} from '../state/testing/worldBuilder.js';
import {
  bubbleTail,
  commandKeyOf,
  createAgentFactsSelector,
  createBubbleTextAccessor,
  selectAgentFacts,
  selectAgents,
} from './selectors.js';
import { createAppStore } from './store.js';

const A = agentId(1);
const B = agentId(2);

function twoAgents() {
  return applyInputs(emptyWorld(), [
    { type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } },
    ...spawnInputs(A, 'Waddles', { seed: 1 }),
    ...spawnInputs(B, 'Pebble', { seed: 2 }),
  ]).world;
}

describe('createAgentFactsSelector', () => {
  it('returns the same array for the same world', () => {
    const select = createAgentFactsSelector();
    const world = twoAgents();
    expect(select(world)).toBe(select(world));
  });

  it('keeps element identity for untouched agents and the array when nothing changed', () => {
    const select = createAgentFactsSelector();
    const world = twoAgents();
    const first = select(world);
    // Streaming text on A must not change A's facts (message text never flows to the game).
    const streaming = applyInputs(world, [
      { type: 'turn.started', agentId: A, payload: { turnId: turnId(1) } },
    ]).world;
    const second = select(streaming);
    expect(second).not.toBe(first);
    expect(second[0]?.status).toBe('busy');
    expect(second[1]).toBe(first[1]);

    const more = applyInputs(streaming, [
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: messageId(1), turnId: turnId(1), role: 'agent', text: 'hello' },
      },
    ]).world;
    const third = select(more);
    // isTyping flips from thinking->typing on the first chunk; later chunks change nothing.
    const even = applyInputs(more, [
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: messageId(1), turnId: turnId(1), role: 'agent', text: ' world' },
      },
    ]).world;
    expect(select(even)).toBe(third);
  });

  it('module-level selectAgentFacts is stable across unrelated ui changes', () => {
    const store = createAppStore({ world: twoAgents() });
    const a = selectAgentFacts(store.getState());
    store.getState().ui.select(A);
    expect(selectAgentFacts(store.getState())).toBe(a);
    expect(selectAgents(store.getState())).toBe(selectAgents(store.getState()));
  });
});

describe('bubbleTail', () => {
  it('returns short text unchanged', () => {
    expect(bubbleTail('Hi there.')).toBe('Hi there.');
  });
  it('cuts at a sentence boundary from the end', () => {
    const text = `${'A'.repeat(100)}. Second sentence here. Third one!`;
    expect(bubbleTail(text, 60)).toBe('Second sentence here. Third one!');
  });
  it('falls back to a hard tail with an ellipsis', () => {
    const text = 'x'.repeat(300);
    const tail = bubbleTail(text, 50);
    expect(tail.length).toBe(50);
    expect(tail.startsWith('…')).toBe(true);
  });
});

describe('createBubbleTextAccessor', () => {
  it('recomputes at most once per throttle window per agent', () => {
    let now = 0;
    let world = applyInputs(twoAgents(), [
      { type: 'turn.started', agentId: A, payload: { turnId: turnId(1) } },
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: messageId(1), turnId: turnId(1), role: 'agent', text: 'one' },
      },
    ]).world;
    const bubble = createBubbleTextAccessor(() => world, { now: () => now, throttleMs: 300 });
    expect(bubble(A)?.text).toBe('one');
    world = applyInputs(world, [
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: messageId(1), turnId: turnId(1), role: 'agent', text: ' two' },
      },
    ]).world;
    now = 100;
    expect(bubble(A)?.text).toBe('one');
    now = 300;
    expect(bubble(A)?.text).toBe('one two');
    expect(bubble(B)).toBeNull();
  });
});

describe('commandKeyOf', () => {
  it('names the target', () => {
    expect(commandKeyOf({ type: 'agent.cancel', agentId: A })).toBe(`agent.cancel:${A}`);
    expect(commandKeyOf({ type: 'kinds.refresh' })).toBe('kinds.refresh');
  });
});
