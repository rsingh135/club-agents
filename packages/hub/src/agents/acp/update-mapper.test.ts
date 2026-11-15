import {
  DIFF_TEXT_MAX_CHARS,
  HubEventSchema,
  MAX_PLAN_ENTRIES,
  MAX_TOOL_CONTENT_ITEMS,
  MAX_TOOL_LOCATIONS,
  RAW_IO_MAX_CHARS,
  TOOL_TEXT_MAX_CHARS,
  type AgentId,
  type MessageId,
  type TurnId,
} from '@club-agents/protocol';
import { describe, expect, it } from 'vitest';

import type { AgentEventInput } from '../adapter.js';
import {
  capRawIo,
  KNOWN_SESSION_UPDATES,
  toContentBlock,
  toNoticeLevel,
  toPermissionOptions,
  toToolCallPatch,
  toToolKind,
  toToolStatus,
  UpdateMapper,
} from './update-mapper.js';

const AGENT = 'ag_01ARZ3NDEKTSV4RRFFQ69G5FAV' as AgentId;
const TURN = 'tn_01ARZ3NDEKTSV4RRFFQ69G5FAV' as TurnId;

function mapper(): { m: UpdateMapper; logs: string[] } {
  const logs: string[] = [];
  let n = 0;
  const m = new UpdateMapper(AGENT, {
    log: (message) => {
      logs.push(message);
    },
    newMessageId: () => {
      n += 1;
      return `msg_${String(n).padStart(26, '0')}` as MessageId;
    },
  });
  return { m, logs };
}

const M1 = 'msg_00000000000000000000000001';
const M2 = 'msg_00000000000000000000000002';
const M3 = 'msg_00000000000000000000000003';

/** Every mapped event must be a valid `HubEvent` once stamped. */
function valid(events: AgentEventInput[]): AgentEventInput[] {
  for (const ev of events) {
    const stamped = { ...ev, agentId: AGENT, seq: 1, ts: 1 };
    const parsed = HubEventSchema.safeParse(stamped);
    expect(parsed.success, JSON.stringify(parsed.success ? null : parsed.error.issues)).toBe(true);
  }
  return events;
}

const text = (t: string) => ({ type: 'text', text: t });

