import {
  COALESCE_FLUSH_CHARS,
  COALESCE_FLUSH_MS,
  toolCallId,
  type AgentId,
  type HubEventInput,
  type MessageId,
} from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Coalescer, mergeToolCallUpdates } from './coalescer.js';

const A = 'ag_00000000000000000000000001' as AgentId;
const B = 'ag_00000000000000000000000002' as AgentId;
const M1 = 'msg_0000000000000000000000001' as MessageId;
const M2 = 'msg_0000000000000000000000002' as MessageId;

const chunk = (agentId: AgentId, messageId: MessageId, text: string): HubEventInput => ({
  type: 'message.appended',
  agentId,
  payload: { messageId, turnId: null, role: 'agent', text },
});

const completed = (agentId: AgentId, messageId: MessageId): HubEventInput => ({
  type: 'message.completed',
  agentId,
  payload: { messageId },
});

const patch = (agentId: AgentId, acpId: string, p: Record<string, unknown>): HubEventInput => ({
  type: 'toolCall.updated',
  agentId,
  payload: { toolCallId: toolCallId(agentId, acpId), patch: p },
});

describe('Coalescer', () => {
  let out: HubEventInput[][];
  let coalescer: Coalescer;

  beforeEach(() => {
    vi.useFakeTimers();
    out = [];
    coalescer = new Coalescer((events) => out.push(events));
  });

  afterEach(() => {
    coalescer.dispose();
    vi.useRealTimers();
  });

  it('buffers text chunks per message and flushes them merged after COALESCE_FLUSH_MS', () => {
    coalescer.push(chunk(A, M1, 'hel'));
    coalescer.push(chunk(A, M1, 'lo'));
    expect(out).toEqual([]);
    vi.advanceTimersByTime(COALESCE_FLUSH_MS - 1);
    expect(out).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual([chunk(A, M1, 'hello')]);
  });

  it('flushes once a buffer reaches COALESCE_FLUSH_CHARS', () => {
    coalescer.push(chunk(A, M1, 'x'.repeat(COALESCE_FLUSH_CHARS - 1)));
    expect(out).toEqual([]);
    coalescer.push(chunk(A, M1, 'y'));
    expect(out).toHaveLength(1);
    expect(out[0]?.[0]?.type).toBe('message.appended');
    expect(
      (out[0]?.[0] as Extract<HubEventInput, { type: 'message.appended' }>).payload.text,
    ).toHaveLength(COALESCE_FLUSH_CHARS);
  });

  it('flushes the agent buffers before a non-chunk event of the same agent (ordering)', () => {
    coalescer.push(chunk(A, M1, 'a'));
    coalescer.push(chunk(A, M2, 'b'));
    coalescer.push(completed(A, M1));
    expect(out.flat().map((e) => e.type)).toEqual([
      'message.appended',
      'message.appended',
      'message.completed',
    ]);
    const first = out.flat()[0] as Extract<HubEventInput, { type: 'message.appended' }>;
    expect(first.payload.messageId).toBe(M1);
  });

  it('keeps other agents buffered when one agent flushes', () => {
    coalescer.push(chunk(A, M1, 'a'));
    coalescer.push(chunk(B, M2, 'b'));
    coalescer.push(completed(A, M1));
    expect(out.flat().every((e) => e.agentId === A)).toBe(true);
    expect(coalescer.pendingAgents).toBe(1);
    vi.advanceTimersByTime(COALESCE_FLUSH_MS);
    expect(out.flat().at(-1)?.agentId).toBe(B);
  });

  it('separates messages by role', () => {
    coalescer.push({
      type: 'message.appended',
      agentId: A,
      payload: { messageId: M1, turnId: null, role: 'agent', text: 'a' },
    });
    coalescer.push({
      type: 'message.appended',
      agentId: A,
      payload: { messageId: M1, turnId: null, role: 'thought', text: 't' },
    });
    vi.runAllTimers();
    expect(out.flat()).toHaveLength(2);
  });

  it('merges toolCall.updated patches per tick (scalars overwrite, truncated merges)', () => {
    coalescer.push(patch(A, 'c1', { status: 'in_progress', truncated: { rawInput: true } }));
    coalescer.push(
      patch(A, 'c1', { status: 'completed', title: 'done', truncated: { rawOutput: true } }),
    );
    coalescer.push(patch(A, 'c2', { status: 'pending' }));
    vi.runAllTimers();
    const flat = out.flat();
    expect(flat).toHaveLength(2);
    const merged = flat[0] as Extract<HubEventInput, { type: 'toolCall.updated' }>;
    expect(merged.payload.patch).toEqual({
      status: 'completed',
      title: 'done',
      truncated: { rawInput: true, rawOutput: true },
    });
  });

  it('usage updates are last-wins per tick', () => {
    coalescer.push({ type: 'agent.usageUpdated', agentId: A, payload: { used: 1, size: 10 } });
    coalescer.push({ type: 'agent.usageUpdated', agentId: A, payload: { used: 5, size: 10 } });
    vi.runAllTimers();
    expect(out.flat()).toEqual([
      { type: 'agent.usageUpdated', agentId: A, payload: { used: 5, size: 10 } },
    ]);
  });

  it('global events flush every buffer first', () => {
    coalescer.push(chunk(A, M1, 'a'));
    coalescer.push(chunk(B, M2, 'b'));
    coalescer.push({ type: 'hub.stopping', payload: {} });
    expect(out.flat().map((e) => e.type)).toEqual([
      'message.appended',
      'message.appended',
      'hub.stopping',
    ]);
    expect(coalescer.pendingAgents).toBe(0);
  });

  it('dispose flushes and then passes through', () => {
    coalescer.push(chunk(A, M1, 'a'));
    coalescer.dispose();
    expect(out.flat()).toHaveLength(1);
    coalescer.push(chunk(A, M1, 'b'));
    expect(out.flat()).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('mergeToolCallUpdates keeps the first turnId and the latest content', () => {
    const t1 = 'tn_0000000000000000000000001' as never;
    const a = patch(A, 'c', { content: [] }) as Extract<
      HubEventInput,
      { type: 'toolCall.updated' }
    >;
    const b = patch(A, 'c', { content: [{ type: 'terminal', terminalId: 'x' }] }) as Extract<
      HubEventInput,
      { type: 'toolCall.updated' }
    >;
    const merged = mergeToolCallUpdates({ ...a, payload: { ...a.payload, turnId: t1 } }, b);
    expect(merged.payload.turnId).toBe(t1);
    expect(merged.payload.patch.content).toEqual([{ type: 'terminal', terminalId: 'x' }]);
  });
});
