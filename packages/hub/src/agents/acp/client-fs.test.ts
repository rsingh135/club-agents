import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RequestError } from '@agentclientprotocol/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createClientFs,
  isInside,
  resolveSandboxedPath,
  selectLines,
  type ClientFs,
} from './client-fs.js';

const INVALID_PARAMS = -32602;

describe('client-fs sandbox', () => {
  let base: string;
  let root: string;
  let outside: string;
  let fs: ClientFs;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'club-agents-fs-')));
    root = join(base, 'work');
    outside = join(base, 'outside');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(root, 'src', 'a.ts'), 'line1\nline2\nline3\nline4\n');
    writeFileSync(join(outside, 'secret.txt'), 'top secret');
    fs = createClientFs({ root, maxBytes: 64 });
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const rejectsInvalid = async (promise: Promise<unknown>, fragment: string): Promise<void> => {
    await expect(promise).rejects.toBeInstanceOf(RequestError);
    await expect(promise).rejects.toMatchObject({ code: INVALID_PARAMS });
    await expect(promise).rejects.toThrow(fragment);
  };

  it('reads a file inside the root, honouring line/limit', async () => {
    const path = join(root, 'src', 'a.ts');
    expect(await fs.readTextFile({ sessionId: 's', path })).toEqual({
      content: 'line1\nline2\nline3\nline4\n',
    });
    expect(await fs.readTextFile({ sessionId: 's', path, line: 2, limit: 2 })).toEqual({
      content: 'line2\nline3',
    });
    expect(await fs.readTextFile({ sessionId: 's', path, line: 4 })).toEqual({
      content: 'line4\n',
    });
    expect(await fs.readTextFile({ sessionId: 's', path, limit: 1 })).toEqual({ content: 'line1' });
  });

  it('writes inside the root, creating missing parents', async () => {
    const path = join(root, 'new', 'deep', 'file.txt');
    expect(await fs.writeTextFile({ sessionId: 's', path, content: 'hi' })).toEqual({});
    expect(await fs.readTextFile({ sessionId: 's', path })).toEqual({ content: 'hi' });
  });

  it('rejects `..` escapes', async () => {
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(root, '..', 'outside', 'secret.txt') }),
      'outside the session directory',
    );
    await rejectsInvalid(
      fs.writeTextFile({
        sessionId: 's',
        path: join(root, 'src', '..', '..', 'x.txt'),
        content: 'x',
      }),
      'outside the session directory',
    );
  });

  it('rejects absolute paths outside the root and relative paths', async () => {
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(outside, 'secret.txt') }),
      'outside the session directory',
    );
    await rejectsInvalid(fs.readTextFile({ sessionId: 's', path: 'src/a.ts' }), 'must be absolute');
    // A sibling whose name merely starts with the root's name is outside too.
    mkdirSync(`${root}2`);
    writeFileSync(join(`${root}2`, 'x.txt'), 'x');
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(`${root}2`, 'x.txt') }),
      'outside the session directory',
    );
  });

  it('rejects symlinks that point outside the root (file and directory)', async () => {
    symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
    symlinkSync(outside, join(root, 'linkdir'));
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(root, 'link.txt') }),
      'outside the session directory',
    );
    await rejectsInvalid(
      fs.writeTextFile({ sessionId: 's', path: join(root, 'linkdir', 'new.txt'), content: 'x' }),
      'outside the session directory',
    );
    // A new file under a symlinked directory that escapes: the missing-parent walk still catches it.
    await rejectsInvalid(
      fs.writeTextFile({
        sessionId: 's',
        path: join(root, 'linkdir', 'missing', 'deeper.txt'),
        content: 'x',
      }),
      'outside the session directory',
    );
  });

  it('rejects a dangling symlink inside the root instead of writing through it', async () => {
    const target = join(outside, 'authorized_keys2');
    symlinkSync(target, join(root, 'link'));
    await rejectsInvalid(
      fs.writeTextFile({ sessionId: 's', path: join(root, 'link'), content: 'ssh-rsa AAAA' }),
      'dangling symlink',
    );
    expect(existsSync(target)).toBe(false);
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(root, 'link') }),
      'dangling symlink',
    );
    // Same through a dangling symlinked directory component.
    symlinkSync(join(outside, 'nope'), join(root, 'gone'));
    await rejectsInvalid(
      fs.writeTextFile({ sessionId: 's', path: join(root, 'gone', 'x.txt'), content: 'x' }),
      'dangling symlink',
    );
    expect(existsSync(join(outside, 'nope'))).toBe(false);
  });

  it('allows symlinks that stay inside the root', async () => {
    symlinkSync(join(root, 'src', 'a.ts'), join(root, 'alias.ts'));
    expect(
      await fs.readTextFile({ sessionId: 's', path: join(root, 'alias.ts'), limit: 1 }),
    ).toEqual({ content: 'line1' });
  });

  it('missing parents: a missing path inside the root resolves, outside is rejected', async () => {
    expect(await resolveSandboxedPath(root, join(root, 'no', 'such', 'dir', 'f.txt'))).toBe(
      join(root, 'no', 'such', 'dir', 'f.txt'),
    );
    await expect(
      resolveSandboxedPath(root, join(outside, 'no', 'such', 'f.txt')),
    ).rejects.toMatchObject({ code: INVALID_PARAMS });
    // Reading a file that does not exist is "resource not found", not a sandbox error.
    await expect(
      fs.readTextFile({ sessionId: 's', path: join(root, 'missing.txt') }),
    ).rejects.toMatchObject({ code: -32002 });
  });

  it('enforces the size cap on reads and writes', async () => {
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(65));
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(root, 'big.txt') }),
      'exceeds 64 bytes',
    );
    await rejectsInvalid(
      fs.writeTextFile({ sessionId: 's', path: join(root, 'w.txt'), content: 'é'.repeat(40) }),
      'exceeds 64 bytes',
    );
  });

  it('rejects directories and malformed params with -32602', async () => {
    await rejectsInvalid(
      fs.readTextFile({ sessionId: 's', path: join(root, 'src') }),
      'not a regular file',
    );
    await rejectsInvalid(fs.readTextFile({ path: 42 }), 'sessionId');
    await rejectsInvalid(fs.writeTextFile({ sessionId: 's', path: join(root, 'x') }), 'content');
  });

  it('isInside and selectLines are exact', () => {
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/b/c')).toBe(true);
    expect(isInside('/a/b', '/a/bc')).toBe(false);
    expect(isInside('/a/b', '/a')).toBe(false);
    expect(isInside('/a/b', '/a/b/../c')).toBe(false);
    expect(selectLines('a\nb\nc', null, null)).toBe('a\nb\nc');
    expect(selectLines('a\nb\nc', 0, 1)).toBe('a');
    expect(selectLines('a\nb\nc', 3, 5)).toBe('c');
    expect(selectLines('a\nb\nc', 9, null)).toBe('');
  });
});
