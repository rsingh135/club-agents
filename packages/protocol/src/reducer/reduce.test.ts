import { describe, expect, it } from 'vitest';

import {
  T0,
  TEST_KIND,
  fakeAgentId,
  fakeMessageId,
  fakePermissionId,
  fakeToolCallId,
  fakeTurnId,
  stamp,
} from '../__fixtures__/scenario.js';
import { MAX_MESSAGE_BLOCKS, MESSAGE_TEXT_MAX_CHARS } from '../limits.js';
import { sequenceEvent, type HubEvent, type HubEventInput } from '../schemas/events.js';
import type { World } from '../schemas/world.js';
import { checkInvariants, emptyWorld } from '../world.js';
import { SeqGapError, reduce, replay } from './reduce.js';

const A = fakeAgentId(1);
const B = fakeAgentId(2);
const T1 = fakeTurnId(1);
const T2 = fakeTurnId(2);
const M1 = fakeMessageId(1);
const M2 = fakeMessageId(2);
const C1 = fakeToolCallId(A, 1);
const C2 = fakeToolCallId(A, 2);
const P1 = fakePermissionId(1);
const P2 = fakePermissionId(2);

const spawn = (agentId = A): HubEventInput => ({
  type: 'agent.spawned',
  agentId,
  payload: {
    kindId: TEST_KIND.id,
    adapter: 'acp',
    displayName: 'Pingu',
    appearance: { color: 0x336699, seed: 7 },
    cwd: '/work',
    pid: 4242,
  },
});
const ready = (agentId = A): HubEventInput => ({
  type: 'agent.ready',
  agentId,
  payload: {
    sessionId: 'sess-1',
    caps: { prompt: true, cancel: true, setMode: true, loadSession: false, resume: false },
    modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] },
    title: 'Hello',
  },
});
const started = (turnId = T1, agentId = A): HubEventInput => ({
  type: 'turn.started',
  agentId,
  payload: { turnId },
});
const upsert = (
  toolCallId = C1,
  turnId = T1,
  status: 'in_progress' | 'completed' = 'in_progress',
): HubEventInput => ({
  type: 'toolCall.upserted',
  agentId: A,
  payload: {
    toolCallId,
    turnId,
    acpId: 'call_1',
    title: 'Edit a.ts',
    kind: 'edit',
    status,
    locations: [{ path: '/work/a.ts' }],
    content: [],
    rawInput: { path: '/work/a.ts' },
    truncated: { rawInput: false, rawOutput: false },
  },
});
const requested = (
  permissionId = P1,
  toolCallId = C1,
  turnId: ReturnType<typeof fakeTurnId> | null = T1,
): HubEventInput => ({
  type: 'permission.requested',
  agentId: A,
  payload: {
    permissionId,
    toolCallId,
    turnId,
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
    ],
  },
});
const resolved = (permissionId = P1): HubEventInput => ({
  type: 'permission.resolved',
  agentId: A,
  payload: { permissionId, decision: { type: 'selected', optionId: 'allow' } },
});
const chunk = (
  text: string,
  messageId = M1,
  role: 'agent' | 'thought' | 'user' = 'agent',
): HubEventInput => ({
  type: 'message.appended',
  agentId: A,
  payload: { messageId, turnId: T1, role, text },
});

const ended = (
  turnId = T1,
  stopReason: 'end_turn' | 'cancelled' | 'error' = 'end_turn',
): HubEventInput => ({
  type: 'turn.ended',
  agentId: A,
  payload: { turnId, stopReason },
});
const queued = (turnId = T1): HubEventInput => ({
  type: 'turn.queued',
  agentId: A,
  payload: { turnId, blocks: [{ type: 'text', text: 'go' }] },
});

const run = (...inputs: HubEventInput[]): World => {
  const { worlds } = stamp(emptyWorld(), inputs);
  const world = worlds.at(-1) ?? emptyWorld();
  expect(checkInvariants(world)).toEqual([]);
  return world;
};

/** Apply one more input to `world`, asserting the invariants still hold. */
const step = (world: World, input: HubEventInput): World => {
  const next = reduce(world, sequenceEvent(input, world.seq + 1, T0 + world.seq * 7));
  expect(checkInvariants(next)).toEqual([]);
  return next;
};

