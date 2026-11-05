import { describe, expect, it } from 'vitest';

import type { AgentStatus, ToolKind } from '../bridge.js';

import { facts } from './fixtures.js';
import {
  deriveIntent,
  dominantToolKind,
  IDLE_SIT_AFTER_MS,
  pruneSamples,
  type ToolSample,
} from './semantics.js';

describe('dominantToolKind', () => {
  it('weights kinds by time, not sample count', () => {
    const samples: ToolSample[] = [
      { kind: 'read', t: 0 },
      { kind: 'edit', t: 100 },
      { kind: 'read', t: 200 },
      { kind: 'edit', t: 300 },
    ];
    // edit holds from 300 → 4000, read only 200ms total.
    expect(dominantToolKind(samples, 4000)).toBe('edit');
  });

  it('lets "no tool" (null) win so brief blips do not move penguins', () => {
    const samples: ToolSample[] = [
      { kind: null, t: 0 },
      { kind: 'read', t: 3500 },
    ];
    expect(dominantToolKind(samples, 4000)).toBeNull();
    expect(dominantToolKind(samples, 8000)).toBe('read');
  });

  it('ignores time outside the window', () => {
    const samples: ToolSample[] = [
      { kind: 'execute', t: 0 },
      { kind: 'fetch', t: 10_000 },
    ];
    expect(dominantToolKind(samples, 14_500)).toBe('fetch');
  });

  it('lets the incumbent keep a tie', () => {
    const samples = [
      { kind: 'think' as const, t: 0 },
      { kind: 'read' as const, t: 2000 },
    ];
    expect(dominantToolKind(samples, 4000)).toBe('think');
    expect(dominantToolKind(samples, 4000, 4000, 'read')).toBe('read');
    expect(dominantToolKind(samples, 4100, 4000, 'think')).toBe('read');
  });

  it('pruneSamples keeps one anchor older than the window', () => {
    const samples: ToolSample[] = [
      { kind: 'read', t: 0 },
      { kind: 'edit', t: 100 },
      { kind: 'search', t: 9000 },
    ];
    pruneSamples(samples, 10_000);
    expect(samples.map((s) => s.kind)).toEqual(['edit', 'search']);
  });
});

describe('deriveIntent', () => {
  const recent = { dominantKind: null, idleSince: null };

  it.each<[AgentStatus, string, string, boolean]>([
    ['starting', 'arrive', 'plaza', true],
    ['awaiting_permission', 'permission', 'player', true],
    ['error', 'slumped', 'stay', true],
    ['crashed', 'slumped', 'stay', true],
    ['stopping', 'depart', 'dock', true],
    ['stopped', 'depart', 'dock', true],
    ['detached', 'ghost', 'stay', true],
    ['idle', 'idle', 'plaza', false],
  ])('%s → %s @ %s (bypass=%s)', (status, behaviour, zone, bypass) => {
    const i = deriveIntent(facts({ status }), recent, 0);
    expect(i.behaviour).toBe(behaviour);
    expect(i.zone).toBe(zone);
    expect(i.bypass).toBe(bypass);
  });

  it.each<[ToolKind, string, string]>([
    ['read', 'library', 'reading'],
    ['search', 'library', 'reading'],
    ['edit', 'workshop', 'hammer'],
    ['move', 'workshop', 'hammer'],
    ['delete', 'workshop', 'hammer'],
    ['execute', 'boiler_room', 'typing'],
    ['think', 'lookout', 'think'],
    ['fetch', 'lighthouse', 'idle_down'],
  ])('busy + dominant %s → %s / %s', (kind, zone, anim) => {
    const i = deriveIntent(facts(), { dominantKind: kind, idleSince: null }, 0);
    expect(i.zone).toBe(zone);
    expect(i.anim).toBe(anim);
    expect(i.behaviour).toBe('work');
    expect(i.bypass).toBe(false);
  });

  it('delete gets its own emote', () => {
    expect(deriveIntent(facts(), { dominantKind: 'delete', idleSince: null }, 0).emote).toBe(
      'delete',
    );
    expect(deriveIntent(facts(), { dominantKind: 'edit', idleSince: null }, 0).emote).toBe(
      'wrench',
    );
  });

  it('a momentary thinking gap stays put (think pose); sustained thinking goes to the Lookout', () => {
    const gap = deriveIntent(facts({ isThinking: true }), recent, 0);
    expect(gap.zone).toBe('stay');
    expect(gap.anim).toBe('think');
    expect(gap.emote).toBe('thought');
    const sustained = deriveIntent(
      facts({ isThinking: true }),
      { dominantKind: 'think', idleSince: null },
      0,
    );
    expect(sustained.zone).toBe('lookout');
    expect(sustained.emote).toBe('thought');
  });

  it('a reading agent in a thinking gap keeps reading', () => {
    const i = deriveIntent(
      facts({ isThinking: true }),
      { dominantKind: 'read', idleSince: null },
      0,
    );
    expect(i.zone).toBe('library');
  });

  it('text streaming stays put with the typing anim', () => {
    const i = deriveIntent(facts({ isTyping: true }), recent, 0);
    expect(i.zone).toBe('stay');
    expect(i.anim).toBe('typing');
  });

  it('awaiting_permission waves with an alert even while a tool is active', () => {
    const i = deriveIntent(
      facts({ status: 'awaiting_permission', activeToolKind: 'edit' }),
      { dominantKind: 'edit', idleSince: null },
      0,
    );
    expect(i.anim).toBe('wave');
    expect(i.emote).toBe('alert');
  });

  it('idle penguins wander, then sit after 20s', () => {
    const early = deriveIntent(
      facts({ status: 'idle' }),
      { dominantKind: null, idleSince: 0 },
      5000,
    );
    expect(early.anim).toBe('idle_down');
    expect(early.wander).toBe(true);
    const late = deriveIntent(
      facts({ status: 'idle' }),
      { dominantKind: null, idleSince: 0 },
      IDLE_SIT_AFTER_MS,
    );
    expect(late.anim).toBe('sit');
    expect(late.wander).toBe(false);
  });
});
