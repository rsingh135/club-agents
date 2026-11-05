import { describe, expect, it } from 'vitest';

import type { AgentFacts } from '../bridge.js';
import { ISLAND } from '../maps/island.js';

import { dist, type Point } from './geometry.js';
import {
  ARRIVE_PX,
  EMOTE_HOLD_MS,
  EMOTE_MIN_MS,
  EmoteQueue,
  OVERFLOW_JITTER_PX,
  PERMISSION_STANDOFF_PX,
  Scheduler,
  standoffPoint,
} from './Scheduler.js';
import { facts } from './fixtures.js';

const PLAYER: Point = { x: 1200, y: 780 };

/** Drives the scheduler like the game loop would, with a fake clock. */
class Harness {
  readonly scheduler = new Scheduler(ISLAND, { seed: 42 });
  readonly positions = new Map<string, Point>();
  now = 0;
  player: Point = { ...PLAYER };

  tick(list: readonly AgentFacts[], dtMs = 16) {
    this.now += dtMs;
    return this.scheduler.update(
      list,
      this.player,
      this.now,
      (id) => this.positions.get(id) ?? null,
    );
  }

  /** Repeats ticks for `ms`, returning the last decisions. */
  run(list: readonly AgentFacts[], ms: number, dtMs = 100) {
    let out = this.tick(list, dtMs);
    for (let t = dtMs; t < ms; t += dtMs) out = this.tick(list, dtMs);
    return out;
  }
}

const get = <K, V>(m: Map<K, V>, k: K): V => {
  const v = m.get(k);
  if (v === undefined) throw new Error(`missing ${String(k)}`);
  return v;
};

describe('Scheduler zone hysteresis', () => {
  it('an idle agent is placed in a Plaza slot immediately', () => {
    const h = new Harness();
    const d = get(h.tick([facts({ status: 'idle' })]), 'ag_1');
    expect(d.zone).toBe('plaza');
    expect(d.target).toEqual(ISLAND.zones.plaza.slots[0]);
    expect(d.behaviour).toBe('idle');
  });

  it('needs the dominant kind over 4s AND 3s dwell before changing zone', () => {
    const h = new Harness();
    const reading = facts({ activeToolKind: 'read' });
    h.run([reading], 1000);
    expect(get(h.tick([reading]), 'ag_1').zone).toBe('library');
    const enteredAt = h.now;

    const editing = facts({ activeToolKind: 'edit' });
    // 2s of editing: edit dominates (2s vs 1s read) but dwell is < 3s → stay.
    const mid = get(h.run([editing], 2000), 'ag_1');
    expect(mid.zone).toBe('library');
    // Past the dwell: move to the Workshop.
    const late = get(h.run([editing], 1200), 'ag_1');
    expect(h.now - enteredAt).toBeGreaterThanOrEqual(3000);
    expect(late.zone).toBe('workshop');
    expect(late.anim).toBe('hammer');
  });

  it('ignores short tool blips (dominance), so flickering does not move the penguin', () => {
    const h = new Harness();
    const reading = facts({ activeToolKind: 'read' });
    h.run([reading], 5000);
    expect(get(h.tick([reading]), 'ag_1').zone).toBe('library');
    for (let i = 0; i < 20; i++) {
      h.run([facts({ activeToolKind: 'execute' })], 300);
      h.run([reading], 900);
    }
    expect(get(h.tick([reading]), 'ag_1').zone).toBe('library');
  });

  it('keeps its zone while busy with no tool (stay)', () => {
    const h = new Harness();
    h.run([facts({ activeToolKind: 'execute' })], 5000);
    expect(get(h.tick([facts({ activeToolKind: 'execute' })]), 'ag_1').zone).toBe('boiler_room');
    const d = get(h.run([facts({ isTyping: true })], 8000), 'ag_1');
    expect(d.zone).toBe('boiler_room');
    expect(d.anim).toBe('typing');
    expect(d.target).toEqual(ISLAND.zones.boiler_room.slots[0]);
  });

  it('returns to the Plaza once idle (after dwell)', () => {
    const h = new Harness();
    h.run([facts({ activeToolKind: 'read' })], 5000);
    const d = get(h.run([facts({ status: 'idle' })], 3500), 'ag_1');
    expect(d.zone).toBe('plaza');
  });
});

