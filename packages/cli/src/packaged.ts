/**
 * Files the published `club-agents` package ships next to its bundled CLI
 * (see packages/club-agents/build.mjs): the built web app in `web/` and the
 * scripted agent as `test-agent.js`. In the workspace they do not exist and
 * callers fall back to resolving the workspace packages.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PACKAGED_WEB_DIR = 'web';
export const PACKAGED_TEST_AGENT = 'test-agent.js';

/** Absolute path of `relative` beside the running CLI, or `null` when it is not there. */
export function packagedPath(
  relative: string,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return exists(path) ? path : null;
}
