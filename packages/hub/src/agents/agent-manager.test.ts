import {
  asKindId,
  emptyWorld,
  PENGUIN_COLORS,
  reduce,
  sequenceEvent,
  type AgentId,
  type AgentKind,
  type HubEvent,
  type HubEventInput,
  type MessageId,
  type World,
} from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HubError } from '../errors.js';
import { silentLogger } from '../log.js';
import { AgentManager, appearanceFor, pickDisplayName, type KindSource } from './agent-manager.js';
import { InMemoryAdapter, type InMemoryAdapterOptions } from './testing.js';

const TEST_KIND: AgentKind = {
  id: asKindId('test-agent'),
  name: 'Test agent',
  source: 'builtin',
  launch: { type: 'command', cmd: process.execPath, args: [] },
  installed: true,
};

const CWD = process.cwd();
const M1 = 'msg_0000000000000000000000001' as MessageId;

interface Harness {
  adapter: InMemoryAdapter;
  manager: AgentManager;
  events: HubEvent[];
  world(): World;
  types(from?: number): string[];
}

function harness(
  options: InMemoryAdapterOptions = {},
  extra: Partial<ConstructorParameters<typeof AgentManager>[0]> = {},
): Harness {
  let world = emptyWorld();
  const events: HubEvent[] = [];
  const commit = (inputs: HubEventInput[], causationId?: string): void => {
    for (const input of inputs) {
      const stamped = causationId === undefined ? input : { ...input, causationId };
      const event = sequenceEvent(stamped, world.seq + 1, 1000 + world.seq);
      world = reduce(world, event);
      events.push(event);
    }
  };
  const catalog: KindSource = {
    get: (id) => (id === TEST_KIND.id ? TEST_KIND : undefined),
    prepareLaunch: (id, confirm) => {
      if (id !== TEST_KIND.id) return Promise.reject(new HubError('unknown_kind', `unknown ${id}`));
      if (confirm === false)
        return Promise.reject(new HubError('install_confirmation_required', 'confirm'));
      return Promise.resolve(TEST_KIND);
    },
  };
  const adapter = new InMemoryAdapter(options);
  const manager = new AgentManager({
    adapters: [adapter],
    catalog,
    getWorld: () => world,
    commit,
    logger: silentLogger(),
    stopGraceMs: 50,
    ...extra,
  });
  return {
    adapter,
    manager,
    events,
    world: () => world,
    types: (from = 0) => events.slice(from).map((e) => e.type),
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function spawnIdle(h: Harness): Promise<AgentId> {
  const agentId = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD }, 'cmd-spawn');
  await tick();
  expect(h.world().agents[agentId]?.status).toBe('idle');
  return agentId;
}

