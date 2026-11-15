import type { ClientFrame, ServerFrame } from '@club-agents/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createAppStore } from '../state/store.js';
import { agentId } from '../state/testing/worldBuilder.js';
import {
  COMMAND_SLOW_MS,
  COMMAND_TIMEOUT_MS,
  CommandClient,
  CommandError,
  type CommandTransport,
} from './CommandClient.js';

function fakeTransport(open = true) {
  const sent: ClientFrame[] = [];
  const frameListeners = new Set<(f: ServerFrame) => void>();
  const disconnectListeners = new Set<(r: string) => void>();
  const transport: CommandTransport = {
    send: (frame) => {
      if (!open) return false;
      sent.push(frame);
      return true;
    },
    onFrame: (cb) => {
      frameListeners.add(cb);
      return () => frameListeners.delete(cb);
    },
    onDisconnect: (cb) => {
      disconnectListeners.add(cb);
      return () => disconnectListeners.delete(cb);
    },
  };
  return {
    transport,
    sent,
    receive: (frame: ServerFrame) => {
      for (const cb of frameListeners) cb(frame);
    },
    disconnect: () => {
      for (const cb of disconnectListeners) cb('test');
    },
  };
}

function setup(open = true) {
  vi.useFakeTimers();
  const store = createAppStore();
  const t = fakeTransport(open);
  let n = 0;
  const client = new CommandClient(t.transport, {
    store,
    randomUUID: () => `id-${++n}`,
  });
  return { store, client, ...t };
}

describe('CommandClient', () => {
  it('resolves on ack with the validated result and clears pendingCommands', async () => {
    const { client, sent, receive, store } = setup();
    const promise = client.send({
      type: 'agent.prompt',
      agentId: agentId(1),
      blocks: [{ type: 'text', text: 'hi' }],
    });
    expect(sent[0]).toMatchObject({ type: 'cmd', commandId: 'id-1' });
    expect(Object.values(store.getState().ui.pendingCommands)).toHaveLength(1);
    expect(store.getState().ui.pendingCommands['id-1']?.key).toBe(`agent.prompt:${agentId(1)}`);
    receive({
      type: 'ack',
      commandId: 'id-1',
      result: { turnId: 'tn_01ARZ3NDEKTSV4RRFFQ69G5FAV' },
    });
    await expect(promise).resolves.toEqual({ turnId: 'tn_01ARZ3NDEKTSV4RRFFQ69G5FAV' });
    expect(store.getState().ui.pendingCommands).toEqual({});
    vi.useRealTimers();
  });

  it('rejects on err with the hub code', async () => {
    const { client, receive } = setup();
    const promise = client.send({ type: 'agent.cancel', agentId: agentId(1) });
    receive({ type: 'err', commandId: 'id-1', code: 'invalid_state', message: 'no turn' });
    await expect(promise).rejects.toMatchObject({ code: 'invalid_state', message: 'no turn' });
    vi.useRealTimers();
  });

  it('a slow hub warns but keeps the command pending until the ack arrives', async () => {
    const { client, receive, store } = setup();
    const promise = client.send({ type: 'agent.spawn', kindId: 'k' as never, cwd: '/x' });
    let settled = false;
    void promise.then(
      () => (settled = true),
      () => (settled = true),
    );
    vi.advanceTimersByTime(COMMAND_SLOW_MS);
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(store.getState().ui.pendingCommands['id-1']).toBeDefined();
    const toasts = store.getState().ui.toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ level: 'warning', title: 'Still waiting for the hub…' });

    // The late ack (e.g. after an install) still resolves the original promise.
    receive({
      type: 'ack',
      commandId: 'id-1',
      result: { agentId: 'ag_01ARZ3NDEKTSV4RRFFQ69G5FAV' },
    });
    await expect(promise).resolves.toEqual({ agentId: 'ag_01ARZ3NDEKTSV4RRFFQ69G5FAV' });
    expect(store.getState().ui.pendingCommands).toEqual({});
    expect(store.getState().ui.toasts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('gives up with timeout only after the hard limit', async () => {
    const { client } = setup();
    const promise = client.send({ type: 'kinds.refresh' });
    const assertion = expect(promise).rejects.toMatchObject({ code: 'timeout' });
    vi.advanceTimersByTime(COMMAND_TIMEOUT_MS);
    await assertion;
    vi.useRealTimers();
  });

  it('fails every pending command on disconnect', async () => {
    const { client, disconnect, store } = setup();
    const a = client.send({ type: 'kinds.refresh' });
    const b = client.send({ type: 'hub.shutdown' });
    disconnect();
    await expect(a).rejects.toBeInstanceOf(CommandError);
    await expect(b).rejects.toMatchObject({ code: 'disconnected' });
    expect(store.getState().ui.pendingCommands).toEqual({});
    vi.useRealTimers();
  });

  it('rejects immediately when the socket is not open', async () => {
    const { client } = setup(false);
    await expect(client.send({ type: 'kinds.refresh' })).rejects.toMatchObject({
      code: 'not_connected',
    });
    vi.useRealTimers();
  });

  it('rejects a malformed ack result', async () => {
    const { client, receive } = setup();
    const promise = client.send({ type: 'agent.spawn', kindId: 'k' as never, cwd: '/x' });
    receive({ type: 'ack', commandId: 'id-1', result: { agentId: 'bogus' } });
    await expect(promise).rejects.toMatchObject({ code: 'bad_result' });
    vi.useRealTimers();
  });
});
