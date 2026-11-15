import { describe, expect, it } from 'vitest';

import {
  TEST_KIND,
  fakeAgentId,
  fakeMessageId,
  fakePermissionId,
  fakeToolCallId,
  fakeTurnId,
  stamp,
} from './__fixtures__/scenario.js';
import type { HubEventInput } from './schemas/events.js';
import type { World } from './schemas/world.js';
import {
  activity,
  agentFacts,
  latestUtterance,
  messagesForAgent,
  pendingPermissions,
  pendingPermissionsForAgent,
  toolCallsForTurn,
  usagePct,
} from './selectors.js';
import { emptyWorld } from './world.js';

const A = fakeAgentId(1);
const B = fakeAgentId(2);
const T1 = fakeTurnId(1);
const M1 = fakeMessageId(1);
const M2 = fakeMessageId(2);
const C1 = fakeToolCallId(A, 1);
const P1 = fakePermissionId(1);

const spawn = (agentId: typeof A): HubEventInput => ({
  type: 'agent.spawned',
  agentId,
  payload: {
    kindId: TEST_KIND.id,
    adapter: 'acp',
    displayName: `P${agentId.slice(-1)}`,
    appearance: { color: 0xabcdef, seed: 3 },
    cwd: '/',
  },
});
const ready = (agentId: typeof A): HubEventInput => ({
  type: 'agent.ready',
  agentId,
  payload: {
    sessionId: 's',
    caps: { prompt: true, cancel: true, setMode: false, loadSession: false, resume: false },
  },
});
const world = (...inputs: HubEventInput[]): World =>
  stamp(emptyWorld(), inputs).worlds.at(-1) ?? emptyWorld();

describe('selectors', () => {
  it('agentFacts matches the GameBridge shape and derives per-status facts', () => {
    const w = world(
      spawn(A),
      spawn(B),
      ready(A),
      { type: 'turn.started', agentId: A, payload: { turnId: T1 } },
      {
        type: 'agent.planReplaced',
        agentId: A,
        payload: {
          entries: [
            { content: 'a', priority: 'high', status: 'completed' },
            { content: 'b', priority: 'low', status: 'pending' },
          ],
        },
      },
      { type: 'agent.usageUpdated', agentId: A, payload: { used: 75_000, size: 100_000 } },
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: M1, turnId: T1, role: 'agent', text: 'typing…' },
      },
    );
    const [a, b] = agentFacts(w);
    expect(a).toEqual({
      id: A,
      kindId: TEST_KIND.id,
      displayName: 'P1',
      color: 0xabcdef,
      seed: 3,
      status: 'busy',
      activeToolKind: null,
      isThinking: false,
      isTyping: true,
      hasPlan: true,
      planDone: 1,
      planTotal: 2,
      usagePct: 75,
      pendingPermissionId: null,
    });
    expect(b).toMatchObject({
      id: B,
      status: 'starting',
      usagePct: null,
      hasPlan: false,
      isTyping: false,
      isThinking: false,
    });
    expect(activity(w.agents[A]!, w)).toBe('typing');
    expect(activity(w.agents[B]!, w)).toBe('sleeping');
  });

  it('tool activity wins over text; thoughts → thinking; waiting; ghost', () => {
    const base: HubEventInput[] = [
      spawn(A),
      ready(A),
      { type: 'turn.started', agentId: A, payload: { turnId: T1 } },
    ];
    const thinking = world(...base, {
      type: 'message.appended',
      agentId: A,
      payload: { messageId: M1, turnId: T1, role: 'thought', text: 'hmm' },
    });
    expect(activity(thinking.agents[A]!, thinking)).toBe('thinking');
    expect(agentFacts(thinking)[0]).toMatchObject({ isThinking: true, isTyping: false });
    const idleBusy = world(...base);
    expect(activity(idleBusy.agents[A]!, idleBusy)).toBe('thinking');

    const tool = world(...base, {
      type: 'toolCall.upserted',
      agentId: A,
      payload: {
        toolCallId: C1,
        turnId: T1,
        acpId: 'c',
        title: 'Run',
        kind: 'execute',
        status: 'in_progress',
        locations: [],
        content: [],
        truncated: { rawInput: false, rawOutput: false },
      },
    });
    expect(activity(tool.agents[A]!, tool)).toBe('tool:execute');
    expect(agentFacts(tool)[0]).toMatchObject({
      activeToolKind: 'execute',
      isThinking: false,
      isTyping: false,
    });

    const waiting = world(...base, {
      type: 'permission.requested',
      agentId: A,
      payload: {
        permissionId: P1,
        toolCallId: C1,
        turnId: T1,
        options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }],
      },
    });
    expect(activity(waiting.agents[A]!, waiting)).toBe('waiting');
    expect(agentFacts(waiting)[0]!.pendingPermissionId).toBe(P1);
    expect(pendingPermissions(waiting).map((p) => p.id)).toEqual([P1]);
    expect(pendingPermissionsForAgent(A, waiting)).toHaveLength(1);
    expect(pendingPermissionsForAgent(B, waiting)).toHaveLength(0);

    const ghost = world(...base, {
      type: 'agent.exited',
      agentId: A,
      payload: { exitCode: 1, signal: null, intended: false },
    });
    expect(activity(ghost.agents[A]!, ghost)).toBe('ghost');
    expect(pendingPermissions(ghost)).toEqual([]);
  });

  it('messagesForAgent / toolCallsForTurn / latestUtterance', () => {
    const w = world(
      spawn(A),
      ready(A),
      { type: 'turn.started', agentId: A, payload: { turnId: T1 } },
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: M1, turnId: T1, role: 'user', text: 'do it' },
      },
      {
        type: 'message.appended',
        agentId: A,
        payload: { messageId: M2, turnId: T1, role: 'agent', text: 'ok' },
      },
      {
        type: 'toolCall.upserted',
        agentId: A,
        payload: {
          toolCallId: C1,
          turnId: T1,
          acpId: 'c',
          title: 'Read',
          kind: 'read',
          status: 'completed',
          locations: [],
          content: [],
          truncated: { rawInput: false, rawOutput: false },
        },
      },
      { type: 'message.completed', agentId: A, payload: { messageId: M2 } },
    );
    expect(messagesForAgent(A, w).map((m) => m.id)).toEqual([M1, M2]);
    expect(messagesForAgent(B, w)).toEqual([]);
    expect(toolCallsForTurn(T1, w).map((c) => c.id)).toEqual([C1]);
    expect(toolCallsForTurn(fakeTurnId(9), w)).toEqual([]);
    const utterance = latestUtterance(A, w);
    expect(utterance).toMatchObject({ messageId: M2, text: 'ok', role: 'agent' });
    expect(utterance?.completedAt).not.toBeNull();
    expect(latestUtterance(B, w)).toBeNull();
    expect(usagePct({ ...w.agents[A]!, usage: { used: 1, size: 0 } })).toBeNull();
    expect(usagePct({ ...w.agents[A]!, usage: { used: 500, size: 100 } })).toBe(100);
  });
});
