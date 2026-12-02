/**
 * Integration: `startHub` with an in-memory database and the `InMemoryAdapter`,
 * exercised over real HTTP + WebSocket on an ephemeral port (token, Origin,
 * Host, afterSeq catch-up, commands, live events, remove → snapshot).
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asKindId, type ServerFrame } from '@club-agents/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { InMemoryAdapter } from './agents/testing.js';
import { resolveConfig } from './config.js';
import { silentLogger } from './log.js';
import { CLOSE_HELLO_TIMEOUT, CLOSE_UNAUTHORIZED } from './server/ws.js';
import { startHub, type RunningHub } from './start.js';

const hello = (token: string, afterSeq: number | null): string =>
  JSON.stringify({ type: 'hello', token, afterSeq, clientId: 'c1' });

interface Client {
  ws: WebSocket;
  frames: ServerFrame[];
  next(type?: ServerFrame['type']): Promise<ServerFrame>;
  closed: Promise<{ code: number; reason: string }>;
}

function connect(url: string, options: { origin?: string | null } = {}): Promise<Client> {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? new URL(url).origin : options.origin;
  const ws = new WebSocket(`${url.replace('http', 'ws')}/ws`, {
    headers,
    ...(origin !== null && { origin }),
  });
  const frames: ServerFrame[] = [];
  const waiters: Array<{
    type: ServerFrame['type'] | undefined;
    resolve: (f: ServerFrame) => void;
  }> = [];
  ws.on('message', (data) => {
    const frame = JSON.parse((data as Buffer).toString('utf8')) as ServerFrame;
    const i = waiters.findIndex((w) => w.type === undefined || w.type === frame.type);
    if (i >= 0) waiters.splice(i, 1)[0]?.resolve(frame);
    else frames.push(frame);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on('close', (code, reason) => {
      resolve({ code, reason: reason.toString() });
    });
  });
  const client: Client = {
    ws,
    frames,
    closed,
    next: (type) =>
      new Promise((resolve) => {
        const existing = frames.findIndex((f) => type === undefined || f.type === type);
        if (existing >= 0) {
          resolve(frames.splice(existing, 1)[0]!);
          return;
        }
        waiters.push({ type, resolve });
      }),
  };
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      resolve(client);
    });
    ws.once('unexpected-response', (_req, res) => {
      reject(new Error(`upgrade refused: ${String(res.statusCode)}`));
    });
    ws.once('error', reject);
  });
}

function httpGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers, setHost: false },
      (res) => {
        let body = '';
        res.on('data', (c: Buffer) => {
          body += c.toString();
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('hub over real HTTP + WebSocket', () => {
  let dataDir: string;
  let running: RunningHub;
  let adapter: InMemoryAdapter;
  const offline: typeof fetch = () => Promise.reject(new Error('offline'));

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'club-agents-hub-'));
    adapter = new InMemoryAdapter();
    running = await startHub(
      resolveConfig({ port: 0, dataDir, webDist: null, logLevel: 'silent' }),
      {
        adapters: [adapter],
        fetch: offline,
        dbPath: ':memory:',
        logger: silentLogger(),
        authTimeoutMs: 300,
      },
    );
  });

  afterAll(async () => {
    await running.close('test');
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = (): string => `http://127.0.0.1:${running.port}`;

  it('prints a URL with the token fragment and writes <dataDir>/run/<port>.token 0600', () => {
    expect(running.url).toBe(`${base()}/#t=${running.token}`);
    expect(running.token).toMatch(/^[0-9a-f]{64}$/);
    const file = join(dataDir, 'run', `${running.port}.token`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dataDir, 'run')).mode & 0o777).toBe(0o700);
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });

  it('serves /healthz with a CSP-free JSON body and the placeholder page with CSP', async () => {
    const health = await httpGet(running.port, '/healthz', { host: `127.0.0.1:${running.port}` });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toMatchObject({ ok: true, hubId: running.hub.hubId });
    const page = await httpGet(running.port, '/', { host: `127.0.0.1:${running.port}` });
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain(
      `connect-src 'self' ws://127.0.0.1:${running.port}`,
    );
    expect(page.body).toContain('Club Agents hub is running');
  });

  it('rejects requests and upgrades with a foreign Host header (DNS rebinding) → 403', async () => {
    const res = await httpGet(running.port, '/', { host: 'evil.com' });
    expect(res.status).toBe(403);
    const viaLocalhost = await httpGet(running.port, '/healthz', {
      host: `localhost:${running.port}`,
    });
    expect(viaLocalhost.status).toBe(403);
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${running.port}/ws`, {
          headers: { host: 'evil.com' },
        });
        ws.once('open', () => {
          resolve('open');
        });
        ws.once('unexpected-response', (_r, res) => {
          reject(new Error(String(res.statusCode)));
        });
        ws.once('error', reject);
      }),
    ).rejects.toThrow('403');
  });

  it('rejects a wrong Origin (403) and admits a missing Origin (token still required)', async () => {
    await expect(
      connect(base(), { origin: 'http://localhost:' + String(running.port) }),
    ).rejects.toThrow('403');
    await expect(connect(base(), { origin: 'https://evil.example' })).rejects.toThrow('403');
    const client = await connect(base(), { origin: null });
    client.ws.send(hello('wrong-token', null));
    expect(await client.next('err')).toMatchObject({ code: 'unauthorized' });
    expect((await client.closed).code).toBe(CLOSE_UNAUTHORIZED);
  });

  it('closes a socket that never says hello within the auth window', async () => {
    const client = await connect(base());
    const closed = await client.closed;
    expect(closed.code).toBe(CLOSE_HELLO_TIMEOUT);
  });

  it('full handshake: snapshot, commands, live events; a second client resumes with afterSeq', async () => {
    const a = await connect(base());
    a.ws.send(hello(running.token, null));
    const welcome = await a.next('welcome');
    expect(welcome).toMatchObject({
      type: 'welcome',
      hubId: running.hub.hubId,
      protocolVersion: 1,
    });
    const snapshot = (await a.next('snapshot')) as Extract<ServerFrame, { type: 'snapshot' }>;
    expect(snapshot.world.kinds[asKindId('test-agent')]).toBeDefined();
    expect(snapshot.seq).toBe(running.hub.headSeq);

    a.ws.send(
      JSON.stringify({
        type: 'cmd',
        commandId: 'spawn-1',
        cmd: {
          type: 'agent.spawn',
          kindId: 'test-agent',
          cwd: process.cwd(),
          displayName: 'Pebble',
        },
      }),
    );
    const ack = (await a.next('ack')) as Extract<ServerFrame, { type: 'ack' }>;
    expect(ack.commandId).toBe('spawn-1');
    const agentId = (ack.result as { agentId: string }).agentId;
    // Duplicate command id replays the same ack.
    a.ws.send(
      JSON.stringify({
        type: 'cmd',
        commandId: 'spawn-1',
        cmd: { type: 'agent.spawn', kindId: 'test-agent', cwd: process.cwd() },
      }),
    );
    expect(await a.next('ack')).toEqual(ack);
    expect(Object.keys(running.hub.world.agents)).toEqual([agentId]);

    // Live events arrive contiguously after the snapshot.
    const liveSeqs: number[] = [];
    const deadline = Date.now() + 2000;
    while (liveSeqs.at(-1) !== running.hub.headSeq && Date.now() < deadline) {
      const frame = (await a.next('events')) as Extract<ServerFrame, { type: 'events' }>;
      liveSeqs.push(...frame.events.map((e) => e.seq));
    }
    expect(liveSeqs[0]).toBe(snapshot.seq + 1);
    expect(liveSeqs).toEqual(liveSeqs.map((_, i) => snapshot.seq + 1 + i));

    // Unknown agent → err with the wire code.
    a.ws.send(
      JSON.stringify({
        type: 'cmd',
        commandId: 'x1',
        cmd: { type: 'agent.cancel', agentId: 'ag_00000000000000000000000001' },
      }),
    );
    expect(await a.next('err')).toMatchObject({ commandId: 'x1', code: 'unknown_agent' });
    a.ws.send(
      JSON.stringify({ type: 'cmd', commandId: 'x2', cmd: { type: 'agent.cancel', agentId } }),
    );
    expect(await a.next('err')).toMatchObject({ commandId: 'x2', code: 'invalid_state' });

    // Second client resumes from the snapshot seq: delta, no snapshot.
    const b = await connect(base());
    b.ws.send(hello(running.token, snapshot.seq));
    await b.next('welcome');
    const delta = (await b.next('events')) as Extract<ServerFrame, { type: 'events' }>;
    expect(delta.events[0]?.seq).toBe(snapshot.seq + 1);
    expect(b.frames.some((f) => f.type === 'snapshot')).toBe(false);

    // Third client with a seq that is too old (0, never persisted beyond hub.started... actually retained) gets a delta from 1.
    const c = await connect(base());
    c.ws.send(hello(running.token, 0));
    await c.next('welcome');
    const first = await c.next();
    expect(first.type).toBe('events');
    expect((first as Extract<ServerFrame, { type: 'events' }>).events[0]?.seq).toBe(1);

    // Prompt → the fake handle receives it; stop → agent stopped; remove → hole in the log → late joiner gets a snapshot.
    a.ws.send(
      JSON.stringify({
        type: 'cmd',
        commandId: 'p1',
        cmd: { type: 'agent.prompt', agentId, blocks: [{ type: 'text', text: 'hi' }] },
      }),
    );
    expect(await a.next('ack')).toMatchObject({ commandId: 'p1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.latest().prompts).toHaveLength(1);
    adapter.latest().endTurn('end_turn');
    a.ws.send(
      JSON.stringify({ type: 'cmd', commandId: 's1', cmd: { type: 'agent.stop', agentId } }),
    );
    expect(await a.next('ack')).toMatchObject({ commandId: 's1' });
    await new Promise((r) => setTimeout(r, 50));
    expect(running.hub.world.agents[agentId as never]?.status).toBe('stopped');
    a.ws.send(
      JSON.stringify({ type: 'cmd', commandId: 'r1', cmd: { type: 'agent.remove', agentId } }),
    );
    expect(await a.next('ack')).toMatchObject({ commandId: 'r1' });
    expect(running.hub.world.agents[agentId as never]).toBeUndefined();

    const d = await connect(base());
    d.ws.send(hello(running.token, snapshot.seq));
    await d.next('welcome');
    expect((await d.next()).type).toBe('snapshot');

    for (const client of [a, b, c, d]) client.ws.close();
  });
});
