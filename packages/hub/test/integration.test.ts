/**
 * Integration: the real hub (`startHub`, SQLite on disk, HTTP + WebSocket on
 * 127.0.0.1) with the real `AcpAdapter` spawning the scripted test-agent as a
 * child process, driven by real `ws` clients. The catalog is pinned to
 * test-agent kinds, one per bundled script.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  asKindId,
  emptyWorld,
  reduce,
  type AgentId,
  type AgentKind,
  type HubEvent,
  toolCallId,
  type ServerFrame,
  type TurnId,
  type World,
} from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { AcpAdapter } from '../src/agents/acp/acp-adapter.js';
import { resolveConfig } from '../src/config.js';
import type { CatalogPort } from '../src/core/hub.js';
import { silentLogger } from '../src/log.js';
import { startHub, type RunningHub } from '../src/start.js';

// ---------------------------------------------------------------------------
// catalog: one test-agent kind per bundled script
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const TEST_AGENT_BIN = require.resolve('@club-agents/test-agent/bin');
const script = (name: string): string =>
  require.resolve(`@club-agents/test-agent/scripts/${name}.json`);

function testKind(name: string): AgentKind {
  return {
    id: asKindId(`test-${name}`),
    name: `Test agent (${name})`,
    version: '0.0.0',
    source: 'builtin',
    launch: {
      type: 'command',
      cmd: process.execPath,
      args: [TEST_AGENT_BIN, '--script', script(name)],
    },
    installed: true,
  };
}

const KINDS = ['demo', 'cancel', 'crash', 'load', 'garbage'].map(testKind);

const catalog: CatalogPort = {
  kinds: () => KINDS,
  refresh: () => Promise.resolve(KINDS),
  get: (id) => KINDS.find((k) => k.id === id),
  prepareLaunch: (id) => {
    const kind = KINDS.find((k) => k.id === id);
    return kind === undefined ? Promise.reject(new Error(`unknown ${id}`)) : Promise.resolve(kind);
  },
};

const offline: typeof fetch = () => Promise.reject(new Error('offline'));

// ---------------------------------------------------------------------------
// ws client that also folds the wire into a World with the shared reducer
// ---------------------------------------------------------------------------

type Frame<T extends ServerFrame['type']> = Extract<ServerFrame, { type: T }>;

interface Client {
  readonly ws: WebSocket;
  readonly events: HubEvent[];
  readonly frames: ServerFrame[];
  world: World;
  snapshotSeq: number | null;
  /** Last seq seen on the wire (snapshot or event); starts at `hello.afterSeq`. */
  lastSeq: number | null;
  /** A contiguity violation seen by the message handler (fails the next wait). */
  error: Error | null;
  hello(afterSeq: number | null): Promise<void>;
  cmd<T>(commandId: string, cmd: Record<string, unknown>): Promise<T>;
  /** Wait until the folded world (and the event list) reach the hub's head. */
  sync(hub: RunningHub): Promise<void>;
  waitFor(predicate: (world: World, events: HubEvent[]) => boolean, what: string): Promise<void>;
  next<T extends ServerFrame['type']>(type: T): Promise<Frame<T>>;
  close(): void;
}

let clients: Client[] = [];

