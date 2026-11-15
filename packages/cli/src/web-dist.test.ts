import { describe, expect, it } from 'vitest';

import { resolveWebDist, WEB_PACKAGE } from './web-dist.js';

describe('resolveWebDist', () => {
  it('prefers the @club-agents/web dependency when its dist has an index.html', () => {
    const result = resolveWebDist({
      resolve: (spec) => {
        expect(spec).toBe(`${WEB_PACKAGE}/package.json`);
        return '/node_modules/@club-agents/web/package.json';
      },
      exists: (p) => p === '/node_modules/@club-agents/web/dist/index.html',
      hubDefault: () => '/repo/packages/web/dist',
    });
    expect(result).toEqual({ path: '/node_modules/@club-agents/web/dist', source: 'package' });
  });

  it('falls back to the hub default, then to null', () => {
    const missing = (): never => {
      throw new Error('Cannot find module');
    };
    expect(
      resolveWebDist({
        resolve: missing,
        exists: (p) => p === '/repo/packages/web/dist/index.html',
        hubDefault: () => '/repo/packages/web/dist',
      }),
    ).toEqual({ path: '/repo/packages/web/dist', source: 'hub-default' });
    expect(
      resolveWebDist({ resolve: missing, exists: () => false, hubDefault: () => '/nowhere' }),
    ).toEqual({ path: null, source: 'none' });
  });

  it('prefers the web app bundled beside the published CLI', () => {
    expect(
      resolveWebDist({
        bundled: () => '/pkg/dist/web',
        resolve: () => '/node_modules/@club-agents/web/package.json',
        exists: () => true,
      }),
    ).toEqual({ path: '/pkg/dist/web', source: 'bundled' });
  });

  it('resolves the real workspace package', () => {
    const result = resolveWebDist({ bundled: () => null, exists: () => true });
    expect(result.source).toBe('package');
    expect(result.path?.endsWith('/packages/web/dist')).toBe(true);
  });
});