describe('reduce: sequencing', () => {
  it('throws SeqGapError iff seq is not world.seq + 1', () => {
    const world = emptyWorld();
    const event = sequenceEvent(
      { type: 'hub.started', payload: { hubId: 'h', protocolVersion: 1 } },
      2,
      1,
    );
    expect(() => reduce(world, event)).toThrow(SeqGapError);
    try {
      reduce(world, event);
    } catch (error) {
      expect(error).toBeInstanceOf(SeqGapError);
      const gap = error as SeqGapError;
      expect(gap.expected).toBe(1);
      expect(gap.actual).toBe(2);
      expect(gap.name).toBe('SeqGapError');
    }
    expect(reduce(world, { ...event, seq: 1 }).seq).toBe(1);
  });

  it('advances seq even for no-op events and returns a new world object', () => {
    const world = emptyWorld();
    const next = reduce(world, sequenceEvent({ type: 'hub.stopping', payload: {} }, 1, 5));
    expect(next).not.toBe(world);
    expect(next.seq).toBe(1);
    expect(next.agents).toBe(world.agents);
    expect(world.seq).toBe(0);
  });

  it('ignores an event type it does not know at runtime', () => {
    const unknown = { seq: 1, ts: 1, type: 'future.thing', payload: {} } as unknown as HubEvent;
    expect(reduce(emptyWorld(), unknown).seq).toBe(1);
  });
});

describe('reduce: agent lifecycle', () => {
  it('spawned → starting with empty history, ready → idle with session data', () => {
    const w1 = run(spawn());
    const a1 = w1.agents[A]!;
    expect(a1.status).toBe('starting');
    expect(a1.pid).toBe(4242);
    expect(a1.caps.prompt).toBe(false);
    expect(a1.restartCount).toBe(0);
    const w2 = run(spawn(), ready());
    const a2 = w2.agents[A]!;
    expect(a2.status).toBe('idle');
    expect(a2.sessionId).toBe('sess-1');
    expect(a2.caps.setMode).toBe(true);
    expect(a2.modes?.currentModeId).toBe('ask');
    expect(a2.title).toBe('Hello');
    expect(a2.statusSince).toBe(T0 + 7);
  });

  it('ignores spawned for a live agent and ready for a busy one', () => {
    const w = run(spawn(), ready(), started(), spawn(), ready());
    const a = w.agents[A]!;
    expect(a.status).toBe('busy');
    expect(a.restartCount).toBe(0);
  });

  it('kinds.replaced indexes kinds by id', () => {
    const w = run({ type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } });
    expect(w.kinds[TEST_KIND.id]).toEqual(TEST_KIND);
  });

  it('error mid-turn ends the turn, cancels pending permissions and records lastError', () => {
    const w = run(spawn(), ready(), started(), upsert(), requested(), {
      type: 'agent.error',
      agentId: A,
      payload: { code: 'auth_required', message: 'run claude login' },
    });
    const a = w.agents[A]!;
    expect(a.status).toBe('error');
    expect(a.lastError).toEqual({ code: 'auth_required', message: 'run claude login' });
    expect(a.currentTurnId).toBeNull();
    expect(w.turns[T1]!.endedAt).not.toBeNull();
    expect(w.turns[T1]).toMatchObject({ stopReason: 'error', error: 'auth_required' });
    expect(w.permissions[P1]).toMatchObject({
      state: 'resolved',
      decision: { type: 'cancelled', reason: 'agent_exited' },
    });
  });

  it('exited: intended → stopped, unintended → crashed; pid dropped; queued turns cancelled', () => {
    const base = [
      spawn(),
      ready(),
      started(),
      { type: 'turn.queued', agentId: A, payload: { turnId: T2, blocks: [] } } as HubEventInput,
    ];
    const stopped = run(
      ...base,
      { type: 'agent.stopRequested', agentId: A, payload: {} },
      {
        type: 'agent.exited',
        agentId: A,
        payload: { exitCode: 0, signal: null, intended: true },
      },
    );
    expect(stopped.agents[A]!.status).toBe('stopped');
    expect(stopped.agents[A]!.pid).toBeUndefined();
    expect(stopped.agents[A]!.queuedPrompts).toEqual([]);
    expect(stopped.turns[T1]).toMatchObject({ stopReason: 'cancelled', error: 'stop_requested' });
    expect(stopped.turns[T2]).toMatchObject({ startedAt: null, stopReason: 'cancelled' });

    const crashed = run(...base, {
      type: 'agent.exited',
      agentId: A,
      payload: { exitCode: 137, signal: 'SIGKILL', intended: false },
    });
    expect(crashed.agents[A]!.status).toBe('crashed');
    expect(crashed.turns[T1]).toMatchObject({ stopReason: 'error', error: 'agent_exited' });
  });

  it('revive: spawned after crash → starting, restartCount+1, history kept, session reset', () => {
    const w = run(
      spawn(),
      ready(),
      started(),
      chunk('hi'),
      { type: 'agent.usageUpdated', agentId: A, payload: { used: 10, size: 100 } },
      { type: 'agent.exited', agentId: A, payload: { exitCode: 1, signal: null, intended: false } },
      spawn(),
    );
    const a = w.agents[A]!;
    expect(a.status).toBe('starting');
    expect(a.restartCount).toBe(1);
    expect(a.turnIds).toEqual([T1]);
    expect(a.messageIds).toEqual([M1]);
    expect(a.sessionId).toBeNull();
    expect(a.usage).toBeUndefined();
    expect(a.modes).toBeUndefined();
    expect(a.lastError).toBeUndefined();
  });

  it('detached: closes the turn, ready from detached → idle (auto-resume)', () => {
    const w = run(spawn(), ready(), started(), { type: 'agent.detached', agentId: A, payload: {} });
    expect(w.agents[A]!.status).toBe('detached');
    expect(w.agents[A]!.pid).toBeUndefined();
    expect(w.turns[T1]).toMatchObject({ stopReason: 'error', error: 'hub_restart' });
    const resumed = run(
      spawn(),
      ready(),
      started(),
      { type: 'agent.detached', agentId: A, payload: {} },
      ready(),
    );
    expect(resumed.agents[A]!.status).toBe('idle');
  });

  it('removed: deletes the agent and everything it owns, later events are ignored', () => {
    const w = run(
      spawn(),
      spawn(B),
      ready(),
      started(),
      chunk('x'),
      upsert(),
      requested(),
      { type: 'agent.exited', agentId: A, payload: { exitCode: 1, signal: null, intended: false } },
      { type: 'agent.removed', agentId: A, payload: {} },
      chunk('ghost'),
    );
    expect(w.agents[A]).toBeUndefined();
    expect(w.agents[B]).toBeDefined();
    expect(Object.keys(w.turns)).toEqual([]);
    expect(Object.keys(w.messages)).toEqual([]);
    expect(Object.keys(w.toolCalls)).toEqual([]);
    expect(Object.keys(w.permissions)).toEqual([]);
  });

  it('metadata events apply in any status', () => {
    const w = run(
      spawn(),
      { type: 'agent.renamed', agentId: A, payload: { displayName: 'Robo' } },
      {
        type: 'agent.modeChanged',
        agentId: A,
        payload: { currentModeId: 'code', availableModes: [{ id: 'code', name: 'Code' }] },
      },
      { type: 'agent.modeChanged', agentId: A, payload: { currentModeId: 'ask' } },
      {
        type: 'agent.commandsReplaced',
        agentId: A,
        payload: { commands: [{ name: 'help', description: 'h' }] },
      },
      {
        type: 'agent.configOptionsReplaced',
        agentId: A,
        payload: { configOptions: [{ id: 'm', name: 'Model', currentValue: 'a', options: [] }] },
      },
      { type: 'agent.infoUpdated', agentId: A, payload: { title: 'T' } },
      {
        type: 'agent.planReplaced',
        agentId: A,
        payload: { entries: [{ content: 'x', priority: 'high', status: 'completed' }] },
      },
      { type: 'agent.usageUpdated', agentId: A, payload: { used: 5, size: 10 } },
      { type: 'agent.compaction', agentId: A, payload: { phase: 'started' } },
      { type: 'agent.notice', agentId: A, payload: { level: 'warning', message: 'hmm' } },
    );
    const a = w.agents[A]!;
    expect(a.displayName).toBe('Robo');
    expect(a.modes).toEqual({
      currentModeId: 'ask',
      availableModes: [{ id: 'code', name: 'Code' }],
    });
    expect(a.commands).toHaveLength(1);
    expect(a.configOptions).toHaveLength(1);
    expect(a.title).toBe('T');
    expect(a.plan).toHaveLength(1);
    expect(a.usage).toEqual({ used: 5, size: 10 });
    expect(a.compacting).toBe(true);
    const cleared = run(
      spawn(),
      { type: 'agent.infoUpdated', agentId: A, payload: { title: 'T' } },
      { type: 'agent.infoUpdated', agentId: A, payload: { title: null } },
    );
    expect(cleared.agents[A]!.title).toBeUndefined();
  });

  it('ignores agent-scoped events for unknown agents', () => {
    const w = run(ready(), started(), chunk('x'), upsert(), requested());
    expect(Object.keys(w.agents)).toEqual([]);
    expect(Object.keys(w.toolCalls)).toEqual([]);
  });
});

