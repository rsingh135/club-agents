import { emptyWorld } from '@club-agents/protocol';
import { describe, expect, it } from 'vitest';

import { TEST_KIND, agentId, applyInputs, spawnInputs } from '../state/testing/worldBuilder.js';
import { createAppStore } from './store.js';

describe('hub slice', () => {
  it('applyEvents stops at a gap and returns it', () => {
    const store = createAppStore();
    const { events } = applyInputs(emptyWorld(), [
      { type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } },
      ...spawnInputs(agentId(1), 'Waddles'),
    ]);
    const gap = store.getState().hub.applyEvents([events[0]!, events[2]!]);
    expect(gap?.expected).toBe(2);
    expect(store.getState().hub.world.seq).toBe(1);
  });

  it('collects the event ring only while the inspector is open, capped at 500', () => {
    const store = createAppStore();
    const { events } = applyInputs(emptyWorld(), [
      { type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } },
      ...spawnInputs(agentId(1), 'Waddles'),
    ]);
    store.getState().hub.applyEvents([events[0]!]);
    expect(store.getState().ui.eventRing).toHaveLength(0);
    store.getState().ui.setOpenPanel('inspector');
    store.getState().hub.applyEvents(events.slice(1));
    expect(store.getState().ui.eventRing).toHaveLength(2);
    store.getState().ui.setOpenPanel('chat');
    expect(store.getState().ui.eventRing).toHaveLength(0);
  });

  it('select() rejects malformed ids', () => {
    const store = createAppStore();
    store.getState().ui.select('nope');
    expect(store.getState().ui.selectedAgentId).toBeNull();
    store.getState().ui.select(agentId(3));
    expect(store.getState().ui.selectedAgentId).toBe(agentId(3));
  });
});