describe('UpdateMapper: every sessionUpdate variant', () => {
  const table: Array<{ update: Record<string, unknown>; expected: unknown[] }> = [
    {
      update: { sessionUpdate: 'user_message_chunk', content: text('hi') },
      expected: [
        {
          type: 'message.appended',
          payload: { messageId: M1, turnId: null, role: 'user', text: 'hi' },
        },
      ],
    },
    {
      update: { sessionUpdate: 'agent_message_chunk', content: text('hello') },
      expected: [
        {
          type: 'message.appended',
          payload: { messageId: M1, turnId: null, role: 'agent', text: 'hello' },
        },
      ],
    },
    {
      update: { sessionUpdate: 'agent_thought_chunk', content: text('hmm') },
      expected: [
        {
          type: 'message.appended',
          payload: { messageId: M1, turnId: null, role: 'thought', text: 'hmm' },
        },
      ],
    },
    {
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_1',
        title: 'Read file',
        kind: 'read',
        status: 'pending',
        locations: [{ path: '/w/a.ts', line: 3 }],
        content: [{ type: 'content', content: text('out') }],
        rawInput: { path: '/w/a.ts' },
      },
      expected: [
        {
          type: 'toolCall.upserted',
          payload: {
            toolCallId: `${AGENT}:call_1`,
            turnId: null,
            acpId: 'call_1',
            title: 'Read file',
            kind: 'read',
            status: 'pending',
            locations: [{ path: '/w/a.ts', line: 3 }],
            content: [{ type: 'content', content: { type: 'text', text: 'out' } }],
            rawInput: { path: '/w/a.ts' },
            truncated: { rawInput: false, rawOutput: false },
          },
        },
      ],
    },
    {
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_1',
        status: 'completed',
        rawOutput: { ok: true },
      },
      expected: [
        {
          type: 'toolCall.updated',
          payload: {
            toolCallId: `${AGENT}:call_1`,
            turnId: null,
            patch: {
              status: 'completed',
              rawOutput: { ok: true },
              truncated: { rawOutput: false },
            },
          },
        },
      ],
    },
    {
      update: {
        sessionUpdate: 'plan',
        entries: [{ content: 'step', priority: 'high', status: 'in_progress' }],
      },
      expected: [
        {
          type: 'agent.planReplaced',
          payload: { entries: [{ content: 'step', priority: 'high', status: 'in_progress' }] },
        },
      ],
    },
    {
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'help', description: 'Help', input: { hint: 'topic' } },
          { name: 'clear', description: 'Clear' },
        ],
      },
      expected: [
        {
          type: 'agent.commandsReplaced',
          payload: {
            commands: [
              { name: 'help', description: 'Help', input: { hint: 'topic' } },
              { name: 'clear', description: 'Clear' },
            ],
          },
        },
      ],
    },
    {
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
      expected: [{ type: 'agent.modeChanged', payload: { currentModeId: 'plan' } }],
    },
    {
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [
          {
            type: 'select',
            id: 'model',
            name: 'Model',
            category: 'model',
            currentValue: 'opus',
            options: [
              { group: 'anthropic', name: 'Anthropic', options: [{ value: 'opus', name: 'Opus' }] },
              { value: 'other', name: 'Other', description: 'd' },
            ],
          },
          { type: 'boolean', id: 'fast', name: 'Fast mode', currentValue: true },
        ],
      },
      expected: [
        {
          type: 'agent.configOptionsReplaced',
          payload: {
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                currentValue: 'opus',
                options: [
                  { value: 'opus', name: 'Opus' },
                  { value: 'other', name: 'Other', description: 'd' },
                ],
              },
              {
                id: 'fast',
                name: 'Fast mode',
                currentValue: 'true',
                options: [
                  { value: 'true', name: 'On' },
                  { value: 'false', name: 'Off' },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      update: { sessionUpdate: 'session_info_update', title: 'Fix the tests' },
      expected: [{ type: 'agent.infoUpdated', payload: { title: 'Fix the tests' } }],
    },
    {
      update: { sessionUpdate: 'session_info_update', title: null },
      expected: [{ type: 'agent.infoUpdated', payload: { title: null } }],
    },
    {
      update: {
        sessionUpdate: 'usage_update',
        used: 10,
        size: 100,
        cost: { amount: 0.5, currency: 'USD' },
      },
      expected: [
        {
          type: 'agent.usageUpdated',
          payload: { used: 10, size: 100, cost: { amount: 0.5, currency: 'USD' } },
        },
      ],
    },
    {
      update: { sessionUpdate: 'notice', severity: 'warning', title: 'Slow', description: 'd' },
      expected: [
        {
          type: 'agent.notice',
          payload: { level: 'warning', message: 'Slow', data: { description: 'd' } },
        },
      ],
    },
    {
      update: { sessionUpdate: 'notice', severity: 'weird', title: 'Hm' },
      expected: [{ type: 'agent.notice', payload: { level: 'info', message: 'Hm' } }],
    },
    {
      update: { sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' },
      expected: [{ type: 'agent.compaction', payload: { phase: 'started' } }],
    },
    {
      update: { sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'completed' },
      expected: [{ type: 'agent.compaction', payload: { phase: 'completed' } }],
    },
    {
      update: { sessionUpdate: 'compaction_summary_chunk', compactionId: 'c1', content: text('s') },
      expected: [
        {
          type: 'message.appended',
          payload: { messageId: M1, turnId: null, role: 'compaction_summary', text: 's' },
        },
      ],
    },
  ];

  it.each(table)('$update.sessionUpdate → $expected.0.type', ({ update, expected }) => {
    const { m } = mapper();
    expect(valid(m.map(update))).toEqual(expected);
  });

  it('the table covers every known variant', () => {
    const covered = new Set(table.map((row) => row.update['sessionUpdate']));
    for (const kind of KNOWN_SESSION_UPDATES) expect(covered.has(kind)).toBe(true);
  });

  it('tags events with the current turn', () => {
    const { m } = mapper();
    m.turnId = TURN;
    const [ev] = m.map({ sessionUpdate: 'agent_message_chunk', content: text('x') });
    expect(ev?.type === 'message.appended' && ev.payload.turnId).toBe(TURN);
    const tc = m
      .map({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 't' })
      .find((e) => e.type === 'toolCall.upserted');
    expect(tc?.type === 'toolCall.upserted' && tc.payload.turnId).toBe(TURN);
  });
});

describe('UpdateMapper: unknown and malformed updates never throw', () => {
  it('unknown variant → info notice + debug log', () => {
    const { m, logs } = mapper();
    expect(valid(m.map({ sessionUpdate: 'teleport', to: 'mars' }))).toEqual([
      {
        type: 'agent.notice',
        payload: {
          level: 'info',
          message: 'Unsupported session update: teleport',
          data: { sessionUpdate: 'teleport' },
        },
      },
    ]);
    expect(logs).toEqual(['unknown session update variant']);
  });

  it('missing discriminator / wrong shape → warning notice', () => {
    const { m } = mapper();
    expect(m.map({ hello: 1 })[0]).toMatchObject({
      type: 'agent.notice',
      payload: { level: 'warning' },
    });
    expect(m.map(null)[0]).toMatchObject({ type: 'agent.notice', payload: { level: 'warning' } });
    expect(m.map({ sessionUpdate: 'tool_call', title: 'no id' })).toEqual([
      {
        type: 'agent.notice',
        payload: {
          level: 'warning',
          message: 'Malformed tool_call update ignored',
          data: { sessionUpdate: 'tool_call' },
        },
      },
    ]);
    expect(m.map({ sessionUpdate: 'usage_update', used: -1, size: 'x' })[0]?.type).toBe(
      'agent.notice',
    );
  });

  it('bad items inside a list are dropped, the rest kept', () => {
    const { m, logs } = mapper();
    const [plan] = m.map({
      sessionUpdate: 'plan',
      entries: [{ content: 'ok', priority: 'low', status: 'pending' }, { nope: 1 }],
    });
    expect(plan).toMatchObject({
      payload: { entries: [{ content: 'ok', priority: 'low', status: 'pending' }] },
    });
    const [tc] = m.map({
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      title: 't',
      kind: 'teleport',
      status: 'weird',
      content: [{ type: 'content', content: text('a') }, { type: 'nope' }],
      locations: [{ path: '/a' }, { line: 1 }],
    });
    expect(tc).toMatchObject({
      type: 'toolCall.upserted',
      payload: {
        kind: 'other',
        status: 'pending',
        content: [{ type: 'content', content: { type: 'text', text: 'a' } }],
        locations: [{ path: '/a' }],
      },
    });
    expect(logs).toContain('plan entry dropped');
    expect(logs).toContain('tool call content item dropped');
    expect(logs).toContain('tool call location dropped');
  });
});

describe('UpdateMapper: tool_call_update partial patches', () => {
  it('only sent fields appear in the patch; null means not sent', () => {
    const { m } = mapper();
    const [ev] = m.map({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c',
      title: null,
      kind: 'edit',
      status: null,
      content: null,
      locations: [],
    });
    expect(ev).toEqual({
      type: 'toolCall.updated',
      payload: { toolCallId: `${AGENT}:c`, turnId: null, patch: { kind: 'edit', locations: [] } },
    });
    const [onlyStatus] = m.map({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c',
      status: 'failed',
    });
    expect(onlyStatus?.type === 'toolCall.updated' && onlyStatus.payload.patch).toEqual({
      status: 'failed',
    });
  });

  it('toToolCallPatch handles rawInput/rawOutput with truncation flags', () => {
    const big = 'x'.repeat(RAW_IO_MAX_CHARS + 10);
    const patch = toToolCallPatch({ toolCallId: 'c', rawInput: { big }, rawOutput: 'small' });
    expect(patch.truncated).toEqual({ rawInput: true, rawOutput: false });
    expect(typeof patch.rawInput).toBe('string');
    expect((patch.rawInput as string).length).toBe(RAW_IO_MAX_CHARS);
    expect(patch.rawOutput).toBe('small');
  });
});

describe('UpdateMapper: size caps', () => {
  it('caps rawInput/rawOutput at RAW_IO_MAX_CHARS of JSON and flags it', () => {
    const { m } = mapper();
    const [ev] = m.map({
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      title: 't',
      rawInput: { data: 'a'.repeat(RAW_IO_MAX_CHARS) },
      rawOutput: { fine: 1 },
    });
    expect(ev?.type === 'toolCall.upserted' && ev.payload.truncated).toEqual({
      rawInput: true,
      rawOutput: false,
    });
    expect(ev?.type === 'toolCall.upserted' && (ev.payload.rawInput as string).length).toBe(
      RAW_IO_MAX_CHARS,
    );
  });

  it('caps tool text, diff sides, content items and locations', () => {
    const { m, logs } = mapper();
    const [ev] = m.map({
      sessionUpdate: 'tool_call',
      toolCallId: 'c',
      title: 't',
      content: [
        { type: 'content', content: text('t'.repeat(TOOL_TEXT_MAX_CHARS + 5)) },
        {
          type: 'diff',
          path: '/a',
          oldText: 'o'.repeat(DIFF_TEXT_MAX_CHARS + 1),
          newText: 'n'.repeat(DIFF_TEXT_MAX_CHARS + 1),
        },
        ...Array.from({ length: MAX_TOOL_CONTENT_ITEMS }, () => ({
          type: 'terminal',
          terminalId: 'term',
        })),
      ],
      locations: Array.from({ length: MAX_TOOL_LOCATIONS + 3 }, (_, i) => ({
        path: `/f${String(i)}`,
      })),
    });
    expect(ev?.type).toBe('toolCall.upserted');
    if (ev?.type !== 'toolCall.upserted') return;
    expect(ev.payload.content).toHaveLength(MAX_TOOL_CONTENT_ITEMS);
    const [first, second] = ev.payload.content;
    expect(
      first?.type === 'content' && first.content.type === 'text' && first.content.text.length,
    ).toBe(TOOL_TEXT_MAX_CHARS);
    expect(second?.type === 'diff' && second.oldText?.length).toBe(DIFF_TEXT_MAX_CHARS);
    expect(second?.type === 'diff' && second.newText.length).toBe(DIFF_TEXT_MAX_CHARS);
    expect(ev.payload.locations).toHaveLength(MAX_TOOL_LOCATIONS);
    expect(logs).toContain('tool call content truncated');
    expect(logs).toContain('tool call locations truncated');
  });

  it('caps plan entries', () => {
    const { m } = mapper();
    const [ev] = m.map({
      sessionUpdate: 'plan',
      entries: Array.from({ length: MAX_PLAN_ENTRIES + 1 }, () => ({
        content: 'x',
        priority: 'low',
        status: 'pending',
      })),
    });
    expect(ev?.type === 'agent.planReplaced' && ev.payload.entries.length).toBe(MAX_PLAN_ENTRIES);
  });

  it('capRawIo: JSON round-trips, drops undefined, tolerates cycles', () => {
    expect(capRawIo(undefined)).toEqual({ value: undefined, truncated: false });
    expect(capRawIo({ a: undefined, b: 1, c: Number.NaN })).toEqual({
      value: { b: 1, c: null },
      truncated: false,
    });
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(capRawIo(cyclic).truncated).toBe(true);
    expect(capRawIo(() => 1)).toEqual({ value: undefined, truncated: false });
  });
});

describe('UpdateMapper: message grouping', () => {
  it('coalesces same-role chunks, completes on role switch, tool_call and closeMessages', () => {
    const { m } = mapper();
    m.turnId = TURN;
    const a = m.map({ sessionUpdate: 'agent_message_chunk', content: text('Hel') });
    const b = m.map({ sessionUpdate: 'agent_message_chunk', content: text('lo') });
    expect(a[0]?.type === 'message.appended' && a[0].payload.messageId).toBe(M1);
    expect(b).toEqual([
      {
        type: 'message.appended',
        payload: { messageId: M1, turnId: TURN, role: 'agent', text: 'lo' },
      },
    ]);
    const c = m.map({ sessionUpdate: 'agent_thought_chunk', content: text('think') });
    expect(c.map((e) => e.type)).toEqual(['message.completed', 'message.appended']);
    expect(c[1]?.type === 'message.appended' && c[1].payload.messageId).toBe(M2);
    const d = m.map({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 't' });
    expect(d.map((e) => e.type)).toEqual(['message.completed', 'toolCall.upserted']);
    const e = m.map({ sessionUpdate: 'agent_message_chunk', content: text('after tool') });
    expect(e[0]?.type === 'message.appended' && e[0].payload.messageId).toBe(M3);
    expect(m.openMessageIds).toEqual([M3]);
    expect(m.closeMessages()).toEqual([{ type: 'message.completed', payload: { messageId: M3 } }]);
    expect(m.closeMessages()).toEqual([]);
  });

  it('a different ACP messageId starts a new hub message', () => {
    const { m } = mapper();
    m.map({ sessionUpdate: 'agent_message_chunk', content: text('a'), messageId: 'x' });
    const same = m.map({
      sessionUpdate: 'agent_message_chunk',
      content: text('b'),
      messageId: 'x',
    });
    expect(same.map((e) => e.type)).toEqual(['message.appended']);
    const next = m.map({
      sessionUpdate: 'agent_message_chunk',
      content: text('c'),
      messageId: 'y',
    });
    expect(next.map((e) => e.type)).toEqual(['message.completed', 'message.appended']);
    expect(next[1]?.type === 'message.appended' && next[1].payload.messageId).toBe(M2);
  });

  it('non-text chunks become message.blockAdded on the same message', () => {
    const { m } = mapper();
    m.map({ sessionUpdate: 'agent_message_chunk', content: text('see') });
    const [ev] = valid(
      m.map({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', mimeType: 'image/png', data: 'AAAA', uri: null },
      }),
    );
    expect(ev).toEqual({
      type: 'message.blockAdded',
      payload: {
        messageId: M1,
        turnId: null,
        role: 'agent',
        block: { type: 'image', mimeType: 'image/png', data: 'AAAA' },
      },
    });
  });

  it('compaction summary chunks complete when the compaction completes', () => {
    const { m } = mapper();
    m.map({ sessionUpdate: 'compaction_summary_chunk', compactionId: 'c1', content: text('s1') });
    const done = m.map({
      sessionUpdate: 'compaction_update',
      compactionId: 'c1',
      status: 'completed',
    });
    expect(done.map((e) => e.type)).toEqual(['agent.compaction', 'message.completed']);
    const failed = m.map({
      sessionUpdate: 'compaction_update',
      compactionId: 'c2',
      status: 'failed',
      error: 'boom',
    });
    expect(failed.map((e) => e.type)).toEqual(['agent.compaction', 'agent.notice']);
  });
});

describe('conversion helpers', () => {
  it('toContentBlock strips nulls and keeps every block type', () => {
    expect(
      toContentBlock({
        type: 'resource_link',
        uri: 'file:///a',
        name: 'a',
        mimeType: null,
        title: 'A',
        description: null,
        size: 3,
      }),
    ).toEqual({ type: 'resource_link', uri: 'file:///a', name: 'a', title: 'A', size: 3 });
    expect(
      toContentBlock({
        type: 'resource',
        resource: { uri: 'u', text: 't', mimeType: null, blob: null },
      }),
    ).toEqual({ type: 'resource', resource: { uri: 'u', text: 't' } });
    expect(toContentBlock({ type: 'audio', mimeType: 'audio/wav', data: 'd' })).toEqual({
      type: 'audio',
      mimeType: 'audio/wav',
      data: 'd',
    });
  });

  it('toToolKind / toToolStatus / toNoticeLevel fall back safely', () => {
    expect(toToolKind('edit')).toBe('edit');
    expect(toToolKind('nope')).toBe('other');
    expect(toToolKind(null)).toBe('other');
    expect(toToolStatus('in_progress')).toBe('in_progress');
    expect(toToolStatus('cancelled')).toBeUndefined();
    expect(toNoticeLevel('error')).toBe('error');
    expect(toNoticeLevel('fatal')).toBe('info');
  });

  it('toPermissionOptions drops unknown kinds', () => {
    expect(
      toPermissionOptions([
        { optionId: 'a', name: 'Allow', kind: 'allow_once' },
        { optionId: 'b', name: 'Bad', kind: 'maybe' },
      ]),
    ).toEqual([{ optionId: 'a', name: 'Allow', kind: 'allow_once' }]);
  });
});