describe('reduce: turns', () => {
  it('queued → started → ended keeps queue and current turn consistent', () => {
    const w1 = run(spawn(), ready(), {
      type: 'turn.queued',
      agentId: A,
      payload: { turnId: T1, blocks: [{ type: 'text', text: 'go' }] },
    });
    expect(w1.agents[A]!.queuedPrompts).toEqual([T1]);
    expect(w1.agents[A]!.status).toBe('idle');
    expect(w1.turns[T1]).toMatchObject({ startedAt: null, endedAt: null });
    const w2 = run(
      spawn(),
      ready(),
      { type: 'turn.queued', agentId: A, payload: { turnId: T1, blocks: [] } },
      started(),
    );
    expect(w2.agents[A]!).toMatchObject({
      status: 'busy',
      currentTurnId: T1,
      queuedPrompts: [],
      turnIds: [T1],
    });
    expect(w2.turns[T1]!.startedAt).not.toBeNull();
    const w3 = run(spawn(), ready(), started(), {
      type: 'turn.ended',
      agentId: A,
      payload: { turnId: T1, stopReason: 'end_turn' },
    });
    expect(w3.agents[A]!).toMatchObject({ status: 'idle', currentTurnId: null });
    expect(w3.turns[T1]).toMatchObject({ stopReason: 'end_turn' });
  });

  it('turn.started while busy is ignored; turn.ended twice is idempotent; ending a queued turn dequeues it', () => {
    const w = run(spawn(), ready(), started(), started(T2));
    expect(w.agents[A]!.currentTurnId).toBe(T1);
    expect(w.turns[T2]).toBeUndefined();
    const ended = run(spawn(), ready(), started(), {
      type: 'turn.ended',
      agentId: A,
      payload: { turnId: T1, stopReason: 'end_turn' },
    });
    const again = reduce(
      ended,
      sequenceEvent(
        { type: 'turn.ended', agentId: A, payload: { turnId: T1, stopReason: 'cancelled' } },
        ended.seq + 1,
        9,
      ),
    );
    expect(again.turns[T1]).toBe(ended.turns[T1]);
    const dequeued = run(
      spawn(),
      ready(),
      { type: 'turn.queued', agentId: A, payload: { turnId: T2, blocks: [] } },
      { type: 'turn.ended', agentId: A, payload: { turnId: T2, stopReason: 'cancelled' } },
    );
    expect(dequeued.agents[A]!.queuedPrompts).toEqual([]);
    expect(dequeued.turns[T2]).toMatchObject({ stopReason: 'cancelled' });
  });

  it('cancelRequested → cancelling, cancels pending permissions; turn.ended → idle', () => {
    const w = run(spawn(), ready(), started(), upsert(), requested(), {
      type: 'turn.cancelRequested',
      agentId: A,
      payload: { turnId: T1 },
    });
    expect(w.agents[A]!.status).toBe('cancelling');
    expect(w.permissions[P1]).toMatchObject({
      decision: { type: 'cancelled', reason: 'turn_cancelled' },
    });
    const done = run(
      spawn(),
      ready(),
      started(),
      { type: 'turn.cancelRequested', agentId: A, payload: { turnId: T1 } },
      {
        type: 'turn.ended',
        agentId: A,
        payload: { turnId: T1, stopReason: 'cancelled' },
      },
    );
    expect(done.agents[A]!.status).toBe('idle');
    const other = run(spawn(), ready(), started(), {
      type: 'turn.cancelRequested',
      agentId: A,
      payload: { turnId: T2 },
    });
    expect(other.agents[A]!.status).toBe('busy');
  });

  it('turn.started for an already-ended turn is ignored (ended turns are final)', () => {
    // Short log: the queued turn is ended, then a stale start arrives.
    const short = run(spawn(), ready(), queued(T1), ended(T1, 'cancelled'), started(T1));
    expect(short.agents[A]!).toMatchObject({ status: 'idle', currentTurnId: null });
    expect(short.turns[T1]).toMatchObject({ startedAt: null, stopReason: 'cancelled' });

    // Long log: error closes the queued turn, the agent is revived, then the
    // hub starts the stale turn; the later turn.ended must not be swallowed.
    const revived = run(
      spawn(),
      ready(),
      queued(T1),
      { type: 'agent.error', agentId: A, payload: { code: 'boom', message: 'x' } },
      spawn(),
      ready(),
      started(T1),
    );
    expect(revived.agents[A]!).toMatchObject({ status: 'idle', currentTurnId: null });
    expect(revived.turns[T1]!.endedAt).not.toBeNull();
    // A fresh turn still works afterwards.
    const fresh = step(revived, started(T2));
    expect(fresh.agents[A]!).toMatchObject({ status: 'busy', currentTurnId: T2 });
    expect(step(fresh, ended(T2)).agents[A]!.status).toBe('idle');
  });

  it('ending a never-started turn stores cancelled (or error), never a model stop reason', () => {
    const w = run(spawn(), ready(), queued(T1), ended(T1, 'end_turn'));
    expect(w.turns[T1]).toMatchObject({ startedAt: null, stopReason: 'cancelled' });
    expect(w.agents[A]!.queuedPrompts).toEqual([]);
    const errored = run(spawn(), ready(), queued(T1), {
      type: 'turn.ended',
      agentId: A,
      payload: { turnId: T1, stopReason: 'error', error: 'agent_exited' },
    });
    expect(errored.turns[T1]).toMatchObject({ stopReason: 'error', error: 'agent_exited' });
    // A started turn keeps the reason the hub reported.
    expect(run(spawn(), ready(), started(), ended(T1, 'end_turn')).turns[T1]!.stopReason).toBe(
      'end_turn',
    );
  });

  it('turn.ended completes open messages of that turn', () => {
    const w = run(spawn(), ready(), started(), chunk('a'), chunk('b', M2, 'thought'), {
      type: 'turn.ended',
      agentId: A,
      payload: { turnId: T1, stopReason: 'end_turn' },
    });
    expect(w.messages[M1]!.complete).toBe(true);
    expect(w.messages[M2]!.completedAt).not.toBeNull();
  });
});