describe('Scheduler bypasses', () => {
  it('awaiting_permission walks beside the player immediately', () => {
    const h = new Harness();
    h.positions.set('ag_1', { x: 1200, y: 600 });
    h.run([facts({ activeToolKind: 'read' })], 200);
    const d = get(
      h.tick([facts({ status: 'awaiting_permission', activeToolKind: 'read' })]),
      'ag_1',
    );
    expect(d.zone).toBe('player');
    expect(d.anim).toBe('wave');
    expect(d.behaviour).toBe('permission');
    if (!d.target) throw new Error('expected a target');
    expect(dist(d.target, h.player)).toBeCloseTo(PERMISSION_STANDOFF_PX, 0);
    // Level with the player (nameplates never cover a body), never stacked.
    expect(d.target.y).toBe(h.player.y);
  });

  it('awaiting_permission from far away goes to a Gate slot instead', () => {
    const h = new Harness();
    h.positions.set('ag_1', { x: 400, y: 300 });
    const d = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    expect(d.zone).toBe('player');
    expect(d.target).toEqual(ISLAND.zones.gate.slots[0]);
  });

  it('a Gate-bound waiting penguin comes on to the player once it is near', () => {
    const h = new Harness();
    // Still out on the boat when it asked: far, so the Gate.
    h.positions.set('ag_1', { x: 1700, y: 1330 });
    const asked = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    expect(asked.target).toEqual(ISLAND.zones.gate.slots[0]);
    // Reached the Gate, a couple of hundred px from the player: walk over.
    h.positions.set('ag_1', ISLAND.zones.gate.slots[0] ?? { x: 0, y: 0 });
    const near = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    if (!near.target) throw new Error('expected a target');
    expect(dist(near.target, h.player)).toBeCloseTo(PERMISSION_STANDOFF_PX, 0);
  });

  it('does not re-target for small player movements', () => {
    const h = new Harness();
    h.positions.set('ag_1', { x: 1200, y: 600 });
    const a = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    h.player = { x: PLAYER.x + 20, y: PLAYER.y };
    const b = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    expect(b.target).toEqual(a.target);
    h.player = { x: PLAYER.x + 200, y: PLAYER.y };
    const c = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    expect(c.target).not.toEqual(a.target);
  });

  it.each(['error', 'crashed'] as const)('%s slumps in place with smoke', (status) => {
    const h = new Harness();
    h.run([facts({ activeToolKind: 'edit' })], 5000);
    const d = get(h.tick([facts({ status })]), 'ag_1');
    expect(d.behaviour).toBe('slumped');
    expect(d.zone).toBe('workshop');
    expect(d.anim).toBe('sit');
    expect(d.emote).toBe('smoke');
  });

  it.each(['stopping', 'stopped'] as const)('%s heads to the Dock at once', (status) => {
    const h = new Harness();
    h.run([facts({ activeToolKind: 'edit' })], 200);
    const d = get(h.tick([facts({ status })]), 'ag_1');
    expect(d.behaviour).toBe('depart');
    expect(d.zone).toBe('dock');
  });

  it('detached ghosts stay where they are', () => {
    const h = new Harness();
    h.run([facts({ activeToolKind: 'read' })], 5000);
    const d = get(h.tick([facts({ status: 'detached' })]), 'ag_1');
    expect(d.behaviour).toBe('ghost');
    expect(d.zone).toBe('library');
  });
});

