import { describe, expect, it } from 'vitest';

import { BUBBLE_LINGER_MS, BUBBLE_MAX_CHARS, bubbleTail, bubbleVisible } from './bubbleText.js';

describe('bubbleTail', () => {
  it('returns short text unchanged (whitespace collapsed)', () => {
    expect(bubbleTail('Hello   there.\nHow are you?')).toBe('Hello there. How are you?');
  });

  it('keeps the latest whole sentences that fit', () => {
    const text = `${'A'.repeat(80)}. Second sentence here! Third one? Final.`;
    const out = bubbleTail(text);
    expect(out).toBe('Second sentence here! Third one? Final.');
    expect(out.length).toBeLessThanOrEqual(BUBBLE_MAX_CHARS);
  });

  it('falls back to the last characters with an ellipsis for one giant sentence', () => {
    const text = 'x'.repeat(500);
    const out = bubbleTail(text);
    expect(out.startsWith('…')).toBe(true);
    expect(out.length).toBe(BUBBLE_MAX_CHARS);
  });

  it('never exceeds the cap', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} goes here.`).join(' ');
    expect(bubbleTail(text).length).toBeLessThanOrEqual(BUBBLE_MAX_CHARS);
    expect(bubbleTail(text).endsWith('Sentence number 29 goes here.')).toBe(true);
  });
});

describe('bubbleVisible', () => {
  const base = {
    selected: false,
    distanceToPlayer: 1000,
    showAll: false,
    completedAt: null,
    now: 10_000,
  };

  it('shows for the selected agent, nearby agents, or when showAll is on', () => {
    expect(bubbleVisible(base)).toBe(false);
    expect(bubbleVisible({ ...base, selected: true })).toBe(true);
    expect(bubbleVisible({ ...base, distanceToPlayer: 349 })).toBe(true);
    expect(bubbleVisible({ ...base, showAll: true })).toBe(true);
  });

  it('hides 6s after the message completed', () => {
    expect(bubbleVisible({ ...base, selected: true, completedAt: 10_000 - BUBBLE_LINGER_MS })).toBe(
      true,
    );
    expect(
      bubbleVisible({ ...base, selected: true, completedAt: 10_000 - BUBBLE_LINGER_MS - 1 }),
    ).toBe(false);
  });
});
