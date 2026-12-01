/**
 * Builds the published `club-agents` package from the workspace sources:
 *
 *   dist/main.js         the `club-agents` bin (CLI + hub + protocol, bundled)
 *   dist/test-agent.js   the scripted no-API-key agent the hub spawns
 *   dist/web/            production build of the browser app, with the
 *                        licenses of the packages it bundles
 *   scripts/*.json       the test agent's bundled scripts
 *   README.md, LICENSE   copied from the repository root
 *
 * Workspace packages are bundled; third-party packages stay `dependencies`
 * and are installed by npm. The build fails if a third-party module would be
 * bundled, so a new import cannot silently miss from `dependencies`.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const packages = join(root, 'packages');
const dist = join(here, 'dist');

const REPO_BLOB = 'https://github.com/rsingh135/club-agents/blob/main/';
const REPO_RAW = 'https://raw.githubusercontent.com/rsingh135/club-agents/main/';
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const pkg = readJson(join(here, 'package.json'));
const external = Object.keys(pkg.dependencies);

function step(message) {
  process.stdout.write(`[club-agents] ${message}\n`);
}

rmSync(dist, { recursive: true, force: true });
rmSync(join(here, 'scripts'), { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

step('bundling the CLI and the test agent');
const result = await build({
  entryPoints: {
    main: join(packages, 'cli', 'src', 'main.ts'),
    'test-agent': join(packages, 'test-agent', 'src', 'bin.ts'),
  },
  outdir: dist,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22.16',
  // Workspace packages resolve to their TypeScript sources.
  conditions: ['@club-agents/source'],
  external,
  // Flat: code finds package.json, web/ and scripts/ relative to its own file.
  chunkNames: '[name]-[hash]',
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

const bundledThirdParty = new Set(
  Object.keys(result.metafile.inputs)
    .filter((input) => input.includes('node_modules/') && !input.includes('/@club-agents/'))
    .map((input) => {
      const after = input.slice(input.lastIndexOf('node_modules/') + 'node_modules/'.length);
      const parts = after.split('/');
      return parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    }),
);
if (bundledThirdParty.size > 0) {
  throw new Error(
    `third-party modules would be bundled: ${[...bundledThirdParty].join(', ')}. ` +
      'Add them to packages/club-agents/package.json "dependencies".',
  );
}

// The bundled workspace code was tested against its own declared versions;
// the published package must install exactly those.
const drift = [];
for (const name of ['protocol', 'hub', 'cli', 'test-agent']) {
  const workspaceDeps = readJson(join(packages, name, 'package.json')).dependencies ?? {};
  for (const [dep, range] of Object.entries(workspaceDeps)) {
    if (dep.startsWith('@club-agents/')) continue;
    if (pkg.dependencies[dep] !== range) {
      drift.push(
        `${dep}: @club-agents/${name} has ${range}, club-agents has ${pkg.dependencies[dep] ?? 'none'}`,
      );
    }
  }
}
if (drift.length > 0) {
  throw new Error(
    `packages/club-agents/package.json "dependencies" drifted:\n  ${drift.join('\n  ')}`,
  );
}

step('building the web app (production)');
const web = spawnSync(
  'pnpm',
  [
    ...['exec', 'vite', 'build', '--mode', 'production', '--emptyOutDir'],
    ...['--outDir', join(dist, 'web'), '--sourcemap', 'false'],
  ],
  { cwd: join(packages, 'web'), stdio: ['ignore', 'ignore', 'inherit'] },
);
if (web.status !== 0) throw new Error(`vite build failed with status ${String(web.status)}`);
if (!existsSync(join(dist, 'web', 'index.html'))) throw new Error('web build has no index.html');
// The web bundle redistributes third-party code; their licenses require the notices.
if (!existsSync(join(dist, 'web', 'THIRD-PARTY-LICENSES.txt'))) {
  throw new Error('web build has no THIRD-PARTY-LICENSES.txt');
}
rmSync(join(dist, 'web', '.gitkeep'), { force: true });

step('copying test agent scripts, README and LICENSE');
cpSync(join(packages, 'test-agent', 'scripts'), join(here, 'scripts'), {
  recursive: true,
  filter: (source) => !source.endsWith('.md'),
});
// npmjs.com renders the README out of context: make repository links absolute.
// Images need the raw file, not the GitHub page that shows it.
const readme = readFileSync(join(root, 'README.md'), 'utf8').replace(
  /(!?)(\[[^\]]*\])\((?!https?:|#|mailto:)([^)\s]+)\)/g,
  (_, bang, label, target) => `${bang}${label}(${bang === '!' ? REPO_RAW : REPO_BLOB}${target})`,
);
writeFileSync(join(here, 'README.md'), readme);
cpSync(join(root, 'LICENSE'), join(here, 'LICENSE'));

step(`done → ${relative(root, dist)}`);
