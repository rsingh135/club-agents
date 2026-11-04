/**
 * Sprite build: composes the penguin frames and writes
 *   public/sprites/penguin.png + penguin.json          (base sheet)
 *   public/sprites/penguin-accent.png + penguin-accent.json (tintable scarf)
 *   public/sprites/preview.png                          (contact sheet for humans)
 *
 * Usage: `pnpm --filter @club-agents/web sprites:build [outDir]`
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ANIM_FRAME_COUNTS, type AnimName } from '../../src/assets/skins/contract.js';
import { buildFrameSet } from './frames.js';
import { prettyJson } from './json.js';
import { buildPreview } from './preview.js';
import { buildSheet } from './sheet.js';

export const SPRITE_FILES = {
  basePng: 'penguin.png',
  baseJson: 'penguin.json',
  accentPng: 'penguin-accent.png',
  accentJson: 'penguin-accent.json',
  preview: 'preview.png',
} as const;

export const DEFAULT_OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../public/sprites',
);

export interface BuildResult {
  readonly outDir: string;
  readonly files: readonly string[];
  readonly frameCounts: Readonly<Record<AnimName, number>>;
}

export const buildSprites = async (outDir: string = DEFAULT_OUT_DIR): Promise<BuildResult> => {
  const set = buildFrameSet();
  const base = buildSheet(set, 'base', SPRITE_FILES.basePng);
  const accent = buildSheet(set, 'accent', SPRITE_FILES.accentPng);
  const preview = buildPreview(set);

  await mkdir(outDir, { recursive: true });
  const outputs: ReadonlyArray<readonly [string, Buffer | string]> = [
    [SPRITE_FILES.basePng, base.png],
    [SPRITE_FILES.baseJson, prettyJson(base.json)],
    [SPRITE_FILES.accentPng, accent.png],
    [SPRITE_FILES.accentJson, prettyJson(accent.json)],
    [SPRITE_FILES.preview, preview],
  ];
  const files: string[] = [];
  for (const [name, data] of outputs) {
    const file = path.join(outDir, name);
    await writeFile(file, data);
    files.push(file);
  }
  return { outDir, files, frameCounts: ANIM_FRAME_COUNTS };
};

const isMain = (): boolean => {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(path.resolve(entry)).href === import.meta.url;
};

if (isMain()) {
  const result = await buildSprites(process.argv[2]);
  for (const file of result.files) console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
