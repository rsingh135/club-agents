import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asKindId, type AgentId, type AgentKind, type HubEvent } from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

  function boot(
    adapter: InMemoryAdapter,
    autoResume = true,
    extra: { db?: HubDatabase; catalog?: CatalogPort; setModeTimeoutMs?: number } = {},
  ): Hub {
    return new Hub({
      config: resolveConfig({ dataDir: dir, webDist: null, autoResume }),
      db: extra.db ?? HubDatabase.open(dbPath),
      adapters: [adapter],
      catalog: extra.catalog ?? catalog,
      logger: silentLogger(),
      checkInvariants: true,
      snapshot: { everyEvents: 5 },
      ...(extra.setModeTimeoutMs !== undefined && { setModeTimeoutMs: extra.setModeTimeoutMs }),
    });
  }

  it('agent.remove is atomic: a failing snapshot leaves log + world untouched, the hub still boots, a retry works', async () => {
    const db = HubDatabase.open(dbPath);
    const adapter = new InMemoryAdapter();
    const hub = boot(adapter, false, { db });
    await hub.start();
    await hub.execute('s1', { type: 'agent.spawn', kindId: 'test-agent', cwd: process.cwd() });
    await tick();
    const agentId = Object.keys(hub.world.agents)[0] as AgentId;
    adapter.handleFor(agentId)?.crash(1);
    expect(hub.world.agents[agentId]?.status).toBe('crashed');
    const headBefore = hub.headSeq;
    const eventsBefore = db.countEvents();

    const spy = vi.spyOn(db, 'insertSnapshot').mockImplementationOnce(() => {
      throw new Error('SQLITE_FULL: database or disk is full');
    });
    expect(await hub.execute('rm1', { type: 'agent.remove', agentId })).toMatchObject({
      type: 'err',
      code: 'internal',
    });
    spy.mockRestore();
    // Nothing happened: same head, same rows, agent still there.
    expect(hub.headSeq).toBe(headBefore);
    expect(db.countEvents()).toBe(eventsBefore);
    expect(hub.world.agents[agentId]?.status).toBe('crashed');

    // The database still boots (no seq gap)...
    const reopened = HubDatabase.open(dbPath);
    expect(() => boot(new InMemoryAdapter(), false, { db: reopened })).not.toThrow();
    reopened.close();
    // ...and a retry of the removal succeeds.
    expect(await hub.execute('rm2', { type: 'agent.remove', agentId })).toEqual({
      type: 'ack',
      result: {},
    });
    expect(hub.world.agents[agentId]).toBeUndefined();
    // Only one snapshot survives and it no longer contains the agent (privacy).
    const rows = db.raw('SELECT world FROM snapshots') as Array<{ world: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.world).not.toContain(agentId);
    await hub.stop();
    const hub2 = boot(new InMemoryAdapter(), false);
    expect(hub2.world.agents[agentId]).toBeUndefined();
    await hub2.stop();
  });

  it('a slow spawn (download) or a hung setMode does not block other commands', async () => {
    let releaseDownload: () => void = () => undefined;
    const download = new Promise<void>((r) => {
      releaseDownload = r;
    });
    let slow = false;
    const slowCatalog: CatalogPort = {
      ...catalog,
      prepareLaunch: () => (slow ? download.then(() => KIND) : Promise.resolve(KIND)),
    };
    const adapter = new InMemoryAdapter({
      modes: {
        currentModeId: 'ask',
        availableModes: [
          { id: 'ask', name: 'Ask' },
          { id: 'yolo', name: 'YOLO' },
        ],
      },
    });
    const hub = boot(adapter, false, { catalog: slowCatalog, setModeTimeoutMs: 100 });
    await hub.start();
    await hub.execute('s1', { type: 'agent.spawn', kindId: 'test-agent', cwd: process.cwd() });
    await tick();
    const agentId = Object.keys(hub.world.agents)[0] as AgentId;
    vi.spyOn(adapter.latest(), 'setMode').mockReturnValue(new Promise<void>(() => undefined));

    slow = true;
    const spawning = hub.execute('s2', {
      type: 'agent.spawn',
      kindId: 'test-agent',
      cwd: process.cwd(),
    });
    const switching = hub.execute('m1', { type: 'agent.setMode', agentId, modeId: 'yolo' });
    // Both are stuck on I/O; a rename (and anything else) still goes through.
    expect(
      await hub.execute('r1', { type: 'agent.rename', agentId, displayName: 'Still responsive' }),
    ).toEqual({ type: 'ack', result: {} });
    expect(hub.world.agents[agentId]?.displayName).toBe('Still responsive');
    // The hung setMode gives up with an error instead of hanging forever.
    expect(await switching).toMatchObject({ type: 'err', code: 'invalid_state' });
    releaseDownload();
    expect(await spawning).toMatchObject({ type: 'ack' });
    await hub.stop();
  });

  it('a shutdown during a slow spawn: the spawn is refused, no agent is launched', async () => {
    let releaseDownload: () => void = () => undefined;
    const download = new Promise<void>((r) => {
      releaseDownload = r;
    });
    const adapter = new InMemoryAdapter();
    const hub = boot(adapter, false, {
      catalog: { ...catalog, prepareLaunch: () => download.then(() => KIND) },
    });
    await hub.start();
    const spawning = hub.execute('s1', {
      type: 'agent.spawn',
      kindId: 'test-agent',
      cwd: process.cwd(),
    });
    await hub.stop();
    releaseDownload();
    expect(await spawning).toMatchObject({ type: 'err', code: 'shutting_down' });
    expect(adapter.spawnRequests).toHaveLength(0);
    expect(hub.world.agents).toEqual({});
  });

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
