import { emptyWorld, type HubEvent, type ServerFrame } from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HubPort } from '../core/hub.js';
import { silentLogger } from '../log.js';
import { ClientSession, tokenMatches } from './session.js';
import { CLOSE_HELLO_TIMEOUT, CLOSE_UNAUTHORIZED, type SocketTransport } from './ws.js';

// ---------------------------------------------------------------------------
// Unit: ClientSession against a fake transport / hub port
// ---------------------------------------------------------------------------

function fakeEvent(seq: number): HubEvent {
  return { seq, ts: seq, type: 'hub.stopping', payload: {} };
}

function fakeHub(
  head: number,
  retainedFrom = 1,
): HubPort & { listeners: Set<(e: readonly HubEvent[]) => void>; executed: unknown[] } {
  const listeners = new Set<(e: readonly HubEvent[]) => void>();
  const executed: unknown[] = [];
  return {
    hubId: 'hub-1',
    headSeq: head,
    world: { ...emptyWorld(), seq: head },
    listeners,
    executed,
    eventsAfter(afterSeq, limit) {
      if (afterSeq + 1 < retainedFrom || afterSeq >= head) return afterSeq === head ? [] : null;
      const out: HubEvent[] = [];
      for (let s = afterSeq + 1; s <= head && out.length < limit; s += 1) out.push(fakeEvent(s));
      return out;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    execute(commandId, cmd) {
      executed.push({ commandId, cmd });
      return Promise.resolve(
        commandId === 'bad'
          ? { type: 'err', code: 'unknown_agent', message: 'nope' }
          : { type: 'ack', result: { ok: true } },
      );
    },
  };
}

function fakeTransport(): SocketTransport & {
  frames: ServerFrame[];
  closed: { code: number; reason: string } | null;
} {
  const t = {
    remote: 'test',
    origin: undefined,
    frames: [] as ServerFrame[],
    closed: null as { code: number; reason: string } | null,
    isOpen: true,
    send(frame: ServerFrame) {
      t.frames.push(frame);
    },
    close(code: number, reason: string) {
      t.closed = { code, reason };
      t.isOpen = false;
    },
  };
  return t;
}

const hello = (token: string, afterSeq: number | null): string =>
  JSON.stringify({ type: 'hello', token, afterSeq, clientId: 'c1' });

describe('ClientSession (unit)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tokenMatches is exact', () => {
    expect(tokenMatches('abc', 'abc')).toBe(true);
    expect(tokenMatches('abc', 'abd')).toBe(false);
    expect(tokenMatches('abc', 'ab')).toBe(false);
  });

  it('closes unauthenticated sockets after the auth window', () => {
    const t = fakeTransport();
    new ClientSession(t, fakeHub(0), { token: 'tok', logger: silentLogger(), authTimeoutMs: 5000 });
    vi.advanceTimersByTime(4999);
    expect(t.closed).toBeNull();
    vi.advanceTimersByTime(1);
    // A timeout is not a refusal: no `unauthorized`, which would stop the client retrying.
    expect(t.closed).toEqual({ code: CLOSE_HELLO_TIMEOUT, reason: 'hello timeout' });
    expect(t.frames).toEqual([]);
  });

  it('rejects a wrong token and non-hello first frames', () => {
    const t = fakeTransport();
    new ClientSession(t, fakeHub(0), { token: 'tok', logger: silentLogger() }).onMessage(
      hello('nope', null),
    );
    expect(t.frames).toEqual([{ type: 'err', code: 'unauthorized', message: 'bad token' }]);
    expect(t.closed?.code).toBe(CLOSE_UNAUTHORIZED);

    const t2 = fakeTransport();
    new ClientSession(t2, fakeHub(0), { token: 'tok', logger: silentLogger() }).onMessage(
      JSON.stringify({ type: 'ping' }),
    );
    expect(t2.frames[0]).toMatchObject({ type: 'err', code: 'unauthorized' });
    expect(t2.closed).not.toBeNull();

    const t3 = fakeTransport();
    new ClientSession(t3, fakeHub(0), { token: 'tok', logger: silentLogger() }).onMessage(
      '{not json',
    );
    expect(t3.frames[0]).toMatchObject({ type: 'err', code: 'bad_frame' });
  });

  it('welcome carries the default cwd when configured', () => {
    const t = fakeTransport();
    new ClientSession(t, fakeHub(0), {
      token: 'tok',
      logger: silentLogger(),
      defaultCwd: '/srv/project',
    }).onMessage(hello('tok', null));
    expect(t.frames[0]).toMatchObject({ type: 'welcome', defaultCwd: '/srv/project' });
  });

  it('afterSeq null → welcome + snapshot, then live events, ping/pong, cmd ack/err', async () => {
    const hub = fakeHub(3);
    const t = fakeTransport();
    const session = new ClientSession(t, hub, { token: 'tok', logger: silentLogger() });
    session.onMessage(hello('tok', null));
    expect(t.frames.map((f) => f.type)).toEqual(['welcome', 'snapshot']);
    expect(t.frames[0]).toEqual({
      type: 'welcome',
      hubId: 'hub-1',
      protocolVersion: 1,
      headSeq: 3,
    });
    expect(hub.listeners.size).toBe(1);
    // Live events at or below the snapshot seq are skipped.
    for (const l of hub.listeners) l([fakeEvent(3), fakeEvent(4)]);
    expect(t.frames[2]).toEqual({ type: 'events', events: [fakeEvent(4)] });

    session.onMessage(JSON.stringify({ type: 'ping' }));
    expect(t.frames[3]).toEqual({ type: 'pong' });

    session.onMessage(
      JSON.stringify({ type: 'cmd', commandId: 'c1', cmd: { type: 'kinds.refresh' } }),
    );
    session.onMessage(
      JSON.stringify({ type: 'cmd', commandId: 'bad', cmd: { type: 'hub.shutdown' } }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(t.frames.slice(4)).toEqual([
      { type: 'ack', commandId: 'c1', result: { ok: true } },
      { type: 'err', commandId: 'bad', code: 'unknown_agent', message: 'nope' },
    ]);
    // Malformed command inside a valid envelope is a bad frame (never reaches the hub).
    session.onMessage(
      JSON.stringify({ type: 'cmd', commandId: 'c2', cmd: { type: 'agent.cancel' } }),
    );
    expect(t.frames.at(-1)).toMatchObject({ type: 'err', code: 'bad_frame' });
    expect(hub.executed).toHaveLength(2);
    session.onClose();
    expect(hub.listeners.size).toBe(0);
  });

  it('afterSeq within the window → events delta chunked by eventsPerFrame; stale → snapshot', () => {
    const hub = fakeHub(1203, 100);
    const t = fakeTransport();
    new ClientSession(t, hub, {
      token: 'tok',
      logger: silentLogger(),
      eventsPerFrame: 500,
    }).onMessage(hello('tok', 200));
    const types = t.frames.map((f) => f.type);
    expect(types).toEqual(['welcome', 'events', 'events', 'events']);
    const sizes = t.frames
      .filter((f) => f.type === 'events')
      .map((f) => (f as { events: HubEvent[] }).events.length);
    expect(sizes).toEqual([500, 500, 3]);
    const all = t.frames.flatMap((f) => (f.type === 'events' ? f.events.map((e) => e.seq) : []));
    expect(all[0]).toBe(201);
    expect(all.at(-1)).toBe(1203);

    const t2 = fakeTransport();
    new ClientSession(t2, hub, { token: 'tok', logger: silentLogger() }).onMessage(
      hello('tok', 50),
    );
    expect(t2.frames.map((f) => f.type)).toEqual(['welcome', 'snapshot']);

    const t3 = fakeTransport();
    new ClientSession(t3, hub, { token: 'tok', logger: silentLogger() }).onMessage(
      hello('tok', 1203),
    );
    expect(t3.frames.map((f) => f.type)).toEqual(['welcome']);

    const t4 = fakeTransport();
    new ClientSession(t4, hub, { token: 'tok', logger: silentLogger() }).onMessage(
      hello('tok', 5000),
    );
    expect(t4.frames.map((f) => f.type)).toEqual(['welcome', 'snapshot']);
  });
});
