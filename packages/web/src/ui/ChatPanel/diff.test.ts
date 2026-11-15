import { describe, expect, it } from 'vitest';

import { diffStats, lineDiff } from './diff.js';

describe('lineDiff', () => {
  it('marks additions and deletions around a common core', () => {
    const lines = lineDiff('a\nb\nc\n', 'a\nx\nc\nd\n');
    expect(lines).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'x' },
      { type: 'same', text: 'c' },
      { type: 'add', text: 'd' },
    ]);
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 });
  });
  it('treats a null oldText as a pure addition', () => {
    expect(lineDiff(null, 'hi\n')).toEqual([{ type: 'add', text: 'hi' }]);
  });
});
