import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { buildScenario, fakeAgentId, fakePermissionId } from '../__fixtures__/scenario.js';
import { emptyWorld } from '../world.js';
import {
  HUB_COMMAND_TYPES,
  HubCommandResultSchemas,
  HubCommandSchema,
  type HubCommand,
} from './commands.js';
import {
  HUB_EVENT_TYPES,
  HubEventSchema,
  isAgentScoped,
  sequenceEvent,
  type HubEvent,
} from './events.js';
import {
  ClientFrameSchema,
  PROTOCOL_VERSION,
  ServerFrameSchema,
  type ClientFrame,
  type ServerFrame,
} from './frames.js';
import { WorldSchema } from './world.js';

const roundTrip = <T>(schema: { parse(input: unknown): T }, value: T): T =>
  schema.parse(JSON.parse(JSON.stringify(value)));

describe('HubEventSchema', () => {
  it('lists every event type of the plan taxonomy exactly once', () => {
    expect([...HUB_EVENT_TYPES].sort()).toEqual(
      [
        'kinds.replaced',
        'agent.spawned',
        'agent.ready',
        'agent.error',
        'agent.stopRequested',
        'agent.exited',
        'agent.detached',
        'agent.removed',
        'agent.renamed',
        'agent.modeChanged',
        'agent.commandsReplaced',
        'agent.configOptionsReplaced',
        'agent.infoUpdated',
        'agent.planReplaced',
        'agent.usageUpdated',
        'agent.notice',
        'agent.compaction',
        'turn.queued',
        'turn.started',
        'turn.cancelRequested',
        'turn.ended',
        'message.appended',
        'message.blockAdded',
        'message.completed',
        'toolCall.upserted',
        'toolCall.updated',
        'toolCall.cancelledByClient',
        'permission.requested',
        'permission.resolved',
        'hub.started',
        'hub.stopping',
      ].sort(),
    );
    expect(new Set(HUB_EVENT_TYPES).size).toBe(HUB_EVENT_TYPES.length);
  });

  const choices = fc.array(fc.nat({ max: 100_000 }), {
    minLength: 1,
    maxLength: 80,
    size: 'max',
  });

  it('round-trips every generated event through JSON', () => {
    fc.assert(
      fc.property(choices, (cs) => {
        for (const event of buildScenario(cs)) {
          expect(roundTrip(HubEventSchema, event)).toEqual(event);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('the scenario generator exercises every event type (deterministic sample)', () => {
    const seen = new Set<string>();
    for (const cs of fc.sample(choices, { seed: 42, numRuns: 120 })) {
      for (const event of buildScenario(cs)) seen.add(event.type);
    }
    expect([...seen].sort()).toEqual([...HUB_EVENT_TYPES].sort());
  });

  it('rejects envelope violations', () => {
    const agentId = fakeAgentId(1);
    const good: HubEvent = sequenceEvent({ type: 'agent.removed', agentId, payload: {} }, 1, 1);
    expect(HubEventSchema.safeParse(good).success).toBe(true);
    expect(HubEventSchema.safeParse({ ...good, agentId: undefined }).success).toBe(false);
    expect(HubEventSchema.safeParse({ ...good, seq: -1 }).success).toBe(false);
    expect(HubEventSchema.safeParse({ ...good, seq: 1.5 }).success).toBe(false);
    expect(HubEventSchema.safeParse({ ...good, type: 'agent.unknown' }).success).toBe(false);
    // global events must not carry an agentId
    const hub = sequenceEvent({ type: 'hub.stopping', payload: {} }, 1, 1);
    expect(HubEventSchema.safeParse(hub).success).toBe(true);
    expect(HubEventSchema.safeParse({ ...hub, agentId }).success).toBe(false);
    expect(isAgentScoped(good)).toBe(true);
    expect(isAgentScoped(hub)).toBe(false);
  });

  it('rejects non-JSON raw io and NaN numbers', () => {
    const agentId = fakeAgentId(1);
    const base = {
      seq: 1,
      ts: 1,
      type: 'toolCall.updated',
      agentId,
      payload: {
        toolCallId: `${agentId}:c1`,
        patch: { rawOutput: { ok: true, n: [1, 'a', null] } },
      },
    };
    expect(HubEventSchema.safeParse(base).success).toBe(true);
    expect(
      HubEventSchema.safeParse({
        ...base,
        payload: { ...base.payload, patch: { rawOutput: { n: Number.NaN } } },
      }).success,
    ).toBe(false);
    expect(
      HubEventSchema.safeParse({
        ...base,
        payload: { ...base.payload, patch: { rawOutput: () => 1 } },
      }).success,
    ).toBe(false);
  });

  it('strips unknown payload keys (forward compatibility)', () => {
    const agentId = fakeAgentId(1);
    const parsed = HubEventSchema.parse({
      seq: 1,
      ts: 1,
      type: 'agent.renamed',
      agentId,
      payload: { displayName: 'x', futureField: 1 },
    });
    expect(parsed.payload).toEqual({ displayName: 'x' });
  });
});

describe('HubCommandSchema', () => {
  const agentId = fakeAgentId(2);
  const samples: HubCommand[] = [
    {
      type: 'agent.spawn',
      kindId: 'claude-acp' as HubCommand extends { kindId: infer K } ? K : never,
      cwd: '/w',
      confirmInstall: true,
    },
    { type: 'agent.prompt', agentId, blocks: [{ type: 'text', text: 'hi' }] },
    { type: 'agent.cancel', agentId },
    { type: 'agent.stop', agentId },
    { type: 'agent.revive', agentId },
    { type: 'agent.remove', agentId },
    { type: 'agent.rename', agentId, displayName: 'Pingu' },
    { type: 'agent.setMode', agentId, modeId: 'code' },
    {
      type: 'permission.resolve',
      permissionId: fakePermissionId(1),
      choice: { type: 'option', optionId: 'allow' },
    },
    { type: 'permission.resolve', permissionId: fakePermissionId(1), choice: { type: 'cancel' } },
    { type: 'agent.getLogs', agentId, lines: 50 },
    { type: 'kinds.refresh' },
    { type: 'hub.shutdown' },
  ];

  it('round-trips every command type', () => {
    const seen = new Set<string>();
    for (const command of samples) {
      seen.add(command.type);
      expect(roundTrip(HubCommandSchema, command)).toEqual(command);
    }
    expect([...seen].sort()).toEqual([...HUB_COMMAND_TYPES].sort());
    expect(Object.keys(HubCommandResultSchemas).sort()).toEqual([...HUB_COMMAND_TYPES].sort());
  });

  it('rejects invalid commands', () => {
    expect(HubCommandSchema.safeParse({ type: 'agent.prompt', agentId, blocks: [] }).success).toBe(
      false,
    );
    expect(HubCommandSchema.safeParse({ type: 'agent.spawn', kindId: '', cwd: '/w' }).success).toBe(
      false,
    );
    expect(
      HubCommandSchema.safeParse({ type: 'agent.rename', agentId, displayName: '' }).success,
    ).toBe(false);
    expect(HubCommandSchema.safeParse({ type: 'nope' }).success).toBe(false);
  });

  it('types results per command', () => {
    expect(HubCommandResultSchemas['agent.spawn'].safeParse({ agentId }).success).toBe(true);
    expect(HubCommandResultSchemas['agent.spawn'].safeParse({}).success).toBe(false);
    expect(HubCommandResultSchemas['agent.getLogs'].parse({ lines: ['a'] })).toEqual({
      lines: ['a'],
    });
  });
});

describe('frames', () => {
  it('round-trips client frames', () => {
    const frames: ClientFrame[] = [
      { type: 'hello', token: 't', afterSeq: null, clientId: 'c1' },
      { type: 'hello', token: 't', afterSeq: 42, clientId: 'c1' },
      { type: 'cmd', commandId: 'cmd-1', cmd: { type: 'kinds.refresh' } },
      { type: 'ping' },
    ];
    for (const frame of frames) expect(roundTrip(ClientFrameSchema, frame)).toEqual(frame);
    expect(
      ClientFrameSchema.safeParse({ type: 'hello', token: '', afterSeq: null, clientId: 'c' })
        .success,
    ).toBe(false);
  });

  it('round-trips server frames including a full snapshot', () => {
    const events = buildScenario([3, 9, 27, 81, 243, 729, 2187, 6561, 19683, 59049]);
    const world = events.reduce((w, e) => ({ ...w, seq: e.seq }), emptyWorld());
    const frames: ServerFrame[] = [
      { type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 10 },
      { type: 'snapshot', seq: world.seq, world: WorldSchema.parse(world) },
      { type: 'events', events },
      { type: 'ack', commandId: 'c', result: { agentId: fakeAgentId(1) } },
      { type: 'ack', commandId: 'c' },
      { type: 'err', commandId: 'c', code: 'unknown_agent', message: 'no such agent' },
      { type: 'err', code: 'unauthorized', message: 'bad token' },
      { type: 'pong' },
    ];
    for (const frame of frames) expect(roundTrip(ServerFrameSchema, frame)).toEqual(frame);
    expect(ServerFrameSchema.safeParse({ type: 'err', code: 'made_up', message: '' }).success).toBe(
      false,
    );
    expect(PROTOCOL_VERSION).toBe(1);
  });
});
