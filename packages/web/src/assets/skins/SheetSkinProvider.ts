import { Assets, Spritesheet, type Texture } from 'pixi.js';

import { KIND_SHEETS, sheetKeyForKind, type SheetPaths } from '../manifest.js';

import { ANIMS, type AnimName } from './contract.js';
import {
  type AnimFrames,
  asSheetData,
  type Skin,
  type SkinProvider,
  validateSheetData,
} from './SkinProvider.js';

export const SHEET_FPS = 8;

const framesOf = (sheet: Spritesheet): AnimFrames => {
  const out: Partial<Record<AnimName, Texture[]>> = {};
  for (const anim of ANIMS) {
    const frames = sheet.animations[anim];
    if (!frames) throw new Error(`sheet is missing "${anim}" after validation`);
    out[anim] = [...frames];
  }
  return out as AnimFrames;
};

const loadSheet = async (url: string, label: string): Promise<Spritesheet> => {
  // Base and accent sheets share frame names; a prefix keeps Pixi's cache keys distinct.
  const loaded: unknown = await Assets.load({ src: url, data: { cachePrefix: `${label}:` } });
  if (!(loaded instanceof Spritesheet))
    throw new Error(`${label}: ${url} did not load as a spritesheet`);
  const data = asSheetData(loaded.data);
  if (!data) throw new Error(`${label}: ${url} is not spritesheet JSON`);
  const problems = validateSheetData(data);
  if (problems.length > 0)
    throw new Error(`${label}: ${url} violates the sprite contract: ${problems.join('; ')}`);
  loaded.textureSource.scaleMode = 'nearest';
  return loaded;
};

/**
 * Loads hand-made sheets from `/sprites/*` via Pixi `Assets` and validates
 * them against `ANIMS`. A kind without its own entry uses the default sheet.
 * A missing/invalid accent sheet degrades to no accent (body still tinted by
 * the view), a missing/invalid base sheet makes `has()` false for that key.
 */
export class SheetSkinProvider implements SkinProvider {
  private constructor(private readonly skins: ReadonlyMap<string, Skin>) {}

  static async load(
    sheets: Readonly<Record<string, SheetPaths>> = KIND_SHEETS,
    warn: (msg: string) => void = (m) => {
      console.warn(m);
    },
  ): Promise<SheetSkinProvider> {
    const skins = new Map<string, Skin>();
    await Promise.all(
      Object.entries(sheets).map(async ([key, paths]) => {
        let base: Spritesheet;
        try {
          base = await loadSheet(paths.base, `skin "${key}"`);
        } catch (err) {
          warn(
            `[skins] ${err instanceof Error ? err.message : String(err)} — using procedural penguin`,
          );
          return;
        }
        let accent: AnimFrames | null = null;
        if (paths.accent !== undefined) {
          try {
            accent = framesOf(await loadSheet(paths.accent, `skin "${key}" accent`));
          } catch (err) {
            warn(
              `[skins] ${err instanceof Error ? err.message : String(err)} — rendering without accent`,
            );
          }
        }
        skins.set(key, { base: framesOf(base), accent, fps: SHEET_FPS });
      }),
    );
    return new SheetSkinProvider(skins);
  }

  has(kindId: string): boolean {
    return this.skins.has(sheetKeyForKind(kindId));
  }

  getSkin(kindId: string): Skin {
    const skin = this.skins.get(sheetKeyForKind(kindId));
    if (!skin) throw new Error(`SheetSkinProvider has no skin for kind "${kindId}"`);
    return skin;
  }
}