function connect(running: RunningHub): Promise<Client> {
  const base = `http://127.0.0.1:${String(running.port)}`;
  const ws = new WebSocket(`ws://127.0.0.1:${String(running.port)}/ws`, { origin: base });
  const events: HubEvent[] = [];
  const frames: ServerFrame[] = [];
  const waiters: Array<{ type: ServerFrame['type']; resolve: (f: ServerFrame) => void }> = [];
  const acks = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const client: Client = {
    ws,
    events,
    frames,
    world: emptyWorld(),
    snapshotSeq: null,
    lastSeq: null,
    error: null,
    hello: async (afterSeq) => {
      client.lastSeq = afterSeq;
      ws.send(JSON.stringify({ type: 'hello', token: running.token, afterSeq, clientId: 'it' }));
      await client.next('welcome');
    },
    cmd: <T>(commandId: string, cmd: Record<string, unknown>) =>
      new Promise<T>((resolve, reject) => {
        acks.set(commandId, {
          resolve: (v) => {
            resolve(v as T);
          },
          reject,
        });
        ws.send(JSON.stringify({ type: 'cmd', commandId, cmd }));
      }),
    sync: (hub) =>
      client.waitFor(
        () => (client.lastSeq ?? 0) >= hub.hub.headSeq,
        `seq ${String(hub.hub.headSeq)}`,
      ),
    waitFor: async (predicate, what) => {
      const deadline = Date.now() + 15_000;
      while (!predicate(client.world, events)) {
        if (client.error !== null) throw client.error;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
      }
      if (client.error !== null) throw client.error;
    },
    next: <T extends ServerFrame['type']>(type: T) =>
      new Promise<Frame<T>>((resolve) => {
        const i = frames.findIndex((f) => f.type === type);
        if (i >= 0) {
          resolve(frames.splice(i, 1)[0] as Frame<T>);
          return;
        }
        waiters.push({
          type,
          resolve: (f) => {
            resolve(f as Frame<T>);
          },
        });
      }),
    close: () => {
      ws.close();
    },
  };
  ws.on('message', (data) => {
    const frame = JSON.parse((data as Buffer).toString('utf8')) as ServerFrame;
    if (frame.type === 'snapshot') {
      client.world = frame.world;
      client.snapshotSeq = frame.seq;
      client.lastSeq = frame.seq;
    } else if (frame.type === 'events') {
      for (const event of frame.events) {
        // Contiguity is the client's invariant; a gap means resnapshot in the real client.
        if (client.lastSeq !== null && event.seq !== client.lastSeq + 1 && client.error === null) {
          client.error = new Error(
            `gap on the wire: got seq ${String(event.seq)} after ${String(client.lastSeq)}`,
          );
        }
        client.lastSeq = event.seq;
        // Fold only when the world is anchored by a snapshot (delta-only clients just record).
        if (client.snapshotSeq !== null) client.world = reduce(client.world, event);
        events.push(event);
      }
    } else if (frame.type === 'ack' || frame.type === 'err') {
      const pending = frame.commandId === undefined ? undefined : acks.get(frame.commandId);
      if (pending !== undefined && frame.commandId !== undefined) {
        acks.delete(frame.commandId);
        if (frame.type === 'ack') pending.resolve(frame.result);
        else pending.reject(new Error(`${frame.code}: ${frame.message}`));
      }
    }
    const w = waiters.findIndex((x) => x.type === frame.type);
    if (w >= 0) waiters.splice(w, 1)[0]?.resolve(frame);
    else frames.push(frame);
  });
  clients.push(client);
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      resolve(client);
    });
    ws.once('error', reject);
  });
}

// ---------------------------------------------------------------------------
// hub lifecycle
// ---------------------------------------------------------------------------

let dataDir: string;
let cwd: string;
let hubs: RunningHub[] = [];

async function boot(options: { autoResume?: boolean } = {}): Promise<RunningHub> {
  const running = await startHub(
    resolveConfig({
      port: 0,
      dataDir,
      webDist: null,
      logLevel: 'silent',
      autoResume: options.autoResume ?? true,
    }),
    {
      adapters: [new AcpAdapter({ logsDir: join(dataDir, 'logs') })],
      catalog,
      fetch: offline,
      dbPath: join(dataDir, 'hub.db'),
      logger: silentLogger(),
    },
  );
  hubs.push(running);
  return running;
}

async function joined(running: RunningHub, afterSeq: number | null = null): Promise<Client> {
  const client = await connect(running);
  await client.hello(afterSeq);
  if (afterSeq === null) {
    const snapshot = await client.next('snapshot');
    client.world = snapshot.world;
    client.snapshotSeq = snapshot.seq;
  }
  return client;
}

async function spawn(client: Client, kind: string, displayName = 'Pebble'): Promise<AgentId> {
  const { agentId } = await client.cmd<{ agentId: AgentId }>(`spawn-${kind}-${displayName}`, {
    type: 'agent.spawn',
    kindId: `test-${kind}`,
    cwd,
    displayName,
  });
  await client.waitFor((w) => w.agents[agentId]?.status === 'idle', `${agentId} idle`);
  return agentId;
}

const text = (t: string) => [{ type: 'text', text: t }];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'club-agents-it-'));
  cwd = mkdtempSync(join(tmpdir(), 'club-agents-it-cwd-'));
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const running of hubs.splice(0)) await running.close('test');
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  clients = [];
  hubs = [];
});

