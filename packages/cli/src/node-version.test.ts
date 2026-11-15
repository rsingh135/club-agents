import { describe, expect, it } from 'vitest';

import {
  isSupportedNode,
  parseNodeVersion,
  silenceSqliteExperimentalWarning,
} from './node-version.js';

describe('node version', () => {
  it('parseNodeVersion parses v-prefixed and bare versions', () => {
    expect(parseNodeVersion('v26.0.0')).toEqual({ major: 26, minor: 0 });
    expect(parseNodeVersion('22.13.1')).toEqual({ major: 22, minor: 13 });
    expect(parseNodeVersion('24')).toEqual({ major: 24, minor: 0 });
    expect(parseNodeVersion('garbage')).toEqual({ major: 0, minor: 0 });
  });

  it('isSupportedNode accepts Node >= 22.16 (node:sqlite unflagged)', () => {
    expect(isSupportedNode('v22.16.0')).toBe(true);
    expect(isSupportedNode('v22.23.5')).toBe(true);
    expect(isSupportedNode('v24.0.0')).toBe(true);
    expect(isSupportedNode('v26.0.0')).toBe(true);
    expect(isSupportedNode('v22.15.1')).toBe(false);
    expect(isSupportedNode('v20.19.0')).toBe(false);
  });

  it('silenceSqliteExperimentalWarning drops only the SQLite experimental warning', () => {
    const original = process.emitWarning;
    const seen: string[] = [];
    process.emitWarning = (w: string | Error) => {
      seen.push(typeof w === 'string' ? w : w.message);
    };
    try {
      silenceSqliteExperimentalWarning();
      process.emitWarning('SQLite is an experimental feature', 'ExperimentalWarning');
      process.emitWarning('SQLite is an experimental feature', { type: 'ExperimentalWarning' });
      process.emitWarning('Something else is experimental', 'ExperimentalWarning');
      process.emitWarning('SQLite deprecated thing', 'DeprecationWarning');
      expect(seen).toEqual(['Something else is experimental', 'SQLite deprecated thing']);
    } finally {
      process.emitWarning = original;
    }
  });
});