describe('reduce: messages', () => {
  it('coalesces chunks into one message, keeps order on the agent, completes once', () => {
    const w = run(
      spawn(),
      ready(),
      started(),
      chunk('Hel'),
      chunk('lo'),
      chunk('…', M2, 'thought'),
      {
        type: 'message.completed',
        agentId: A,
        payload: { messageId: M1 },
      },
    );
    expect(w.messages[M1]).toMatchObject({
      text: 'Hello',
      role: 'agent',
      complete: true,
      turnId: T1,
      truncated: false,
    });
    expect(w.messages[M2]).toMatchObject({ text: '…', role: 'thought', complete: false });
    expect(w.agents[A]!.messageIds).toEqual([M1, M2]);
    const again = reduce(
      w,
      sequenceEvent(
        { type: 'message.completed', agentId: A, payload: { messageId: M1 } },
        w.seq + 1,
        1,
      ),
    );
    expect(again.messages[M1]).toBe(w.messages[M1]);
  });

  it('a completed message is final: later chunks and blocks are ignored', () => {
    const done = run(spawn(), ready(), started(), chunk('hello'), {
      type: 'message.completed',
      agentId: A,
      payload: { messageId: M1 },
    });
    const completedAt = done.messages[M1]!.completedAt;
    const late = step(done, chunk(' world'));
    expect(late.messages[M1]).toBe(done.messages[M1]);
    expect(late.messages[M1]).toMatchObject({ text: 'hello', complete: true, completedAt });
    const block = step(late, {
      type: 'message.blockAdded',
      agentId: A,
      payload: {
        messageId: M1,
        turnId: T1,
        role: 'agent',
        block: { type: 'image', mimeType: 'image/png', data: 'AA==' },
      },
    });
    expect(block.messages[M1]!.blocks).toEqual([]);
    // Chunks for a new message id still land.
    expect(step(block, chunk('next', M2)).messages[M2]!.text).toBe('next');
  });

  it('caps accumulated text at MESSAGE_TEXT_MAX_CHARS and flags truncation', () => {
    const big = 'x'.repeat(MESSAGE_TEXT_MAX_CHARS - 2);
    const w = run(spawn(), ready(), started(), chunk(big), chunk('abcdef'), chunk('more'));
    const message = w.messages[M1]!;
    expect(message.text).toHaveLength(MESSAGE_TEXT_MAX_CHARS);
    expect(message.text.endsWith('xab')).toBe(true);
    expect(message.truncated).toBe(true);
    const single = run(spawn(), ready(), started(), chunk('y'.repeat(MESSAGE_TEXT_MAX_CHARS + 5)));
    expect(single.messages[M1]!.text).toHaveLength(MESSAGE_TEXT_MAX_CHARS);
    expect(single.messages[M1]!.truncated).toBe(true);
  });

  it('blockAdded creates the message if needed and caps the block count', () => {
    const block = { type: 'image', mimeType: 'image/png', data: 'AA==' } as const;
    const inputs: HubEventInput[] = [spawn(), ready(), started()];
    for (let i = 0; i < MAX_MESSAGE_BLOCKS + 3; i += 1) {
      inputs.push({
        type: 'message.blockAdded',
        agentId: A,
        payload: { messageId: M1, turnId: T1, role: 'agent', block },
      });
    }
    const w = run(...inputs);
    expect(w.messages[M1]!.blocks).toHaveLength(MAX_MESSAGE_BLOCKS);
    expect(w.messages[M1]!.text).toBe('');
  });
});

