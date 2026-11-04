// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ANIMS, ANIM_FRAME_COUNTS, FRAME_SIZE } from '../../src/assets/skins/contract.js';
import { buildSprites, SPRITE_FILES } from './build.js';
import { decodePng } from './canvas.js';
import { buildFrameSet, frameName } from './frames.js';
import { ACCENT_CHARS, colorOf } from './palette.js';
import { TRANSPARENT } from './raster.js';
import type { SpritesheetJson } from './sheet.js';

let outDir: string;
let base: SpritesheetJson;
let accent: SpritesheetJson;

const readJson = async (name: string): Promise<SpritesheetJson> =>
  JSON.parse(await readFile(path.join(outDir, name), 'utf8')) as SpritesheetJson;

beforeAll(async () => {
  outDir = await mkdtemp(path.join(os.tmpdir(), 'club-agents-sprites-'));
  await buildSprites(outDir);
  base = await readJson(SPRITE_FILES.baseJson);
  accent = await readJson(SPRITE_FILES.accentJson);
});

afterAll(async () => {
  await rm(outDir, { recursive: true, force: true });
});

describe('sprite build output', () => {
  it('writes every file', async () => {
    for (const name of Object.values(SPRITE_FILES)) {
      await expect(readFile(path.join(outDir, name))).resolves.toBeInstanceOf(Buffer);
    }
  });

  it.each([...ANIMS])('%s has the contracted frame count and names', (anim) => {
    const names = base.animations[anim];
    expect(names).toHaveLength(ANIM_FRAME_COUNTS[anim]);
    names.forEach((name, i) => {
      expect(name).toBe(frameName(anim, i));
      expect(base.frames[name]).toBeDefined();
    });
  });

  it('has no animations outside the contract', () => {
    expect(Object.keys(base.animations).sort()).toEqual([...ANIMS].sort());
  });

  it('every frame is exactly FRAME_SIZE, untrimmed and unrotated', () => {
    for (const sheet of [base, accent]) {
      for (const f of Object.values(sheet.frames)) {
        expect(f.frame.w).toBe(FRAME_SIZE.w);
        expect(f.frame.h).toBe(FRAME_SIZE.h);
        expect(f.sourceSize).toEqual({ w: FRAME_SIZE.w, h: FRAME_SIZE.h });
        expect(f.spriteSourceSize).toEqual({ x: 0, y: 0, w: FRAME_SIZE.w, h: FRAME_SIZE.h });
        expect(f.rotated).toBe(false);
        expect(f.trimmed).toBe(false);
        expect(f.frame.x % FRAME_SIZE.w).toBe(0);
        expect(f.frame.y % FRAME_SIZE.h).toBe(0);
      }
    }
  });

  it('frames never overlap on the sheet', () => {
    const seen = new Set<string>();
    for (const f of Object.values(base.frames)) {
      const key = `${f.frame.x},${f.frame.y}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it('accent sheet has identical frame names, positions and animations', () => {
    expect(accent.frames).toEqual(base.frames);
    expect(accent.animations).toEqual(base.animations);
  });

  it('PNG dimensions match meta.size and frames fit inside', async () => {
    for (const [jsonName, pngName, sheet] of [
      [SPRITE_FILES.baseJson, SPRITE_FILES.basePng, base],
      [SPRITE_FILES.accentJson, SPRITE_FILES.accentPng, accent],
    ] as const) {
      expect(sheet.meta.image).toBe(pngName);
      expect(sheet.meta.scale).toBe('1');
      expect(sheet.meta.format).toBe('RGBA8888');
      const png = decodePng(await readFile(path.join(outDir, pngName)));
      expect({ w: png.width, h: png.height }, jsonName).toEqual(sheet.meta.size);
      for (const f of Object.values(sheet.frames)) {
        expect(f.frame.x + f.frame.w).toBeLessThanOrEqual(png.width);
        expect(f.frame.y + f.frame.h).toBeLessThanOrEqual(png.height);
      }
    }
  });

  it('accent PNG contains only the tintable scarf colours', async () => {
    const png = decodePng(await readFile(path.join(outDir, SPRITE_FILES.accentPng)));
    const allowed = new Set([...ACCENT_CHARS].map((ch) => colorOf(ch).join(',')));
    let opaque = 0;
    for (let i = 0; i < png.data.length; i += 4) {
      const a = png.data[i + 3] ?? 0;
      if (a === 0) continue;
      opaque++;
      const key = `${png.data[i]},${png.data[i + 1]},${png.data[i + 2]},${a}`;
      expect(allowed.has(key), `pixel ${i / 4} colour ${key}`).toBe(true);
    }
    expect(opaque).toBeGreaterThan(0);
  });
});

describe('composed frames', () => {
  const set = buildFrameSet();

  it('keep a consistent baseline: every base frame touches the bottom row', () => {
    for (const frame of set.frames) {
      expect(frame.base.isEmptyRow(FRAME_SIZE.h - 1), frame.name).toBe(false);
    }
  });

  it('leave the top row free so bobbing never clips', () => {
    for (const frame of set.frames) {
      expect(frame.base.isEmptyRow(0), frame.name).toBe(true);
    }
  });

  it('only use palette chars, and accent frames only scarf chars', () => {
    for (const frame of set.frames) {
      for (const row of frame.base.rows()) {
        for (const ch of row) if (ch !== TRANSPARENT) expect(() => colorOf(ch)).not.toThrow();
      }
      for (const row of frame.accent.rows()) {
        for (const ch of row) {
          if (ch !== TRANSPARENT) expect(ACCENT_CHARS.has(ch), `${frame.name} ${ch}`).toBe(true);
        }
      }
    }
  });

  it('every frame has a scarf', () => {
    for (const frame of set.frames) {
      const opaque = frame.accent.rows().join('').replace(/\./g, '').length;
      expect(opaque, frame.name).toBeGreaterThan(20);
    }
  });
});
