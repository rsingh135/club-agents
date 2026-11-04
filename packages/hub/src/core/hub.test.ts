import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asKindId, type AgentId, type AgentKind, type HubEvent } from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { InMemoryAdapter } from '../agents/testing.js';
import { resolveConfig } from '../config.js';
import { silentLogger } from '../log.js';
import { HubDatabase } from '../persistence/sqlite.js';
import { Hub, type CatalogPort } from './hub.js';

const KIND: AgentKind = {
  id: asKindId('test-agent'),
  name: 'Test agent',
  source: 'builtin',
  launch: { type: 'command', cmd: process.execPath, args: [] },
  installed: true,
};

const catalog: CatalogPort = {
  kinds: () => [KIND],
  refresh: () => Promise.resolve([KIND]),
  get: (id) => (id === KIND.id ? KIND : undefined),
  prepareLaunch: () => Promise.resolve(KIND),
};

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('Hub', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'club-agents-hubcore-'));
    dbPath = join(dir, 'hub.db');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function boot(adapter: InMemoryAdapter, autoResume = true): Hub {
    return new Hub({
      config: resolveConfig({ dataDir: dir, webDist: null, autoResume }),
      db: HubDatabase.open(dbPath),
      adapters: [adapter],
      catalog,
      logger: silentLogger(),
      checkInvariants: true,
      snapshot: { everyEvents: 5 },
    });
  }

  it('boots with hub.started + kinds.replaced, stable hubId, commands flow and causationId is stamped', async () => {
    const adapter = new InMemoryAdapter();
    const hub = boot(adapter);
    const seen: HubEvent[] = [];
    hub.subscribe((events) => seen.push(...events));
    await hub.start();
    expect(seen.map((e) => e.type)).toEqual(['hub.started', 'kinds.replaced']);
    expect(hub.world.kinds[KIND.id]).toBeDefined();

    const spawn = await hub.execute('c1', {
      type: 'agent.spawn',
      kindId: 'test-agent',
      cwd: process.cwd(),
    });
    expect(spawn.type).toBe('ack');
    await tick();
    const agentId = Object.keys(hub.world.agents)[0] as AgentId;
    expect(seen.find((e) => e.type === 'agent.spawned')?.causationId).toBe('c1');
    expect(hub.world.agents[agentId]?.status).toBe('idle');
    expect(await hub.execute('c2', { type: 'agent.getLogs', agentId })).toEqual({
      type: 'ack',
      result: { lines: [] },
    });
    expect(await hub.execute('c3', { type: 'kinds.refresh' })).toEqual({
      type: 'ack',
      result: { count: 1 },
    });
    expect(await hub.execute('c4', { type: 'hub.shutdown' })).toMatchObject({
      type: 'err',
      code: 'not_supported',
    });

    const hubId = hub.hubId;
    await hub.stop('test');
    expect(hub.world.agents[agentId]?.status).toBe('detached');
    expect(await hub.execute('c5', { type: 'kinds.refresh' })).toMatchObject({
      type: 'err',
      code: 'shutting_down',
    });

    // Restart over the same database: snapshot + replay, same hubId, agent resumed via attach.
    const adapter2 = new InMemoryAdapter();
    const hub2 = boot(adapter2);
    expect(hub2.hubId).toBe(hubId);
    expect(hub2.world.agents[agentId]?.status).toBe('detached');
    expect(hub2.headSeq).toBe(hub.headSeq);
    await hub2.start();
    await tick();
    expect(adapter2.attachRequests).toHaveLength(1);
    expect(adapter2.attachRequests[0]?.sessionId).toBe(adapter.latest().sessionId);
    expect(hub2.world.agents[agentId]).toMatchObject({ status: 'idle', restartCount: 1 });
    await hub2.stop();
  });

  it('a crashed (not detached) agent is left alone on restart; eventsAfter honours holes from agent.remove', async () => {
    const adapter = new InMemoryAdapter();
    const hub = boot(adapter);
    await hub.start();
    await hub.execute('s1', { type: 'agent.spawn', kindId: 'test-agent', cwd: process.cwd() });
    await hub.execute('s2', { type: 'agent.spawn', kindId: 'test-agent', cwd: process.cwd() });
    await tick();
    const [a, b] = Object.keys(hub.world.agents) as AgentId[];
    adapter.handleFor(a!)!.crash(1);
    expect(hub.world.agents[a!]?.status).toBe('crashed');
    const headBefore = hub.headSeq;
    expect(hub.eventsAfter(0, 1000)?.length).toBe(headBefore);

    expect(await hub.execute('rm', { type: 'agent.remove', agentId: a })).toEqual({
      type: 'ack',
      result: {},
    });
    expect(hub.eventsAfter(0, 1000)).toBeNull();
    expect(hub.eventsAfter(headBefore, 1000)?.map((e) => e.type)).toEqual(['agent.removed']);
    expect(hub.world.agents[a!]).toBeUndefined();
    await hub.stop();

    const hub2 = boot(new InMemoryAdapter(), false);
    expect(Object.keys(hub2.world.agents)).toEqual([b]);
    expect(hub2.world.agents[b!]?.status).toBe('detached');
    await hub2.start();
    await tick();
    expect(hub2.world.agents[b!]?.status).toBe('detached');
    await hub2.stop();
  });

  it('coalesces chunks before persistence and the flushed world matches the stored log', async () => {
    const adapter = new InMemoryAdapter();
    const hub = boot(adapter);
    await hub.start();
    await hub.execute('s1', { type: 'agent.spawn', kindId: 'test-agent', cwd: process.cwd() });
    await tick();
    const agentId = Object.keys(hub.world.agents)[0] as AgentId;
    await hub.execute('p1', {
      type: 'agent.prompt',
      agentId,
      blocks: [{ type: 'text', text: 'go' }],
    });
    const handle = adapter.latest();
    const seqBefore = hub.headSeq;
    handle.say('msg_0000000000000000000000001' as never, 'a');
    handle.say('msg_0000000000000000000000001' as never, 'b');
    handle.say('msg_0000000000000000000000001' as never, 'c');
    expect(hub.headSeq).toBe(seqBefore);
    handle.endTurn();
    await tick();
    expect(hub.headSeq).toBe(seqBefore + 2); // one merged message.appended + turn.ended
    expect(hub.world.messages['msg_0000000000000000000000001' as never]?.text).toBe('abc');
    await hub.stop();
  });
});
