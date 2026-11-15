import {
  emptyWorld,
  PROTOCOL_VERSION,
  type ClientFrame,
  type ServerFrame,
} from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEventBatcher } from '../state/batching.js';
import { createAppStore } from '../state/store.js';
import { TEST_KIND, agentId, applyInputs, spawnInputs } from '../state/testing/worldBuilder.js';
import { backoffDelay, HubSocket, type WebSocketLike } from './HubSocket.js';

class MockWebSocket implements WebSocketLike {
  static instances: MockWebSocket[] = [];
  readyState = 0;
  sent: ClientFrame[] = [];
  closed: { code: number | undefined; reason: string | undefined } | null = null;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(public readonly url: string) {
    MockWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientFrame);
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
    // The browser fires close asynchronously; mirror that so callers see `closed` first.
    queueMicrotask(() =>
      this.onclose?.(new CloseEvent('close', { code: code ?? 1005, reason: reason ?? '' })),
    );
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  receive(frame: ServerFrame): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code, reason: '' }));
  }
}

// Fake timers are on; the mock fires `close` via queueMicrotask, so a microtask hop suffices.
const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

function makeWorld() {
  return applyInputs(emptyWorld(), [
    { type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } },
    ...spawnInputs(agentId(1), 'Waddles'),
  ]);
}

