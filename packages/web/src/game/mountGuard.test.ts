import { describe, expect, it, vi } from 'vitest';

import { mountGuarded, MountCancelledError, throwIfCancelled } from './mountGuard.js';

describe('mountGuarded', () => {
  it('destroys the app and removes what the mount added when it throws', async () => {
    const host = document.createElement('div');
    const existing = document.createElement('span');
    host.append(existing);
    const app = { destroy: vi.fn() };
    const boom = new Error('MAX_TEXTURE_SIZE exceeded');
    await expect(
      mountGuarded(host, app, () => {
        host.append(document.createElement('canvas'), document.createElement('div'));
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(app.destroy).toHaveBeenCalledWith(true, { children: true });
    expect(Array.from(host.children)).toEqual([existing]);
  });

  it('cleans up a mount cancelled while it awaited assets', async () => {
    const host = document.createElement('div');
    const app = { destroy: vi.fn() };
    const abort = new AbortController();
    const pending = mountGuarded(host, app, async () => {
      host.append(document.createElement('canvas'));
      await Promise.resolve();
      throwIfCancelled(abort.signal);
      return 'game';
    });
    abort.abort();
    await expect(pending).rejects.toBeInstanceOf(MountCancelledError);
    expect(app.destroy).toHaveBeenCalledTimes(1);
    expect(host.children).toHaveLength(0);
  });

  it('leaves a successful mount alone', async () => {
    const host = document.createElement('div');
    const app = { destroy: vi.fn() };
    const result = await mountGuarded(host, app, () => {
      host.append(document.createElement('canvas'));
      return 42;
    });
    expect(result).toBe(42);
    expect(app.destroy).not.toHaveBeenCalled();
    expect(host.children).toHaveLength(1);
  });
});