describe('Scheduler slots', () => {
  it('gives each agent its own slot and overflows with jitter near the centroid', () => {
    const h = new Harness();
    const n = ISLAND.zones.library.slots.length + 2;
    const list = Array.from({ length: n }, (_, i) =>
      facts({ id: `ag_${i}`, seed: i, activeToolKind: 'read' }),
    );
    const d = h.run(list, 1000);
    const targets = [...d.values()].map((x) => x.target);
    const slotted = targets.filter((t) => ISLAND.zones.library.slots.some((s) => s === t));
    expect(new Set(slotted).size).toBe(ISLAND.zones.library.slots.length);
    const overflow = targets.filter((t) => !ISLAND.zones.library.slots.some((s) => s === t));
    expect(overflow).toHaveLength(2);
    for (const t of overflow) {
      if (!t) throw new Error('target');
      expect(dist(t, ISLAND.zones.library.centroid)).toBeLessThanOrEqual(OVERFLOW_JITTER_PX + 1);
    }
  });

  it('frees a slot when the agent leaves the zone or is released', () => {
    const h = new Harness();
    const a = facts({ id: 'a', seed: 1, status: 'idle' });
    const b = facts({ id: 'b', seed: 2, status: 'idle' });
    h.tick([a, b]);
    h.scheduler.release('a');
    const c = facts({ id: 'c', seed: 3, status: 'idle' });
    const d = h.tick([b, c]);
    expect(get(d, 'c').target).toEqual(ISLAND.zones.plaza.slots[0]);
  });

  it('forgets agents that vanish from the facts', () => {
    const h = new Harness();
    h.tick([facts({ id: 'a', status: 'idle' })]);
    h.tick([]);
    expect(h.scheduler.zoneOf('a')).toBeNull();
  });
});

describe('EmoteQueue', () => {
  it('shows one at a time, holds each >= 1.2s, caps the backlog at 3 and coalesces duplicates', () => {
    const q = new EmoteQueue();
    q.push('book', 0);
    q.push('book', 10); // coalesced
    q.push('wrench', 20);
    q.push('wrench', 30); // coalesced
    q.push('terminal', 40);
    q.push('signal', 50);
    q.push('smoke', 60); // overflows: drops the oldest pending (wrench)
    expect(q.pendingCount).toBe(3);
    expect(q.visible(100)).toBe('book');
    expect(q.visible(EMOTE_MIN_MS - 1)).toBe('book');
    expect(q.visible(EMOTE_MIN_MS)).toBe('terminal');
    expect(q.visible(EMOTE_MIN_MS * 2)).toBe('signal');
    expect(q.visible(EMOTE_MIN_MS * 3)).toBe('smoke');
    expect(q.visible(EMOTE_MIN_MS * 3 + EMOTE_HOLD_MS)).toBeNull();
  });

  it('scheduler surfaces the emote for the current zone', () => {
    const h = new Harness();
    const d = get(h.run([facts({ activeToolKind: 'read' })], 1000), 'ag_1');
    expect(d.emote).toBe('book');
    expect(h.scheduler.visibleEmote('ag_1', h.now)).toBe('book');
  });
});

describe('standoffPoint', () => {
  it('lands `standoff` px beside the anchor, on the side `from` approaches', () => {
    expect(standoffPoint({ x: 0, y: 0 }, { x: 100, y: -300 }, 48)).toEqual({ x: 48, y: 0 });
    expect(standoffPoint({ x: 0, y: 0 }, { x: -5, y: 300 }, 48)).toEqual({ x: -48, y: 0 });
    // Straight above / on top: right-hand side, never stacked vertically.
    expect(standoffPoint({ x: 0, y: 0 }, { x: 0, y: -200 }, 48)).toEqual({ x: 48, y: 0 });
    const q = standoffPoint({ x: 0, y: 0 }, { x: 0, y: 0 }, 48);
    expect(dist(q, { x: 0, y: 0 })).toBe(48);
  });
});

describe('Scheduler first sight', () => {
  it('gives a stay-intent agent (error/detached/busy) a Plaza slot when it has no zone yet', () => {
    const h = new Harness();
    const d = h.tick([
      facts({ id: 'x', status: 'crashed' }),
      facts({ id: 'y', status: 'detached' }),
    ]);
    expect(get(d, 'x').zone).toBe('plaza');
    expect(get(d, 'y').zone).toBe('plaza');
    expect(get(d, 'x').target).not.toEqual(get(d, 'y').target);
  });
});

describe('Scheduler first sight (tools)', () => {
  it('uses the current tool kind when there is no history yet', () => {
    const h = new Harness();
    const d = get(h.tick([facts({ activeToolKind: 'execute' })]), 'ag_1');
    expect(d.zone).toBe('boiler_room');
  });
});

