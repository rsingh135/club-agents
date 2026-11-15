import { describe, expect, it } from 'vitest';

import { CLI_USAGE, parseCliArgs, UsageError } from './args.js';

describe('parseCliArgs', () => {
  it('defaults to start with the browser opening and no hub overrides', () => {
    expect(parseCliArgs([])).toEqual({ command: 'start', open: true, hub: {} });
    expect(parseCliArgs(['start'])).toEqual({ command: 'start', open: true, hub: {} });
  });

  it('maps start flags onto HubConfigInput and honours --no-open', () => {
    const args = parseCliArgs([
      '--port',
      '0',
      '--data-dir',
      '/tmp/ca',
      '--web-dist',
      '/srv/web',
      '--no-open',
      '--no-auto-resume',
      '--permission-timeout-ms',
      '3000',
      '--registry-url',
      'https://example.test/r.json',
      '--log-level',
      'debug',
    ]);
    expect(args).toEqual({
      command: 'start',
      open: false,
      hub: {
        port: 0,
        dataDir: '/tmp/ca',
        webDist: '/srv/web',
        autoResume: false,
        permissionTimeoutMs: 3000,
        registryUrl: 'https://example.test/r.json',
        logLevel: 'debug',
      },
    });
    expect(parseCliArgs(['start', '--port', '4401'])).toEqual({
      command: 'start',
      open: true,
      hub: { port: 4401 },
    });
  });

  it('rejects non-integer numeric flags, unknown flags and unknown commands with UsageError', () => {
    expect(() => parseCliArgs(['--port', 'abc'])).toThrow(UsageError);
    expect(() => parseCliArgs(['--port', 'abc'])).toThrow(/--port must be an integer/);
    expect(() => parseCliArgs(['--bogus'])).toThrow(UsageError);
    expect(() => parseCliArgs(['frobnicate'])).toThrow(/unknown command "frobnicate"/);
    expect(() => parseCliArgs(['db', 'vacuum'])).toThrow(/unknown db subcommand "vacuum"/);
    expect(() => parseCliArgs(['doctor', '--port', '1'])).toThrow(UsageError);
    expect(() => parseCliArgs(['extra', 'positional'])).toThrow(UsageError);
  });

  it('parses doctor with its subset of flags', () => {
    expect(parseCliArgs(['doctor'])).toEqual({ command: 'doctor', hub: {} });
    expect(
      parseCliArgs([
        'doctor',
        '--data-dir',
        '/d',
        '--registry-url',
        'https://r.test/x',
        '--web-dist',
        '/w',
      ]),
    ).toEqual({
      command: 'doctor',
      hub: { dataDir: '/d', registryUrl: 'https://r.test/x', webDist: '/w' },
    });
  });

  it('parses db compact with --force', () => {
    expect(parseCliArgs(['db', 'compact'])).toEqual({
      command: 'db compact',
      hub: {},
      force: false,
    });
    expect(parseCliArgs(['db', 'compact', '--force', '--data-dir', '/d'])).toEqual({
      command: 'db compact',
      hub: { dataDir: '/d' },
      force: true,
    });
    expect(parseCliArgs(['db'])).toEqual({ command: 'help' });
  });

  it('recognises help and version everywhere', () => {
    for (const argv of [
      ['--help'],
      ['-h'],
      ['help'],
      ['start', '-h'],
      ['doctor', '--help'],
      ['db', 'compact', '-h'],
    ]) {
      expect(parseCliArgs(argv)).toEqual({ command: 'help' });
    }
    for (const argv of [
      ['--version'],
      ['-v'],
      ['version'],
      ['start', '--version'],
      ['doctor', '-v'],
    ]) {
      expect(parseCliArgs(argv)).toEqual({ command: 'version' });
    }
  });

  it('documents every start flag in the usage text', () => {
    for (const flag of [
      '--port',
      '--data-dir',
      '--web-dist',
      '--no-open',
      '--no-auto-resume',
      '--permission-timeout-ms',
      '--registry-url',
      '--log-level',
      '--force',
      'doctor',
      'db compact',
    ]) {
      expect(CLI_USAGE).toContain(flag);
    }
  });
});