// ---------------------------------------------------------------------------
// scenarios
// ---------------------------------------------------------------------------

describe('hub + ACP adapter + test-agent over WebSocket', () => {
  it('spawn → prompt → tool_call → permission → approve → end_turn', async () => {
    const running = await boot();
    const client = await joined(running);
    expect(Object.keys(client.world.kinds).sort()).toEqual(KINDS.map((k) => k.id).sort());

    const agentId = await spawn(client, 'demo');
    expect(client.world.agents[agentId]).toMatchObject({
      status: 'idle',
      adapter: 'acp',
      displayName: 'Pebble',
      caps: { prompt: true, cancel: true, loadSession: false },
    });
    expect(client.world.agents[agentId]?.sessionId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);

    const { turnId } = await client.cmd<{ turnId: TurnId }>('p1', {
      type: 'agent.prompt',
      agentId,
      blocks: text('add a greeting'),
    });
    await client.waitFor((w) => w.agents[agentId]?.status === 'awaiting_permission', 'permission');
    const pending = Object.values(client.world.permissions).find((p) => p.state === 'pending');
    expect(pending).toMatchObject({
      agentId,
      turnId,
      toolCallId: `${agentId}:edit-1`,
    });
    expect(pending?.options.map((o) => o.optionId)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once',
      'reject_always',
    ]);
    const edit = client.world.toolCalls[toolCallId(agentId, 'edit-1')];
    expect(edit).toMatchObject({ kind: 'edit', status: 'pending', permissionId: pending?.id });
    const read = client.world.toolCalls[toolCallId(agentId, 'read-1')];
    expect(read).toMatchObject({ kind: 'read', status: 'completed', turnId });

    await client.cmd('ok', {
      type: 'permission.resolve',
      permissionId: pending?.id,
      choice: { type: 'option', optionId: 'allow_once' },
    });
    await client.waitFor((w) => w.turns[turnId]?.endedAt !== null, 'turn end');
    await client.sync(running);

    const agent = client.world.agents[agentId];
    expect(agent?.status).toBe('idle');
    expect(client.world.turns[turnId]?.stopReason).toBe('end_turn');
    expect(client.world.permissions[pending!.id]).toMatchObject({
      state: 'resolved',
      decision: { type: 'selected', optionId: 'allow_once' },
    });
    const messages = (agent?.messageIds ?? []).map((id) => client.world.messages[id]);
    const agentTexts = messages.filter((m) => m?.role === 'agent').map((m) => m?.text);
    expect(agentTexts).toEqual([
      'Sure! Let me have a look at the codebase first.',
      'Thanks, applying the edit.',
      'Done. The greeting now says hello, world and the tests pass.',
    ]);
    expect(messages.filter((m) => m?.role === 'thought')).toHaveLength(1);
    expect(messages.every((m) => m?.complete === true)).toBe(true);
    expect(
      (agent?.toolCallIds ?? []).map((id) => [
        client.world.toolCalls[id]?.acpId,
        client.world.toolCalls[id]?.status,
      ]),
    ).toEqual([
      ['read-1', 'completed'],
      ['edit-1', 'completed'],
      ['exec-1', 'completed'],
    ]);
    expect(agent?.plan).toHaveLength(4);
    expect(agent?.usage).toEqual({ used: 48213, size: 200000 });
    expect(client.world.toolCalls[toolCallId(agentId, 'edit-1')]?.content[0]).toMatchObject({
      type: 'diff',
      path: join(cwd, 'src/index.ts'),
    });

    // The folded wire world equals the hub's world.
    running.hub.flush();
    await client.sync(running);
    expect(client.world).toEqual(running.hub.world);

    // stderr of the agent is in the log ring and in the rotating file.
    const { lines } = await client.cmd<{ lines: string[] }>('logs', {
      type: 'agent.getLogs',
      agentId,
    });
    expect(lines.some((l) => l.includes('session/new'))).toBe(true);
    const logFile = join(dataDir, 'logs', `${agentId}.log`);
    expect(existsSync(logFile)).toBe(true);
    expect(readFileSync(logFile, 'utf8')).toContain('session/prompt');
  });

  it('cancel: mid-stream and while a permission is pending', async () => {
    const running = await boot();
    const client = await joined(running);
    const agentId = await spawn(client, 'cancel');

    const { turnId } = await client.cmd<{ turnId: TurnId }>('p1', {
      type: 'agent.prompt',
      agentId,
      blocks: text('do a long task'),
    });
    await client.waitFor(
      (w) => Object.values(w.messages).some((m) => m.agentId === agentId && m.text.length > 0),
      'first chunk',
    );
    await client.cmd('c1', { type: 'agent.cancel', agentId });
    await client.waitFor((w) => w.turns[turnId]?.endedAt !== null, 'turn end');
    await client.waitFor((w) => w.agents[agentId]?.status === 'idle', 'idle');
    expect(client.world.turns[turnId]?.stopReason).toBe('cancelled');
    const texts = Object.values(client.world.messages).map((m) => m.text);
    expect(texts.join('')).not.toContain('never be sent');
    expect(client.events.map((e) => e.type)).toContain('turn.cancelRequested');

    const { turnId: t2 } = await client.cmd<{ turnId: TurnId }>('p2', {
      type: 'agent.prompt',
      agentId,
      blocks: text('needs permission'),
    });
    await client.waitFor((w) => w.agents[agentId]?.status === 'awaiting_permission', 'permission');
    const pending = Object.values(client.world.permissions).find((p) => p.state === 'pending');
    await client.cmd('c2', { type: 'agent.cancel', agentId });
    await client.waitFor((w) => w.turns[t2]?.endedAt !== null, 'turn 2 end');
    await client.sync(running);
    expect(client.world.permissions[pending!.id]).toMatchObject({
      state: 'resolved',
      decision: { type: 'cancelled', reason: 'turn_cancelled' },
    });
    expect(client.world.turns[t2]?.stopReason).toBe('cancelled');
    expect(client.world.toolCalls[toolCallId(agentId, 'exec-ask')]?.status).toBe('cancelled');
    expect(client.world.agents[agentId]?.status).toBe('idle');
  });

  it('crash → crashed (turn error agent_exited) → revive → idle', async () => {
    const running = await boot();
    const client = await joined(running);
    const agentId = await spawn(client, 'crash');
    const { turnId } = await client.cmd<{ turnId: TurnId }>('p1', {
      type: 'agent.prompt',
      agentId,
      blocks: text('go'),
    });
    await client.waitFor((w) => w.agents[agentId]?.status === 'crashed', 'crashed');
    expect(client.world.turns[turnId]).toMatchObject({
      stopReason: 'error',
      error: 'agent_exited',
    });
    const exited = client.events.find((e) => e.type === 'agent.exited');
    expect(exited?.payload).toEqual({ exitCode: 3, signal: null, intended: false });
    // The scripted tool completed before the crash; the message stream was closed by the exit.
    expect(client.world.toolCalls[toolCallId(agentId, 'boom')]?.status).toBe('completed');
    expect(Object.values(client.world.messages).every((m) => m.complete)).toBe(true);
    await expect(
      client.cmd('p2', { type: 'agent.prompt', agentId, blocks: text('again') }),
    ).rejects.toThrow('invalid_state');

    await client.cmd('rv', { type: 'agent.revive', agentId });
    await client.waitFor((w) => w.agents[agentId]?.status === 'idle', 'revived idle');
    expect(client.world.agents[agentId]?.restartCount).toBe(1);
    expect(client.world.agents[agentId]?.turnIds).toContain(turnId);
    await client.cmd('st', { type: 'agent.stop', agentId });
    await client.waitFor((w) => w.agents[agentId]?.status === 'stopped', 'stopped');
    expect(client.events.filter((e) => e.type === 'agent.exited').at(-1)?.payload).toMatchObject({
      intended: true,
    });
  });

  it('hub restart with a loadSession agent: detached → session/load → idle, no duplicate history', async () => {
    const first = await boot();
    const a = await joined(first);
    const agentId = await spawn(a, 'load');
    const { turnId } = await a.cmd<{ turnId: TurnId }>('p1', {
      type: 'agent.prompt',
      agentId,
      blocks: text('hello'),
    });
    await a.waitFor((w) => w.turns[turnId]?.endedAt !== null, 'turn end');
    await a.waitFor((w) => w.agents[agentId]?.status === 'idle', 'idle');
    first.hub.flush();
    await a.sync(first);
    const before = a.world;
    const sessionId = before.agents[agentId]?.sessionId;
    expect(before.agents[agentId]?.caps.loadSession).toBe(true);
    // The user's prompt + the agent's reply.
    expect(before.agents[agentId]?.messageIds).toHaveLength(2);
    a.close();
    await first.close('restart');
    hubs = [];

    const second = await boot();
    const b = await joined(second);
    await b.waitFor((w) => w.agents[agentId]?.status === 'idle', 'resumed idle');
    const after = b.world.agents[agentId];
    expect(after?.sessionId).toBe(sessionId);
    expect(after?.messageIds).toEqual(before.agents[agentId]?.messageIds);
    expect(after?.toolCallIds).toEqual([]);
    expect(Object.values(b.world.messages).map((m) => m.text)).toEqual([
      'hello',
      'Back after reload.',
    ]);
    expect(after?.turnIds).toEqual([turnId]);
    // The lifecycle crossed restart: detached (on boot) → spawned (resume) → ready.
    const lifecycle = second.hub
      .eventsAfter(before.seq, 500)
      ?.filter((e) => e.agentId === agentId)
      .map((e) => e.type);
    expect(lifecycle).toEqual(['agent.detached', 'agent.spawned', 'agent.ready']);
    // It still answers prompts.
    const { turnId: t2 } = await b.cmd<{ turnId: TurnId }>('p2', {
      type: 'agent.prompt',
      agentId,
      blocks: text('again'),
    });
    await b.waitFor((w) => w.turns[t2]?.stopReason === 'end_turn', 'turn 2');
  });

  it('reconnect: afterSeq within the log → events delta; stale (hole) → snapshot', async () => {
    const running = await boot();
    const a = await joined(running);
    const agentId = await spawn(a, 'demo');
    running.hub.flush();
    await a.sync(running);
    const mid = a.snapshotSeq!;

    const b = await connect(running);
    await b.hello(mid);
    const delta = await b.next('events');
    expect(delta.events[0]?.seq).toBe(mid + 1);
    await b.waitFor(() => b.frames.every((f) => f.type !== 'snapshot'), 'no snapshot');
    expect(b.frames.some((f) => f.type === 'snapshot')).toBe(false);

    // Beyond head → snapshot.
    const c = await connect(running);
    await c.hello(running.hub.headSeq + 100);
    expect((await c.next('snapshot')).seq).toBe(running.hub.headSeq);

    // A hole (agent.remove deletes its events) makes an old afterSeq stale → snapshot.
    await a.cmd('st', { type: 'agent.stop', agentId });
    await a.waitFor((w) => w.agents[agentId]?.status === 'stopped', 'stopped');
    await a.cmd('rm', { type: 'agent.remove', agentId });
    await a.waitFor((w) => w.agents[agentId] === undefined, 'removed');
    const d = await connect(running);
    await d.hello(mid);
    const snapshot = await d.next('snapshot');
    expect(snapshot.world.agents[agentId]).toBeUndefined();
    expect(snapshot.seq).toBe(running.hub.headSeq);
  });

  it('two clients receive identical event streams', async () => {
    const running = await boot();
    const a = await joined(running);
    const b = await joined(running);
    const agentId = await spawn(a, 'garbage');
    const { turnId } = await a.cmd<{ turnId: TurnId }>('p1', {
      type: 'agent.prompt',
      agentId,
      blocks: text('go'),
    });
    await a.waitFor((w) => w.turns[turnId]?.endedAt !== null, 'turn end');
    running.hub.flush();
    await a.sync(running);
    await b.sync(running);
    expect(b.events).toEqual(a.events);
    expect(b.world).toEqual(a.world);
    expect(a.world).toEqual(running.hub.world);
    // Non-JSON stdout lines were tolerated and logged, the turn completed normally.
    expect(Object.values(a.world.messages).map((m) => m.text)).toEqual([
      'go',
      'before garbageafter garbage',
    ]);
    const { lines } = await a.cmd<{ lines: string[] }>('logs', { type: 'agent.getLogs', agentId });
    expect(lines.filter((l) => l.includes('non-JSON line on stdout'))).toHaveLength(2);
  });
});
