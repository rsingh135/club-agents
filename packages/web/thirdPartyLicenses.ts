import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';

import type { Plugin } from 'vite';

/** Emitted at the root of the web build, next to index.html. */
export const THIRD_PARTY_LICENSES_FILE = 'THIRD-PARTY-LICENSES.txt';

const LICENSE_FILE = /^(licen[sc]e|copying|notice)(\.|-|$)/i;
const RULE = '-'.repeat(78);

/**
 * Packages published without a license file. Their notice is the standard MIT
 * text with the author from their package.json. Reviewed by hand: a new
 * package without a license file fails the build until it is added here.
 */
const MIT_WITHOUT_LICENSE_FILE: ReadonlySet<string> = new Set(['@pixi/colord']);

const mitText = (holder: string): string => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

interface PackageNotice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly homepage: string | undefined;
  readonly text: string;
}

interface Manifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly license?: unknown;
  readonly author?: unknown;
  readonly homepage?: unknown;
  readonly repository?: unknown;
}

/** `/x/node_modules/.pnpm/a@1/node_modules/@scope/pkg/dist/i.js?v=1` → `/x/…/@scope/pkg`. */
function packageRootOf(moduleId: string): string | undefined {
  const file = moduleId.replace(/^\0+/, '').replace(/[?#].*$/, '');
  if (!/[\\/]node_modules[\\/]/.test(file)) return undefined;
  const { root } = parse(file);
  // Nested package.json files without a name (`{"type":"module"}`) are not package roots.
  for (let dir = dirname(file); dir !== root; dir = dirname(dir)) {
    const manifestPath = join(dir, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
    if (typeof manifest.name === 'string' && typeof manifest.version === 'string') return dir;
  }
  return undefined;
}

function homepageOf(manifest: Manifest): string | undefined {
  if (typeof manifest.homepage === 'string') return manifest.homepage;
  const repository = manifest.repository;
  if (typeof repository === 'string') return repository;
  if (typeof repository === 'object' && repository !== null && 'url' in repository) {
    return typeof repository.url === 'string' ? repository.url : undefined;
  }
  return undefined;
}

function authorOf(manifest: Manifest): string | undefined {
  const author = manifest.author;
  if (typeof author === 'string') return author;
  if (typeof author === 'object' && author !== null && 'name' in author) {
    return typeof author.name === 'string' ? author.name : undefined;
  }
  return undefined;
}

function readNotice(packageRoot: string): PackageNotice {
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as Manifest;
  const name = String(manifest.name);
  const texts = readdirSync(packageRoot)
    .filter((entry) => LICENSE_FILE.test(entry))
    .sort()
    .map((entry) => readFileSync(join(packageRoot, entry), 'utf8').trim());
  if (texts.length === 0) {
    const author = authorOf(manifest);
    if (!MIT_WITHOUT_LICENSE_FILE.has(name) || manifest.license !== 'MIT' || author === undefined) {
      // Shipping a dependency without its notice would break its license terms.
      throw new Error(
        `third-party-licenses: ${name} is bundled but has no license file in ${packageRoot}`,
      );
    }
    texts.push(mitText(author));
  }
  return {
    name,
    version: String(manifest.version),
    license: typeof manifest.license === 'string' ? manifest.license : 'see text below',
    homepage: homepageOf(manifest),
    text: texts.join('\n\n'),
  };
}

function render(notices: readonly PackageNotice[]): string {
  const header = [
    'Third-party software in the Club Agents web app',
    '',
    'The files in this directory bundle the packages below. Each is distributed',
    'under its own license, reproduced here as shipped by its authors.',
    '',
    ...notices.map((notice) => `  ${notice.name}@${notice.version} (${notice.license})`),
  ];
  const sections = notices.map((notice) =>
    [
      RULE,
      `${notice.name}@${notice.version}`,
      `License: ${notice.license}`,
      ...(notice.homepage === undefined ? [] : [notice.homepage]),
      RULE,
      '',
      notice.text,
    ].join('\n'),
  );
  return `${[header.join('\n'), ...sections].join('\n\n')}\n`;
}

/**
 * Writes the license text of every npm package whose code or assets end up in
 * the build to `THIRD-PARTY-LICENSES.txt`. The list comes from the bundle
 * itself, so a new dependency cannot ship without its notice.
 */
export function thirdPartyLicenses(): Plugin {
  return {
    name: 'club-agents:third-party-licenses',
    apply: 'build',
    generateBundle(_options, bundle) {
      const roots = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        for (const moduleId of output.moduleIds) {
          const packageRoot = packageRootOf(moduleId);
          if (packageRoot !== undefined) roots.add(packageRoot);
        }
      }
      const notices = [...roots]
        .map(readNotice)
        .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
      if (notices.length === 0) {
        throw new Error('third-party-licenses: the bundle lists no third-party modules');
      }
      this.emitFile({
        type: 'asset',
        fileName: THIRD_PARTY_LICENSES_FILE,
        source: render(notices),
      });
    },
  };
}
