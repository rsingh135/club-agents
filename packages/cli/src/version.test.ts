import { describe, expect, it } from 'vitest';

import { cliVersion } from './version.js';

describe('cliVersion', () => {
  it('reads a semver-looking version from package.json', () => {
    expect(cliVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