describe('reduce: tool calls', () => {
  it('upserts, patches, stubs unknown ids and marks client cancellation', () => {
    const w = run(spawn(), ready(), started(), upsert(), {
      type: 'toolCall.updated',
      agentId: A,
      payload: {
        toolCallId: C1,
        patch: {
          status: 'completed',
          content: [{ type: 'diff', path: '/work/a.ts', oldText: 'a', newText: 'b' }],
          rawOutput: 'ok',
          truncated: { rawOutput: true },
        },
      },
    });
    const call = w.toolCalls[C1]!;
    expect(call).toMatchObject({
      status: 'completed',
      kind: 'edit',
      rawOutput: 'ok',
      truncated: { rawInput: false, rawOutput: true },
    });
    expect(call.content).toHaveLength(1);
    expect(call.rawInput).toEqual({ path: '/work/a.ts' });
    expect(w.agents[A]!.toolCallIds).toEqual([C1]);

    const stubbed = run(spawn(), ready(), started(), {
      type: 'toolCall.updated',
      agentId: A,
      payload: { toolCallId: C2, patch: { status: 'in_progress' } },
    });
    expect(stubbed.toolCalls[C2]).toMatchObject({
      title: 'Unknown tool call',
      kind: 'other',
      status: 'in_progress',
      turnId: T1,
      acpId: 'call_2',
    });

    const cancelled = run(spawn(), ready(), started(), upsert(), {
      type: 'toolCall.cancelledByClient',
      agentId: A,
      payload: { toolCallId: C1 },
    });
    expect(cancelled.toolCalls[C1]!.status).toBe('cancelled');
    const completedStays = reduce(
      w,
      sequenceEvent(
        { type: 'toolCall.cancelledByClient', agentId: A, payload: { toolCallId: C1 } },
        w.seq + 1,
        1,
      ),
    );
    expect(completedStays.toolCalls[C1]!.status).toBe('completed');
  });

  it('ignores updates and upserts whose toolCallId embeds a different agent', () => {
    const foreign = fakeToolCallId(B, 9);
    const base = run(spawn(), ready(), started());
    const updated = step(base, {
      type: 'toolCall.updated',
      agentId: A,
      payload: { toolCallId: foreign, patch: { status: 'completed' } },
    });
    expect(updated.toolCalls).toBe(base.toolCalls);
    expect(updated.agents[A]).toBe(base.agents[A]);
    const upserted = step(base, {
      type: 'toolCall.upserted',
      agentId: A,
      payload: {
        toolCallId: foreign,
        turnId: T1,
        acpId: 'call_9',
        title: 'x',
        kind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        truncated: { rawInput: false, rawOutput: false },
      },
    });
    expect(upserted.toolCalls).toBe(base.toolCalls);
    // Even when agent B exists, A cannot create or patch B's call.
    const both = run(spawn(), spawn(B), ready(), ready(B), started(), started(T2, B));
    const cross = step(both, {
      type: 'toolCall.updated',
      agentId: A,
      payload: { toolCallId: foreign, patch: { status: 'completed' } },
    });
    expect(cross.toolCalls).toBe(both.toolCalls);
  });

  it('re-upsert keeps permissionId and createdAt', () => {
    const w = run(spawn(), ready(), started(), upsert(), requested(), upsert());
    expect(w.toolCalls[C1]!.permissionId).toBe(P1);
    expect(w.toolCalls[C1]!.createdAt).toBeLessThan(w.toolCalls[C1]!.updatedAt);
  });
});

