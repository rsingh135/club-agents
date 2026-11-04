import { emptyWorld, sequenceEvent, type HubEvent } from '@club-agents/protocol';
import { describe, expect, it, vi } from 'vitest';

import { TEST_KIND, agentId, spawnInputs } from '../state/testing/worldBuilder.js';
import { createEventBatcher } from './batching.js';
import { createAppStore } from './store.js';

function events(count: number): HubEvent[] {
  const inputs = [
    { type: 'kinds.replaced' as const, payload: { kinds: [TEST_KIND] } },
    ...spawnInputs(agentId(1), 'Waddles'),
  ];
  const out: HubEvent[] = [];
  for (let i = 0; i < count; i += 1) {
    const input = inputs[i % inputs.length];
    if (!input) throw new Error('unreachable');
    out.push(sequenceEvent(input, i + 1, 1000 + i));
  }
  return out;
}

describe('createEventBatcher', () => {
  it('applies N queued events with a single store set()', () => {
    const store = createAppStore();
    // Slices call the closure `set`, so observe commits through a subscriber.
    const setSpy = vi.fn();
    store.subscribe(setSpy);
    let scheduled: (() => void) | null = null;
    const batcher = createEventBatcher(store, {
      schedule: (cb) => {
        scheduled = cb;
        return 1;
      },
      cancel: () => undefined,
    });

    const batch = events(50);
    batcher.push(batch.slice(0, 20));
    batcher.push(batch.slice(20));
    expect(batcher.size()).toBe(50);
    expect(setSpy).not.toHaveBeenCalled();

    expect(scheduled).not.toBeNull();
    (scheduled as unknown as () => void)();

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(store.getState().hub.world.seq).toBe(50);
    expect(store.getState().hub.lastSeq).toBe(50);
    expect(batcher.size()).toBe(0);
  });

  it('reports a seq gap and keeps what was applied before it', () => {
    const store = createAppStore();
    const onGap = vi.fn();
    const batcher = createEventBatcher(store, {
      schedule: () => 1,
      cancel: () => undefined,
      onGap,
    });
    const batch = events(5);
    batcher.push([batch[0]!, batch[1]!, batch[3]!]);
    batcher.flush();
    expect(store.getState().hub.world.seq).toBe(2);
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap.mock.calls[0]?.[0]).toMatchObject({ expected: 3, actual: 4 });
  });

  it('clear() drops queued events and cancels the frame', () => {
    const store = createAppStore();
    const cancel = vi.fn();
    const batcher = createEventBatcher(store, { schedule: () => 'h', cancel });
    batcher.push(events(3));
    batcher.clear();
    expect(cancel).toHaveBeenCalledWith('h');
    batcher.flush();
    expect(store.getState().hub.world).toEqual({ ...emptyWorld(), seq: 0 });
  });
});
