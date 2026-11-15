import { describe, expect, it } from 'vitest';

import { fakeAgentId } from '../__fixtures__/scenario.js';
import { sequenceEvent } from '../schemas/events.js';
import { TRANSITIONS, hasEdge, transition, triggerOf } from './transitions.js';

describe('transitions', () => {
  it('encodes the plan table', () => {
    expect(transition('starting', 'agent.ready')).toBe('idle');
    expect(transition('idle', 'turn.started')).toBe('busy');
    expect(transition('busy', 'permission.requested')).toBe('awaiting_permission');
    expect(transition('awaiting_permission', 'permission.resolved')).toBe('busy');
    expect(transition('busy', 'turn.cancelRequested')).toBe('cancelling');
    expect(transition('cancelling', 'turn.ended')).toBe('idle');
    expect(transition('busy', 'agent.stopRequested')).toBe('stopping');
    expect(transition('stopping', 'agent.exited:intended')).toBe('stopped');
    expect(transition('busy', 'agent.exited:unintended')).toBe('crashed');
    expect(transition('idle', 'agent.detached')).toBe('detached');
    expect(transition('crashed', 'agent.spawned')).toBe('starting');
    expect(transition('busy', 'agent.error')).toBe('error');
  });

  it('is total: unknown pairs return the input status', () => {
    expect(transition('stopped', 'turn.started')).toBe('stopped');
    expect(transition('idle', 'message.appended')).toBe('idle');
    expect(transition('idle', 'agent.spawned')).toBe('idle');
    expect(hasEdge('idle', 'agent.spawned')).toBe(false);
    expect(hasEdge('stopped', 'agent.spawned')).toBe(true);
    expect(TRANSITIONS['message.appended']).toBeUndefined();
  });

  it('derives the trigger from the event, splitting agent.exited', () => {
    const agentId = fakeAgentId(1);
    expect(
      triggerOf(
        sequenceEvent(
          { type: 'agent.exited', agentId, payload: { exitCode: 0, signal: null, intended: true } },
          1,
          1,
        ),
      ),
    ).toBe('agent.exited:intended');
    expect(
      triggerOf(
        sequenceEvent(
          {
            type: 'agent.exited',
            agentId,
            payload: { exitCode: 1, signal: null, intended: false },
          },
          1,
          1,
        ),
      ),
    ).toBe('agent.exited:unintended');
    expect(triggerOf(sequenceEvent({ type: 'agent.removed', agentId, payload: {} }, 1, 1))).toBe(
      'agent.removed',
    );
  });
});