describe('reduce: permissions', () => {
  it('requested → awaiting_permission; resolved (none pending) → busy', () => {
    const w = run(spawn(), ready(), started(), upsert(), requested());
    expect(w.agents[A]!.status).toBe('awaiting_permission');
    expect(w.permissions[P1]).toMatchObject({ state: 'pending', decision: null, toolCallId: C1 });
    expect(w.toolCalls[C1]!.permissionId).toBe(P1);
    const done = run(spawn(), ready(), started(), upsert(), requested(), resolved());
    expect(done.agents[A]!.status).toBe('busy');
    expect(done.permissions[P1]).toMatchObject({
      state: 'resolved',
      decision: { type: 'selected', optionId: 'allow' },
    });
  });

  it('stays awaiting until every pending permission is resolved', () => {
    const w = run(
      spawn(),
      ready(),
      started(),
      upsert(),
      upsert(C2),
      requested(),
      requested(P2, C2),
      resolved(),
    );
    expect(w.agents[A]!.status).toBe('awaiting_permission');
    const w2 = reduce(w, sequenceEvent(resolved(P2), w.seq + 1, 1));
    expect(w2.agents[A]!.status).toBe('busy');
  });

  it('requested for an unknown tool call stubs it; requested while idle is stored cancelled', () => {
    const w = run(spawn(), ready(), started(), requested());
    expect(w.toolCalls[C1]).toMatchObject({ title: 'Unknown tool call', permissionId: P1 });
    const idle = run(spawn(), ready(), requested());
    expect(idle.agents[A]!.status).toBe('idle');
    expect(idle.permissions[P1]).toMatchObject({
      state: 'resolved',
      decision: { type: 'cancelled', reason: 'turn_cancelled' },
    });
  });

  it('resolving twice or resolving an unknown id is a no-op; a newer request takes over the call link but the older one is kept', () => {
    const w = run(spawn(), ready(), started(), upsert(), requested(), resolved());
    const again = reduce(
      w,
      sequenceEvent(
        {
          type: 'permission.resolved',
          agentId: A,
          payload: { permissionId: P1, decision: { type: 'cancelled', reason: 'user' } },
        },
        w.seq + 1,
        1,
      ),
    );
    expect(again.permissions[P1]).toBe(w.permissions[P1]);
    const replaced = run(
      spawn(),
      ready(),
      started(),
      upsert(),
      requested(),
      resolved(),
      requested(P2),
    );
    expect(replaced.permissions[P1]).toMatchObject({ state: 'resolved', toolCallId: C1 });
    expect(replaced.permissions[P2]).toMatchObject({ state: 'pending', toolCallId: C1 });
    expect(replaced.toolCalls[C1]!.permissionId).toBe(P2);
  });

  it('a second request on a call with a pending one keeps both pending until each is answered', () => {
    // The hub still awaits an answer to P1, so the world must neither drop nor
    // auto-resolve it; the UI answers both.
    const both = run(spawn(), ready(), started(), upsert(), requested(P1), requested(P2));
    expect(both.permissions[P1]).toMatchObject({ state: 'pending', toolCallId: C1 });
    expect(both.permissions[P2]).toMatchObject({ state: 'pending', toolCallId: C1 });
    expect(both.toolCalls[C1]!.permissionId).toBe(P2);
    expect(both.agents[A]!.status).toBe('awaiting_permission');
    const one = step(both, resolved(P2));
    expect(one.agents[A]!.status).toBe('awaiting_permission');
    const done = step(one, resolved(P1));
    expect(done.agents[A]!.status).toBe('busy');
    expect(done.permissions[P1]).toMatchObject({
      decision: { type: 'selected', optionId: 'allow' },
    });
  });

  it('a pending request belongs to the current turn whatever turnId its payload carried', () => {
    const w = run(spawn(), ready(), started(T2), upsert(C1, T1), requested(P1, C1, T1));
    expect(w.permissions[P1]!.turnId).toBe(T2);
    const nullTurn = run(spawn(), ready(), started(T2), upsert(C1, T1), requested(P1, C1, null));
    expect(nullTurn.permissions[P1]!.turnId).toBe(T2);
    // While not admissible (stored cancelled) the payload's turnId is kept as history.
    const idle = run(spawn(), ready(), upsert(C1, T1), requested(P1, C1, T1));
    expect(idle.permissions[P1]).toMatchObject({ state: 'resolved', turnId: T1 });
  });

  it('turn.ended and turn.cancelRequested settle every pending request of the agent, not just those tagged with the turn', () => {
    const stale = run(spawn(), ready(), started(T2), upsert(C1, T1), requested(P1, C1, T1));
    expect(stale.agents[A]!.status).toBe('awaiting_permission');
    const endedWorld = step(stale, ended(T2));
    expect(endedWorld.agents[A]!).toMatchObject({ status: 'idle', currentTurnId: null });
    expect(endedWorld.permissions[P1]).toMatchObject({
      state: 'resolved',
      decision: { type: 'cancelled', reason: 'turn_cancelled' },
    });
    // The next turn is not stuck behind a ghost request.
    const next = step(step(step(endedWorld, started(fakeTurnId(3))), upsert(C2, fakeTurnId(3))), {
      ...requested(P2, C2, fakeTurnId(3)),
    });
    expect(next.agents[A]!.status).toBe('awaiting_permission');
    expect(step(next, resolved(P2)).agents[A]!.status).toBe('busy');

    const cancelled = step(stale, {
      type: 'turn.cancelRequested',
      agentId: A,
      payload: { turnId: T2 },
    });
    expect(cancelled.agents[A]!.status).toBe('cancelling');
    expect(cancelled.permissions[P1]!.state).toBe('resolved');
  });

  it('ignores a request whose toolCallId embeds another agent', () => {
    const foreign = fakeToolCallId(B, 1);
    const w = run(spawn(), ready(), started(), {
      ...requested(P1, foreign),
    });
    expect(w.permissions[P1]).toBeUndefined();
    expect(w.toolCalls[foreign]).toBeUndefined();
    expect(w.agents[A]!.status).toBe('busy');
  });
});

