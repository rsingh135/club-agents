import { createRequire } from 'node:module';

import { z } from 'zod';

const PackageJsonSchema = z.object({ version: z.string().min(1) });

/** Version of `@club-agents/cli`, read from its package.json (works from `src/` and `dist/`). */
export function cliVersion(): string {
  const pkg: unknown = createRequire(import.meta.url)('../package.json');
  return PackageJsonSchema.parse(pkg).version;
}
