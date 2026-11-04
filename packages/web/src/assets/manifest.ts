import { SPRITE_PATHS } from './skins/contract.js';

export interface SheetPaths {
  base: string;
  /** Optional white tintable layer (scarf) with identical frame layout. */
  accent?: string;
}

/** Sheet used by any kind without a dedicated entry. */
export const DEFAULT_SHEET_KEY = 'default';

/**
 * kindId → sprite sheet. v1 ships one hand-made penguin for every kind
 * (per-agent colour comes from tinting the accent layer); adding a kind-specific
 * look is a matter of adding an entry here plus the files under public/sprites.
 */
export const KIND_SHEETS: Readonly<Record<string, SheetPaths>> = {
  [DEFAULT_SHEET_KEY]: { base: SPRITE_PATHS.base, accent: SPRITE_PATHS.accent },
};

export const sheetKeyForKind = (kindId: string): string =>
  Object.hasOwn(KIND_SHEETS, kindId) ? kindId : DEFAULT_SHEET_KEY;

/** Pixi `Assets` bundle descriptor for every sheet above. */
export const SKIN_BUNDLE_NAME = 'skins';

export const skinBundleAssets = (): Array<{ alias: string; src: string }> =>
  Object.entries(KIND_SHEETS).flatMap(([key, paths]) => {
    const out = [{ alias: `${key}:base`, src: paths.base }];
    if (paths.accent !== undefined) out.push({ alias: `${key}:accent`, src: paths.accent });
    return out;
  });
