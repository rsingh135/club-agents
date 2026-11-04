import { describe, expect, it } from 'vitest';

import { ANIM_FRAME_COUNTS, ANIMS, FRAME_SIZE } from './contract.js';
import { asSheetData, validateSheetData } from './SkinProvider.js';

const validSheet = (): unknown => {
  const frames: Record<string, unknown> = {};
  const animations: Record<string, string[]> = {};
  for (const anim of ANIMS) {
    animations[anim] = [];
    for (let i = 0; i < ANIM_FRAME_COUNTS[anim]; i++) {
      const name = `${anim}_${i}`;
      animations[anim].push(name);
      frames[name] = { frame: { x: 0, y: 0, w: FRAME_SIZE.w, h: FRAME_SIZE.h } };
    }
  }
  return { frames, animations, meta: { image: 'penguin.png' } };
};

describe('sheet validation', () => {
  it('accepts a sheet that honours the contract', () => {
    const data = asSheetData(validSheet());
    expect(data).not.toBeNull();
    if (!data) return;
    expect(validateSheetData(data)).toEqual([]);
  });

  it('rejects non-sheet JSON', () => {
    expect(asSheetData(null)).toBeNull();
    expect(asSheetData({ frames: [] })).toBeNull();
    expect(asSheetData({ frames: {}, animations: { walk_down: 'nope' } })).toBeNull();
  });

  it('reports missing animations, wrong frame counts and wrong frame sizes', () => {
    const raw = validSheet() as {
      frames: Record<string, { frame: { w: number; h: number } }>;
      animations: Record<string, string[]>;
    };
    delete raw.animations['think'];
    raw.animations['wave'] = raw.animations['wave']?.slice(0, 2) ?? [];
    raw.frames['walk_down_0'] = { frame: { w: 16, h: 16 } };
    raw.animations['sit'] = ['ghost_0'];
    const data = asSheetData(raw);
    if (!data) throw new Error('expected parse');
    const problems = validateSheetData(data);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('missing animation "think"'),
        expect.stringContaining('"wave" has 2 frames, expected 4'),
        expect.stringContaining('frame "walk_down_0" is 16x16'),
        expect.stringContaining('unknown frame "ghost_0"'),
      ]),
    );
  });
});