describe('Scheduler review regressions', () => {
  it('thinking gaps between tool calls do not flip a reading penguin to the Lookout', () => {
    const h = new Harness();
    const reading = facts({ activeToolKind: 'read' });
    const gap = facts({ isThinking: true });
    h.run([reading], 4000);
    expect(get(h.tick([reading]), 'ag_1').zone).toBe('library');
    for (let cycle = 0; cycle < 10; cycle += 1) {
      for (let t = 0; t < 2000; t += 100)
        expect(get(h.tick([reading], 100), 'ag_1').zone).toBe('library');
      for (let t = 0; t < 1500; t += 100) {
        const d = get(h.tick([gap], 100), 'ag_1');
        expect(d.zone).toBe('library');
      }
    }
    // Sustained thinking still wins the window and reaches the Lookout.
    expect(get(h.run([gap], 6000), 'ag_1').zone).toBe('lookout');
  });

  it('overflow permission penguins far away keep a stable Gate target', () => {
    const h = new Harness();
    const list = Array.from({ length: 8 }, (_, i) =>
      facts({ id: `ag_${i}`, seed: i + 1, status: 'awaiting_permission' }),
    );
    for (const f of list) h.positions.set(f.id, { x: 200, y: 200 });
    const first = h.tick(list);
    const second = h.tick(list);
    const third = h.run(list, 1000);
    for (const f of list) {
      const target = get(first, f.id).target;
      expect(target).not.toBeNull();
      expect(get(second, f.id).target).toEqual(target);
      expect(get(third, f.id).target).toEqual(target);
    }
  });

  it('after approval the penguin stops following the player', () => {
    const h = new Harness();
    h.positions.set('ag_1', { x: 1200, y: 600 });
    const asked = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    expect(asked.target).not.toBeNull();
    const approved = facts({ status: 'busy', isTyping: true });
    const a = get(h.tick([approved]), 'ag_1');
    h.player = { x: PLAYER.x + 300, y: PLAYER.y };
    const b = get(h.run([approved], 2000), 'ag_1');
    expect(b.target).toEqual(a.target);
    expect(b.target).toEqual(asked.target);

    // The next request approaches the player again.
    const again = get(h.tick([facts({ status: 'awaiting_permission' })]), 'ag_1');
    if (!again.target) throw new Error('expected a target');
    expect(dist(again.target, h.player)).toBeCloseTo(PERMISSION_STANDOFF_PX, 0);
  });

  it('alternating tools do not turn a walking penguin around between far zones', () => {
    const h = new Harness();
    const reading = facts({ activeToolKind: 'read' });
    const editing = facts({ activeToolKind: 'edit' });
    h.positions.set('ag_1', { x: 1800, y: 1000 }); // nowhere near the Library
    const d = get(h.tick([reading]), 'ag_1');
    expect(d.zone).toBe('library');
    if (!d.target) throw new Error('expected a target');
    // read/edit alternate every 3.5s: edit dominates now and then, dwell from
    // the decision is long satisfied, but the penguin has not arrived (and the
    // MAX_WALK_MS safety cap is not reached within these 21s).
    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (let t = 0; t < 3500; t += 100)
        expect(get(h.tick([editing], 100), 'ag_1').zone).toBe('library');
      for (let t = 0; t < 3500; t += 100)
        expect(get(h.tick([reading], 100), 'ag_1').zone).toBe('library');
    }
    // Once there, dwell runs from arrival and the next edit stretch may move it.
    h.positions.set('ag_1', { x: d.target.x + ARRIVE_PX / 2, y: d.target.y });
    expect(get(h.run([reading], 3000), 'ag_1').zone).toBe('library');
    expect(get(h.run([editing], 3500), 'ag_1').zone).toBe('workshop');
  });

  it('a clear switch of activity may re-route a walking penguin', () => {
    const h = new Harness();
    h.positions.set('ag_1', { x: 1800, y: 1000 });
    expect(get(h.run([facts({ activeToolKind: 'read' })], 1000), 'ag_1').zone).toBe('library');
    const late = get(h.run([facts({ activeToolKind: 'edit' })], 4000), 'ag_1');
    expect(late.zone).toBe('workshop');
  });

  it('an idle penguin still walking to the Plaza may divert to work', () => {
    const h = new Harness();
    h.positions.set('ag_1', { x: 1800, y: 1000 });
    expect(get(h.tick([facts({ status: 'idle' })]), 'ag_1').zone).toBe('plaza');
    h.run([facts({ status: 'idle' })], 3000);
    expect(get(h.run([facts({ activeToolKind: 'read' })], 3000), 'ag_1').zone).toBe('library');
  });
});