describe('AgentManager', () => {
  let h: Harness;

  beforeEach(() => {
    h = harness();
  });

  afterEach(async () => {
    await h.manager.stopAll(10);
  });

  it('spawn uses the requested colour, else one from the penguin palette', async () => {
    const chosen = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD, color: 0x7a3fb5 });
    expect(h.world().agents[chosen]?.appearance.color).toBe(0x7a3fb5);
    const picked = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD });
    const palette: number[] = PENGUIN_COLORS.map((item) => item.color);
    expect(palette).toContain(h.world().agents[picked]?.appearance.color);
    await tick();
  });

  it('spawn → ready: emits agent.spawned (with causationId), adapter emits agent.ready', async () => {
    const agentId = await spawnIdle(h);
    expect(h.types()).toEqual(['agent.spawned', 'agent.ready']);
    expect(h.events[0]?.causationId).toBe('cmd-spawn');
    const agent = h.world().agents[agentId];
    expect(agent?.sessionId).toBe(h.adapter.latest().sessionId);
    expect(agent?.caps.prompt).toBe(true);
    expect(agent?.displayName).toBe(pickDisplayName(agentId, new Set()));
    expect(agent?.appearance).toEqual(appearanceFor(agentId));
    expect(h.adapter.spawnRequests[0]).toMatchObject({
      agentId,
      kind: TEST_KIND,
      cwd: CWD,
      permissionTimeoutMs: null,
      fs: { read: true, write: true },
    });
  });

  it('spawn rejects unknown kinds, unconfirmed installs and bad cwd with wire codes', async () => {
    await expect(h.manager.spawn({ kindId: asKindId('nope'), cwd: CWD })).rejects.toMatchObject({
      code: 'unknown_kind',
    });
    await expect(
      h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD, confirmInstall: false }),
    ).rejects.toMatchObject({ code: 'install_confirmation_required' });
    await expect(h.manager.spawn({ kindId: TEST_KIND.id, cwd: 'relative' })).rejects.toMatchObject({
      code: 'bad_command',
    });
    await expect(
      h.manager.spawn({ kindId: TEST_KIND.id, cwd: '/definitely/not/here' }),
    ).rejects.toMatchObject({ code: 'bad_command' });
    expect(h.events).toEqual([]);
  });

  it('adapter.spawn failure → agent.error{spawn_failed}', async () => {
    h = harness({ failSpawn: () => new Error('no binary') });
    const agentId = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD });
    await tick();
    expect(h.types()).toEqual(['agent.spawned', 'agent.error']);
    expect(h.world().agents[agentId]).toMatchObject({
      status: 'error',
      lastError: { code: 'spawn_failed', message: 'no binary' },
    });
  });

  it('full turn: prompt → tool call → permission → resolve → end_turn', async () => {
    const agentId = await spawnIdle(h);
    const turnId = h.manager.prompt(agentId, [{ type: 'text', text: 'hi' }], 'cmd-prompt');
    expect(h.types(2)).toEqual([
      'turn.queued',
      'message.appended',
      'message.completed',
      'turn.started',
    ]);
    // The prompt is recorded as a complete user message in the turn.
    const userMessages = Object.values(h.world().messages).filter((m) => m.role === 'user');
    expect(userMessages).toMatchObject([{ turnId, text: 'hi', complete: true }]);
    expect(h.world().agents[agentId]).toMatchObject({ status: 'busy', currentTurnId: turnId });
    const handle = h.adapter.latest();
    expect(handle.prompts[0]).toEqual({ turnId, blocks: [{ type: 'text', text: 'hi' }] });

    handle.say(M1, 'hello');
    handle.toolCall('call_1', { kind: 'edit', title: 'edit a.ts' });
    const pm = handle.requestPermission('call_1');
    expect(h.world().agents[agentId]?.status).toBe('awaiting_permission');
    expect(h.world().permissions[pm]?.state).toBe('pending');

    h.manager.resolvePermission(pm, { type: 'option', optionId: 'allow' });
    expect(handle.decisions).toEqual([
      { permissionId: pm, decision: { type: 'selected', optionId: 'allow' } },
    ]);
    expect(h.world().permissions[pm]?.decision).toEqual({ type: 'selected', optionId: 'allow' });
    expect(h.world().agents[agentId]?.status).toBe('busy');
    expect(() => {
      h.manager.resolvePermission(pm, { type: 'cancel' });
    }).toThrow(/already resolved/);

    handle.endTurn('end_turn');
    await tick();
    expect(h.world().agents[agentId]).toMatchObject({ status: 'idle', currentTurnId: null });
    expect(h.world().turns[turnId]).toMatchObject({ stopReason: 'end_turn' });
    expect(h.world().messages[M1]).toMatchObject({ text: 'hello', complete: true });
    expect(h.types(6)).toEqual([
      'message.appended',
      'toolCall.upserted',
      'permission.requested',
      'permission.resolved',
      'turn.ended',
    ]);
  });

  it('resolvePermission validates ids and options', async () => {
    const agentId = await spawnIdle(h);
    h.manager.prompt(agentId, [{ type: 'text', text: 'x' }]);
    const handle = h.adapter.latest();
    const pm = handle.requestPermission('c');
    expect(() => {
      h.manager.resolvePermission('pm_0000000000000000000000000' as never, { type: 'cancel' });
    }).toThrow(/unknown permission/);
    expect(() => {
      h.manager.resolvePermission(pm, { type: 'option', optionId: 'nope' });
    }).toThrow(/unknown option/);
    h.manager.resolvePermission(pm, { type: 'cancel' });
    expect(h.world().permissions[pm]?.decision).toEqual({ type: 'cancelled', reason: 'user' });
  });

  it('queues prompts and runs them one at a time, even while still starting', async () => {
    h = harness({ ready: 'manual' });
    const agentId = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD });
    await tick();
    expect(h.world().agents[agentId]?.status).toBe('starting');
    const t1 = h.manager.prompt(agentId, [{ type: 'text', text: '1' }]);
    const t2 = h.manager.prompt(agentId, [{ type: 'text', text: '2' }]);
    expect(h.world().agents[agentId]?.queuedPrompts).toEqual([t1, t2]);
    const handle = h.adapter.latest();
    expect(handle.prompts).toHaveLength(0);
    handle.ready();
    expect(h.world().agents[agentId]).toMatchObject({
      status: 'busy',
      currentTurnId: t1,
      queuedPrompts: [t2],
    });
    handle.endTurn();
    await tick();
    expect(h.world().agents[agentId]).toMatchObject({
      status: 'busy',
      currentTurnId: t2,
      queuedPrompts: [],
    });
    handle.endTurn();
    await tick();
    expect(h.world().agents[agentId]?.status).toBe('idle');
    expect(handle.prompts.map((p) => p.turnId)).toEqual([t1, t2]);
  });

  it('prompt rejects unknown / terminal agents and agents without the prompt capability', async () => {
    expect(() => h.manager.prompt('ag_00000000000000000000000001' as AgentId, [])).toThrow(
      /unknown agent/,
    );
    h = harness({ caps: { prompt: false } });
    const agentId = await spawnIdle(h);
    expect(() => h.manager.prompt(agentId, [{ type: 'text', text: 'x' }])).toThrow(HubError);
    try {
      h.manager.prompt(agentId, [{ type: 'text', text: 'x' }]);
    } catch (error) {
      expect((error as HubError).code).toBe('not_supported');
    }
  });

  it('cancel: turn.cancelRequested, pending permission cancelled, turn ends cancelled', async () => {
    const agentId = await spawnIdle(h);
    expect(() => {
      h.manager.cancel(agentId);
    }).toThrow(/nothing to cancel/);
    const turnId = h.manager.prompt(agentId, [{ type: 'text', text: 'go' }]);
    const handle = h.adapter.latest();
    const pm = handle.requestPermission('c1');
    h.manager.cancel(agentId, 'cmd-cancel');
    expect(h.world().agents[agentId]?.status).toBe('cancelling');
    expect(handle.cancelCalls).toBe(1);
    await tick();
    expect(h.world().permissions[pm]?.decision).toEqual({
      type: 'cancelled',
      reason: 'turn_cancelled',
    });
    expect(h.world().turns[turnId]?.stopReason).toBe('cancelled');
    expect(h.world().agents[agentId]?.status).toBe('idle');
    expect(h.types()).toContain('turn.cancelRequested');
  });

  it('crash mid-turn → crashed, turn ended with error, permission settled; revive → new handle, idle again', async () => {
    const agentId = await spawnIdle(h);
    const turnId = h.manager.prompt(agentId, [{ type: 'text', text: 'go' }]);
    const first = h.adapter.latest();
    const pm = first.requestPermission('c1');
    first.crash(137, 'SIGKILL');
    await tick();
    const agent = h.world().agents[agentId];
    expect(agent?.status).toBe('crashed');
    expect(agent?.pid).toBeUndefined();
    expect(h.world().turns[turnId]).toMatchObject({ stopReason: 'error' });
    expect(h.world().permissions[pm]?.decision).toEqual({
      type: 'cancelled',
      reason: 'agent_exited',
    });
    expect(h.manager.liveAgentIds).toEqual([]);
    expect(() => h.manager.prompt(agentId, [{ type: 'text', text: 'x' }])).toThrow(/crashed/);

    // Stale events from the dead handle are dropped.
    const before = h.events.length;
    first.say(M1, 'ghost');
    expect(h.events).toHaveLength(before);

    await h.manager.revive(agentId, 'cmd-revive');
    await tick();
    expect(h.adapter.handles).toHaveLength(2);
    expect(h.world().agents[agentId]).toMatchObject({
      status: 'idle',
      restartCount: 1,
      turnIds: [turnId],
    });
    expect(h.manager.liveAgentIds).toEqual([agentId]);
    await expect(h.manager.revive(agentId)).rejects.toMatchObject({ code: 'invalid_state' });
  });

  it('stop: stopRequested → handle.stop → exited{intended} → stopped; remove only when terminal', async () => {
    const agentId = await spawnIdle(h);
    h.manager.prompt(agentId, [{ type: 'text', text: 'go' }]);
    expect(() => {
      h.manager.remove(agentId);
    }).toThrow(/stop it before removing/);
    h.manager.stop(agentId, 'cmd-stop');
    await tick();
    expect(h.adapter.latest().stopCalls).toBe(1);
    expect(h.world().agents[agentId]?.status).toBe('stopped');
    expect(h.types()).toContain('agent.stopRequested');
    expect(h.types().filter((t) => t === 'agent.exited')).toHaveLength(1);
    expect(() => {
      h.manager.stop(agentId);
    }).toThrow(/stopped/);
    h.manager.remove(agentId, 'cmd-remove');
    expect(h.world().agents[agentId]).toBeUndefined();
    expect(h.types().at(-1)).toBe('agent.removed');
    expect(() => h.manager.getLogs(agentId)).toThrow(/unknown agent/);
  });

  it('stop on a handle that never reports exit still ends in stopped', async () => {
    const agentId = await spawnIdle(h);
    const handle = h.adapter.latest();
    handle.stop = () => Promise.resolve(); // misbehaving adapter: no agent.exited
    h.manager.stop(agentId);
    await tick();
    expect(h.world().agents[agentId]?.status).toBe('stopped');
  });

  it('rename, setMode and getLogs', async () => {
    const agentId = await spawnIdle(h);
    h.manager.rename(agentId, 'Admiral');
    expect(h.world().agents[agentId]?.displayName).toBe('Admiral');
    await h.manager.setMode(agentId, 'plan');
    expect(h.adapter.latest().modeChanges).toEqual(['plan']);
    expect(h.world().agents[agentId]?.modes?.currentModeId).toBe('plan');
    h.adapter.latest().sink.log('info', 'stderr: booting');
    h.adapter.latest().sink.log('warn', 'stderr: careful');
    expect(h.manager.getLogs(agentId)).toEqual([
      '[info] stderr: booting',
      '[warn] stderr: careful',
    ]);
    expect(h.manager.getLogs(agentId, 1)).toEqual(['[warn] stderr: careful']);
  });

  it('adapters cannot emit manager-owned events', async () => {
    const agentId = await spawnIdle(h);
    const before = h.events.length;
    h.adapter
      .latest()
      .emit({ type: 'turn.started', payload: { turnId: 'tn_0000000000000000000000001' as never } });
    h.adapter.latest().emit({ type: 'agent.removed', payload: {} });
    expect(h.events).toHaveLength(before);
    expect(h.world().agents[agentId]?.status).toBe('idle');
  });

  it('permission timeout cancels the request with reason timeout', async () => {
    vi.useFakeTimers();
    try {
      h = harness({}, { permissionTimeoutMs: 1000 });
      const agentId = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD });
      await vi.advanceTimersByTimeAsync(0);
      h.manager.prompt(agentId, [{ type: 'text', text: 'go' }]);
      const handle = h.adapter.latest();
      const pm = handle.requestPermission('c1');
      await vi.advanceTimersByTimeAsync(999);
      expect(h.world().permissions[pm]?.state).toBe('pending');
      await vi.advanceTimersByTimeAsync(1);
      expect(h.world().permissions[pm]?.decision).toEqual({ type: 'cancelled', reason: 'timeout' });
      expect(h.world().agents[agentId]?.status).toBe('busy');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stopAll: settles permissions (hub_shutdown), detaches live agents, stops handles, shuts adapters down', async () => {
    const a = await spawnIdle(h);
    const b = await spawnIdle(h);
    h.manager.prompt(a, [{ type: 'text', text: 'go' }]);
    const handleA = h.adapter.handleFor(a)!;
    const pm = handleA.requestPermission('c1');
    await h.manager.stopAll(10);
    expect(h.world().permissions[pm]?.decision).toEqual({
      type: 'cancelled',
      reason: 'hub_shutdown',
    });
    expect(h.world().agents[a]?.status).toBe('detached');
    expect(h.world().agents[b]?.status).toBe('detached');
    expect(handleA.stopCalls).toBe(1);
    expect(h.adapter.handleFor(b)?.stopCalls).toBe(1);
    expect(h.adapter.shutdownCalls).toBe(1);
    // The adapter's agent.exited during shutdown must not turn detached into stopped.
    expect(h.types().filter((t) => t === 'agent.exited')).toHaveLength(0);
    await expect(h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD })).rejects.toMatchObject({
      code: 'shutting_down',
    });
  });

  it('stopAll waits for a start in flight and stops the late handle before shutting adapters down', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({ startGate: () => gate });
    const agentId = await h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD });
    expect(h.adapter.handles).toHaveLength(0);
    const stopping = h.manager.stopAll(200);
    let shutDownBeforeHandle = false;
    setTimeout(() => {
      shutDownBeforeHandle = h.adapter.shutdownCalls > 0;
      release();
    }, 20);
    await stopping;
    expect(shutDownBeforeHandle).toBe(false);
    expect(h.adapter.handles).toHaveLength(1);
    expect(h.adapter.handles[0]?.stopCalls).toBe(1);
    expect(h.adapter.shutdownCalls).toBe(1);
    expect(h.manager.liveAgentIds).toEqual([]);
    expect(h.world().agents[agentId]?.status).toBe('detached');
  });

  it('a shutdown that starts while prepareLaunch is pending: nothing is committed or launched', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness(
      {},
      {
        catalog: {
          get: () => TEST_KIND,
          // e.g. a first-time npx / binary download taking a while
          prepareLaunch: () => gate.then(() => TEST_KIND),
        },
      },
    );
    const spawning = h.manager.spawn({ kindId: TEST_KIND.id, cwd: CWD });
    await h.manager.stopAll(50);
    release();
    await expect(spawning).rejects.toMatchObject({ code: 'shutting_down' });
    expect(h.types()).not.toContain('agent.spawned');
    expect(h.adapter.spawnRequests).toHaveLength(0);
  });

  it('setMode gives up after setModeTimeoutMs with an error notice instead of hanging', async () => {
    const h = harness(
      {
        modes: {
          currentModeId: 'ask',
          availableModes: [
            { id: 'ask', name: 'Ask' },
            { id: 'yolo', name: 'YOLO' },
          ],
        },
      },
      { setModeTimeoutMs: 30 },
    );
    const agentId = await spawnIdle(h);
    const handle = h.adapter.latest();
    vi.spyOn(handle, 'setMode').mockReturnValue(new Promise<void>(() => undefined));
    await expect(h.manager.setMode(agentId, 'yolo')).rejects.toMatchObject({
      code: 'invalid_state',
    });
    const notice = h.events.find((e) => e.type === 'agent.notice');
    expect(notice?.payload).toMatchObject({ level: 'error' });
  });

  it('remove commits first: if persisting agent.removed fails, nothing was torn down', async () => {
    const h = harness();
    const agentId = await spawnIdle(h);
    h.adapter.latest().crash(1);
    const failing = new AgentManager({
      adapters: [h.adapter],
      catalog: { get: () => undefined, prepareLaunch: () => Promise.reject(new Error('no')) },
      getWorld: () => h.world(),
      commit: () => {
        throw new Error('SQLITE_FULL');
      },
      logger: silentLogger(),
    });
    expect(() => {
      failing.remove(agentId);
    }).toThrow('SQLITE_FULL');
    h.manager.remove(agentId);
    expect(h.world().agents[agentId]).toBeUndefined();
  });

  it('boot: detachLive marks live agents detached; resumeDetached re-attaches via session/load', async () => {
    // World with a live agent, then a fresh manager over it (new hub process).
    const fresh = harness();
    const id = await spawnIdle(fresh);
    const sess = fresh.adapter.latest().sessionId;
    let w = fresh.world();
    const second = new InMemoryAdapter();
    const manager2 = new AgentManager({
      adapters: [second],
      catalog: { get: () => TEST_KIND, prepareLaunch: () => Promise.resolve(TEST_KIND) },
      getWorld: () => w,
      commit: (inputs) => {
        for (const input of inputs) w = reduce(w, sequenceEvent(input, w.seq + 1, 9000));
      },
      logger: silentLogger(),
    });
    expect(manager2.detachLive()).toEqual([id]);
    expect(w.agents[id]?.status).toBe('detached');
    expect(manager2.resumeDetached()).toEqual([id]);
    await tick();
    expect(second.attachRequests[0]).toMatchObject({ agentId: id, sessionId: sess });
    expect(w.agents[id]).toMatchObject({ status: 'idle', restartCount: 1, sessionId: sess });
    await manager2.stopAll(10);
    await fresh.manager.stopAll(10);
  });

  it('resumeDetached is skipped when autoResume is off or the kind lacks loadSession', async () => {
    const fresh = harness({ caps: { loadSession: false, resume: false } });
    const id = await spawnIdle(fresh);
    let w = fresh.world();
    const second = new InMemoryAdapter();
    const make = (autoResume: boolean): AgentManager =>
      new AgentManager({
        adapters: [second],
        catalog: { get: () => TEST_KIND, prepareLaunch: () => Promise.resolve(TEST_KIND) },
        getWorld: () => w,
        commit: (inputs) => {
          for (const input of inputs) w = reduce(w, sequenceEvent(input, w.seq + 1, 9000));
        },
        logger: silentLogger(),
        autoResume,
      });
    const m = make(true);
    expect(m.detachLive()).toEqual([id]);
    expect(m.resumeDetached()).toEqual([]);
    expect(make(false).resumeDetached()).toEqual([]);
    expect(w.agents[id]?.status).toBe('detached');
    await fresh.manager.stopAll(10);
  });
});