describe('reduce: structural sharing', () => {
  it('leaves untouched agents and collections identical', () => {
    const base = run(spawn(), spawn(B), ready(), ready(B));
    const next = reduce(base, sequenceEvent(chunk('hello'), base.seq + 1, 1));
    // message.appended while idle still records the message (data event).
    expect(next.agents[B]).toBe(base.agents[B]);
    expect(next.agents[A]).not.toBe(base.agents[A]);
    expect(next.turns).toBe(base.turns);
    expect(next.toolCalls).toBe(base.toolCalls);
    expect(next.permissions).toBe(base.permissions);
    expect(next.kinds).toBe(base.kinds);
    const renamed = reduce(
      next,
      sequenceEvent(
        { type: 'agent.renamed', agentId: B, payload: { displayName: 'Z' } },
        next.seq + 1,
        1,
      ),
    );
    expect(renamed.agents[A]).toBe(next.agents[A]);
    expect(renamed.messages).toBe(next.messages);
  });
});

describe('reduce: pruning', () => {
  const bounds = { maxMessagesPerAgent: 3, maxToolCallsPerAgent: 2, maxTurnsPerAgent: 2 };
  const fold = (inputs: HubEventInput[]): World => {
    let world = emptyWorld();
    inputs.forEach((input, i) => {
      world = reduce(world, sequenceEvent(input, world.seq + 1, 1000 + i), { bounds });
    });
    expect(checkInvariants(world, bounds)).toEqual([]);
    return world;
  };

  it('drops the oldest messages first', () => {
    const w = fold([
      spawn(),
      ready(),
      started(),
      chunk('1', fakeMessageId(1)),
      chunk('2', fakeMessageId(2)),
      chunk('3', fakeMessageId(3)),
      chunk('4', fakeMessageId(4)),
    ]);
    expect(w.agents[A]!.messageIds).toEqual([fakeMessageId(2), fakeMessageId(3), fakeMessageId(4)]);
    expect(w.messages[fakeMessageId(1)]).toBeUndefined();
  });

  it('protects tool calls with a pending permission and removes resolved permissions with their call', () => {
    const w = fold([
      spawn(),
      ready(),
      started(),
      upsert(C1),
      requested(P1, C1),
      upsert(C2, T1, 'completed'),
      upsert(fakeToolCallId(A, 3), T1, 'completed'),
      upsert(fakeToolCallId(A, 4), T1, 'completed'),
    ]);
    expect(w.agents[A]!.toolCallIds).toEqual([C1, fakeToolCallId(A, 4)]);
    expect(w.permissions[P1]!.state).toBe('pending');
    const w2 = fold([
      spawn(),
      ready(),
      started(),
      upsert(C1, T1, 'completed'),
      requested(P1, C1),
      resolved(P1),
      requested(P2, C1),
      resolved(P2),
      upsert(C2, T1, 'completed'),
      upsert(fakeToolCallId(A, 3), T1, 'completed'),
    ]);
    expect(w2.agents[A]!.toolCallIds).toEqual([C2, fakeToolCallId(A, 3)]);
    // Every (resolved) request of the pruned call goes with it, not just the linked one.
    expect(w2.permissions[P1]).toBeUndefined();
    expect(w2.permissions[P2]).toBeUndefined();
  });

  it('protects running tool calls of the current turn so a later update cannot resurrect a stub', () => {
    const C3 = fakeToolCallId(A, 3);
    const w = fold([spawn(), ready(), started(), upsert(C1), upsert(C2), upsert(C3)]);
    // All three are running in the current turn: none may be pruned yet.
    expect(w.agents[A]!.toolCallIds).toEqual([C1, C2, C3]);
    expect(w.toolCalls[C1]).toMatchObject({ title: 'Edit a.ts', status: 'in_progress' });
    const updated = reduce(
      w,
      sequenceEvent(
        {
          type: 'toolCall.updated',
          agentId: A,
          payload: { toolCallId: C1, patch: { status: 'completed' } },
        },
        w.seq + 1,
        2000,
      ),
      { bounds },
    );
    expect(checkInvariants(updated, bounds)).toEqual([]);
    // The patch landed on the real record; now finished, C1 is the oldest
    // unprotected call and is pruned — it is never re-created as a stub.
    expect(updated.agents[A]!.toolCallIds).toEqual([C2, C3]);
    expect(Object.values(updated.toolCalls).map((c) => c.title)).not.toContain('Unknown tool call');
    // Once the turn ends, its leftover running calls are no longer protected.
    const idle = reduce(w, sequenceEvent(ended(T1), w.seq + 1, 2000), { bounds });
    expect(checkInvariants(idle, bounds)).toEqual([]);
    expect(idle.agents[A]!.toolCallIds).toEqual([C2, C3]);
    // Running calls of an earlier turn are not protected either.
    const stale = fold([
      spawn(),
      ready(),
      started(),
      upsert(C1),
      ended(T1),
      started(T2),
      upsert(C2, T2),
      upsert(C3, T2),
    ]);
    expect(stale.agents[A]!.toolCallIds).toEqual([C2, C3]);
  });

  it('protects the current and queued turns, pruning the oldest ended ones', () => {
    const end = (turnId: ReturnType<typeof fakeTurnId>): HubEventInput => ({
      type: 'turn.ended',
      agentId: A,
      payload: { turnId, stopReason: 'end_turn' },
    });
    const w = fold([
      spawn(),
      ready(),
      started(fakeTurnId(1)),
      end(fakeTurnId(1)),
      started(fakeTurnId(2)),
      end(fakeTurnId(2)),
      started(fakeTurnId(3)),
      { type: 'turn.queued', agentId: A, payload: { turnId: fakeTurnId(4), blocks: [] } },
      { type: 'turn.queued', agentId: A, payload: { turnId: fakeTurnId(5), blocks: [] } },
    ]);
    expect(w.agents[A]!.turnIds).toEqual([fakeTurnId(3), fakeTurnId(4), fakeTurnId(5)]);
    expect(w.turns[fakeTurnId(1)]).toBeUndefined();
    expect(w.turns[fakeTurnId(2)]).toBeUndefined();
  });

  it('replay helper folds a whole log', () => {
    const { events } = stamp(emptyWorld(), [spawn(), ready(), started()]);
    expect(replay(emptyWorld(), events).agents[A]!.status).toBe('busy');
  });
});
