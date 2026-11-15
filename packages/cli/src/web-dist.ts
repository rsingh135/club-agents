/**
 * Where the built web app lives. The hub serves whatever directory it is given.
 * The published package ships it beside the bundled CLI (`web/`); in the
 * workspace the CLI finds it through the `@club-agents/web` dependency, and
 * falls back to the hub's own monorepo-relative default.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { defaultWebDist } from '@club-agents/hub';

import { PACKAGED_WEB_DIR, packagedPath } from './packaged.js';

export const WEB_PACKAGE = '@club-agents/web';

export interface WebDistResolution {
  /** Directory containing `index.html`, or `null` when no build was found. */
  readonly path: string | null;
  readonly source: 'bundled' | 'package' | 'hub-default' | 'none';
}

export interface ResolveWebDistOptions {
  /** Injected for tests. */
  readonly resolve?: (specifier: string) => string;
  readonly exists?: (path: string) => boolean;
  readonly hubDefault?: () => string;
  readonly bundled?: () => string | null;
}

function hasIndex(dir: string, exists: (p: string) => boolean): boolean {
  return exists(join(dir, 'index.html'));
}

export function resolveWebDist(options: ResolveWebDistOptions = {}): WebDistResolution {
  const exists = options.exists ?? existsSync;
  const resolve = options.resolve ?? createRequire(import.meta.url).resolve;
  const bundled = (options.bundled ?? (() => packagedPath(PACKAGED_WEB_DIR, exists)))();
  if (bundled !== null && hasIndex(bundled, exists)) return { path: bundled, source: 'bundled' };
  try {
    const dist = join(dirname(resolve(`${WEB_PACKAGE}/package.json`)), 'dist');
    if (hasIndex(dist, exists)) return { path: dist, source: 'package' };
  } catch {
    /* web package not installed next to the cli; try the hub's default */
  }
  const fallback = (options.hubDefault ?? defaultWebDist)();
  if (hasIndex(fallback, exists)) return { path: fallback, source: 'hub-default' };
  return { path: null, source: 'none' };
}