describe('HubSocket', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function connect(store = createAppStore()) {
    const batcher = createEventBatcher(store, {
      schedule: (cb) => {
        cb();
        return 0;
      },
      cancel: () => undefined,
    });
    const socket = new HubSocket({
      store,
      url: 'ws://test/ws',
      token: 'tok',
      clientId: 'client-1',
      WebSocket: MockWebSocket,
      pingIntervalMs: 0,
      batcher,
      log: () => undefined,
    });
    socket.connect();
    return {
      store,
      socket,
      ws: () => MockWebSocket.instances[MockWebSocket.instances.length - 1]!,
    };
  }

  it('sends hello with afterSeq null, applies the snapshot then events', () => {
    const { store, ws } = connect();
    ws().open();
    expect(ws().sent[0]).toEqual({
      type: 'hello',
      token: 'tok',
      afterSeq: null,
      clientId: 'client-1',
    });
    expect(store.getState().hub.connection.status).toBe('syncing');
    const { world, events } = makeWorld();
    ws().receive({ type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 2 });
    const snapshotWorld = {
      ...(events.length
        ? applyInputs(emptyWorld(), [{ type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } }])
            .world
        : world),
    };
    ws().receive({ type: 'snapshot', seq: 1, world: snapshotWorld });
    expect(store.getState().hub.connection.status).toBe('open');
    expect(store.getState().hub.lastSeq).toBe(1);
    ws().receive({ type: 'events', events: [events[1]!, events[2]!] });
    expect(store.getState().hub.lastSeq).toBe(3);
    expect(store.getState().hub.world.agents[agentId(1)]?.status).toBe('idle');
  });

  it('on a seq gap closes and reconnects asking for a snapshot (afterSeq null)', async () => {
    const { store, ws } = connect();
    const first = ws();
    first.open();
    const { events } = makeWorld();
    first.receive({ type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 0 });
    first.receive({ type: 'snapshot', seq: 0, world: emptyWorld() });
    first.receive({ type: 'events', events: [events[0]!] });
    expect(store.getState().hub.lastSeq).toBe(1);

    first.receive({ type: 'events', events: [events[2]!] }); // seq 3, missing 2
    expect(first.closed?.code).toBe(4000);
    await flush();
    vi.advanceTimersByTime(0);
    const second = ws();
    expect(second).not.toBe(first);
    second.open();
    expect(second.sent[0]).toMatchObject({ type: 'hello', afterSeq: null });
    expect(store.getState().hub.lastSeq).toBe(1); // old world kept until the snapshot lands
  });

  it('resumes with afterSeq = lastSeq and backs off exponentially after drops', () => {
    const { store, ws } = connect();
    const first = ws();
    first.open();
    first.receive({ type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 1 });
    const kindsOnly = applyInputs(emptyWorld(), [
      { type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } },
    ]).world;
    first.receive({ type: 'snapshot', seq: 1, world: kindsOnly });

    first.drop();
    expect(store.getState().hub.connection.status).toBe('reconnecting');
    expect(store.getState().hub.connection.attempt).toBe(1);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(backoffDelay(1) - 1);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(2);

    const second = ws();
    second.open();
    expect(second.sent[0]).toMatchObject({ type: 'hello', afterSeq: 1 });
    second.drop();
    expect(store.getState().hub.connection.attempt).toBe(2);
    vi.advanceTimersByTime(backoffDelay(2) - 1);
    expect(MockWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(3);
    expect(backoffDelay(2)).toBe(backoffDelay(1) * 2);
    expect(backoffDelay(50)).toBe(15_000);
  });

  it('a caught-up welcome opens immediately without a snapshot', () => {
    const { store, ws } = connect();
    const { world } = makeWorld();
    store.getState().hub.applySnapshot(world);
    ws().open();
    expect(ws().sent[0]).toMatchObject({ afterSeq: 3 });
    ws().receive({ type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 3 });
    expect(store.getState().hub.connection.status).toBe('open');
  });

  it('resyncs with a snapshot when the hub identity changed (fresh database)', async () => {
    const { store, ws } = connect();
    const first = ws();
    first.open();
    const { world, events } = makeWorld();
    first.receive({ type: 'welcome', hubId: 'A', protocolVersion: PROTOCOL_VERSION, headSeq: 3 });
    first.receive({ type: 'snapshot', seq: 3, world });
    expect(store.getState().hub.connection.hubId).toBe('A');
    first.drop();
    vi.advanceTimersByTime(backoffDelay(1));

    const second = ws();
    second.open();
    expect(second.sent[0]).toMatchObject({ afterSeq: 3 });
    // Hub B happens to be past seq 3 and would send a delta from its own log.
    second.receive({ type: 'welcome', hubId: 'B', protocolVersion: PROTOCOL_VERSION, headSeq: 9 });
    expect(second.closed?.code).toBe(4000);
    expect(store.getState().hub.connection.status).not.toBe('open');
    const foreign = { ...events[0]!, seq: 4 };
    second.receive({ type: 'events', events: [foreign] });
    expect(store.getState().hub.lastSeq).toBe(3);

    await flush();
    vi.advanceTimersByTime(0);
    const third = ws();
    expect(third).not.toBe(second);
    third.open();
    expect(third.sent[0]).toMatchObject({ type: 'hello', afterSeq: null });
    third.receive({ type: 'welcome', hubId: 'B', protocolVersion: PROTOCOL_VERSION, headSeq: 0 });
    third.receive({ type: 'snapshot', seq: 0, world: emptyWorld() });
    expect(store.getState().hub.connection).toMatchObject({ status: 'open', hubId: 'B' });
    expect(store.getState().hub.world.agents[agentId(1)]).toBeUndefined();
  });

  it('stays syncing when ahead of the hub until the snapshot lands', () => {
    const { store, ws } = connect();
    const { world } = makeWorld();
    store.getState().hub.applySnapshot(world);
    ws().open();
    ws().receive({ type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 1 });
    expect(store.getState().hub.connection.status).toBe('syncing');
    ws().receive({ type: 'snapshot', seq: 0, world: emptyWorld() });
    expect(store.getState().hub.connection.status).toBe('open');
  });

  it('retries immediately once after a resync, then backs off if the hub is gone', async () => {
    const { store, ws } = connect();
    const first = ws();
    first.open();
    first.receive({ type: 'welcome', hubId: 'h', protocolVersion: PROTOCOL_VERSION, headSeq: 0 });
    first.receive({ type: 'snapshot', seq: 0, world: emptyWorld() });
    const { events } = makeWorld();
    first.receive({ type: 'events', events: [events[1]!] }); // gap: seq 2, expected 1
    await flush();
    vi.advanceTimersByTime(0);
    expect(MockWebSocket.instances).toHaveLength(2);

    // The hub went away: the immediate retry fails, and so do the next ones.
    ws().drop();
    expect(store.getState().hub.connection.attempt).toBe(2);
    vi.advanceTimersByTime(0);
    expect(MockWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(backoffDelay(2));
    expect(MockWebSocket.instances).toHaveLength(3);
    ws().drop();
    vi.advanceTimersByTime(backoffDelay(3) - 1);
    expect(MockWebSocket.instances).toHaveLength(3);
    // The snapshot request survives the failed attempts.
    vi.advanceTimersByTime(1);
    ws().open();
    expect(ws().sent[0]).toMatchObject({ afterSeq: null });
  });

  it('stops for good on unauthorized and protocol mismatch', async () => {
    const a = connect();
    a.ws().open();
    a.ws().receive({ type: 'err', code: 'unauthorized', message: 'bad token' });
    a.ws().drop();
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(a.store.getState().hub.connection.status).toBe('unauthorized');

    MockWebSocket.instances = [];
    const b = connect();
    b.ws().open();
    b.ws().receive({
      type: 'welcome',
      hubId: 'h',
      protocolVersion: PROTOCOL_VERSION + 1,
      headSeq: 0,
    });
    await flush();
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(b.store.getState().hub.connection.status).toBe('protocol_mismatch');
  });

  it('fans ack/err frames out to listeners and reports disconnects', () => {
    const { socket, ws } = connect();
    const frames: ServerFrame[] = [];
    const reasons: string[] = [];
    socket.onFrame((f) => frames.push(f));
    socket.onDisconnect((r) => reasons.push(r));
    ws().open();
    ws().receive({ type: 'ack', commandId: 'c1' });
    ws().receive({ type: 'err', commandId: 'c2', code: 'internal', message: 'x' });
    expect(frames).toHaveLength(2);
    ws().drop();
    expect(reasons).toHaveLength(1);
  });
});
