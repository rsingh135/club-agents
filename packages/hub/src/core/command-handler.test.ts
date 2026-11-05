import type { HubCommand, JsonValue } from '@club-agents/protocol';
import { describe, expect, it, vi } from 'vitest';

import { HubError } from '../errors.js';
import { HubDatabase } from '../persistence/sqlite.js';
import { CommandHandler, type CommandOutcome } from './command-handler.js';

const refresh: HubCommand = { type: 'kinds.refresh' };
const shutdown: HubCommand = { type: 'hub.shutdown' };

function setup(executor: (cmd: HubCommand) => Promise<JsonValue>, lruSize = 1000) {
  const db = HubDatabase.open(':memory:');
  const exec = vi.fn(executor);
  // Fully serialised executor (the whole body inside ctx.serial, entered synchronously).
  const handler = new CommandHandler(db, (cmd, ctx) => ctx.serial(() => exec(cmd)), {
    lruSize,
    now: () => 1,
  });
  return { db, exec, handler };
}

describe('CommandHandler', () => {
  it('acks with the executor result and persists the outcome', async () => {
    const { db, exec, handler } = setup(() => Promise.resolve({ count: 3 }));
    const outcome = await handler.handle('c1', refresh);
    expect(outcome).toEqual({ type: 'ack', result: { count: 3 } });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(db.getCommand('c1')?.result).toEqual(outcome);
  });

  it('replays a duplicate commandId from the LRU without re-executing', async () => {
    const { exec, handler } = setup(() => Promise.resolve({ count: 1 }));
    await handler.handle('c1', refresh);
    await expect(handler.handle('c1', shutdown)).resolves.toEqual({
      type: 'ack',
      result: { count: 1 },
    });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('replays from the commands table after the LRU evicted it (and across handler instances)', async () => {
    const { db, exec, handler } = setup(() => Promise.resolve({}), 1);
    await handler.handle('c1', refresh);
    await handler.handle('c2', refresh);
    expect(await handler.handle('c1', refresh)).toEqual({ type: 'ack', result: {} });
    expect(exec).toHaveBeenCalledTimes(2);
    const other = new CommandHandler(db, () => Promise.reject(new Error('must not run')));
    expect(await other.handle('c2', refresh)).toEqual({ type: 'ack', result: {} });
  });

  it('shares the in-flight promise between concurrent duplicates', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { exec, handler } = setup(() => gate.then(() => ({})));
    const a = handler.handle('c1', refresh);
    const b = handler.handle('c1', refresh);
    release();
    expect(await Promise.all([a, b])).toEqual([
      { type: 'ack', result: {} },
      { type: 'ack', result: {} },
    ]);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed commands with bad_command without touching the executor', async () => {
    const { exec, handler } = setup(() => Promise.resolve({}));
    const outcome = await handler.handle('c1', {
      type: 'agent.prompt',
      agentId: 'nope',
      blocks: [],
    });
    expect(outcome.type).toBe('err');
    expect((outcome as Extract<CommandOutcome, { type: 'err' }>).code).toBe('bad_command');
    expect(exec).not.toHaveBeenCalled();
    expect(await handler.handle('c1', refresh)).toEqual(outcome);
  });

  it('maps HubError to its code and anything else to internal', async () => {
    const { handler } = setup((cmd) =>
      cmd.type === 'kinds.refresh'
        ? Promise.reject(new HubError('unknown_agent', 'who?'))
        : Promise.reject(new TypeError('kaboom')),
    );
    expect(await handler.handle('c1', refresh)).toEqual({
      type: 'err',
      code: 'unknown_agent',
      message: 'who?',
    });
    expect(await handler.handle('c2', shutdown)).toEqual({
      type: 'err',
      code: 'internal',
      message: 'kaboom',
    });
    expect(
      await handler.handle('c3', {
        type: 'agent.cancel',
        agentId: 'ag_00000000000000000000000001',
      }),
    ).toMatchObject({
      type: 'err',
      code: 'internal',
    });
  });

  it('executes commands strictly one after another, in arrival order', async () => {
    const order: string[] = [];
    const { handler } = setup(async (cmd) => {
      order.push(`start:${cmd.type}`);
      await new Promise((r) => setTimeout(r, cmd.type === 'kinds.refresh' ? 20 : 0));
      order.push(`end:${cmd.type}`);
      return {};
    });
    await Promise.all([handler.handle('c1', refresh), handler.handle('c2', shutdown)]);
    expect(order).toEqual([
      'start:kinds.refresh',
      'end:kinds.refresh',
      'start:hub.shutdown',
      'end:hub.shutdown',
    ]);
  });

  it('work outside ctx.serial does not block other commands; serial tails stay ordered', async () => {
    const db = HubDatabase.open(':memory:');
    const order: string[] = [];
    let releaseSlow: () => void = () => undefined;
    const slowIo = new Promise<void>((r) => {
      releaseSlow = r;
    });
    const handler = new CommandHandler(db, async (cmd, ctx) => {
      if (cmd.type === 'kinds.refresh') {
        // e.g. a download / registry fetch / adapter request that never ends quickly
        await slowIo;
        return ctx.serial(() => {
          order.push('refresh:commit');
          return {};
        });
      }
      return ctx.serial(() => {
        order.push(`${cmd.type}:commit`);
        return {};
      });
    });
    const slow = handler.handle('c1', refresh);
    // The stuck command does not hold up the next one.
    expect(await handler.handle('c2', shutdown)).toEqual({ type: 'ack', result: {} });
    expect(order).toEqual(['hub.shutdown:commit']);
    releaseSlow();
    expect(await slow).toEqual({ type: 'ack', result: {} });
    expect(order).toEqual(['hub.shutdown:commit', 'refresh:commit']);
  });

  it('a failing command does not block the queue', async () => {
    const { handler } = setup((cmd) =>
      cmd.type === 'kinds.refresh' ? Promise.reject(new Error('x')) : Promise.resolve({ ok: true }),
    );
    await handler.handle('c1', refresh);
    expect(await handler.handle('c2', shutdown)).toEqual({ type: 'ack', result: { ok: true } });
  });
});
