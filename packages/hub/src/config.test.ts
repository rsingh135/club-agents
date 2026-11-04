import { describe, expect, it } from 'vitest';

import { configFromArgv, configFromEnv, DEFAULT_PORT, HUB_HOST, resolveConfig } from './config.js';

describe('config', () => {
  it('has the documented defaults', () => {
    const config = resolveConfig({});
    expect(config.port).toBe(DEFAULT_PORT);
    expect(config.host).toBe(HUB_HOST);
    expect(config.dataDir.endsWith('.club-agents')).toBe(true);
    expect(config.autoResume).toBe(true);
    expect(config.acp.fs).toEqual({ read: true, write: true });
    expect(config.permissionTimeoutMs).toBeNull();
    expect(config.registryUrl).toContain('agentclientprotocol.com');
    expect(config.webDist?.endsWith('web/dist')).toBe(true);
    expect(config.logLevel).toBe('info');
  });

  it('reads CLUB_AGENTS_* environment variables', () => {
    const env = {
      CLUB_AGENTS_PORT: '5000',
      CLUB_AGENTS_DATA_DIR: '/tmp/x',
      CLUB_AGENTS_AUTO_RESUME: 'false',
      CLUB_AGENTS_PERMISSION_TIMEOUT_MS: '3000',
      CLUB_AGENTS_LOG_LEVEL: 'debug',
      CLUB_AGENTS_ACP_FS_WRITE: '0',
      CLUB_AGENTS_WEB_DIST: '',
    };
    const config = resolveConfig(configFromEnv(env));
    expect(config.port).toBe(5000);
    expect(config.dataDir).toBe('/tmp/x');
    expect(config.autoResume).toBe(false);
    expect(config.permissionTimeoutMs).toBe(3000);
    expect(config.logLevel).toBe('debug');
    expect(config.acp.fs).toEqual({ read: true, write: false });
    expect(config.webDist).not.toBe('');
  });

  it('CLI flags win over the environment; the host cannot change', () => {
    const cli = configFromArgv(['--port', '0', '--no-auto-resume', '--web-dist', '/srv/web']);
    expect(cli.help).toBe(false);
    const config = resolveConfig(configFromEnv({ CLUB_AGENTS_PORT: '5000' }), cli.config);
    expect(config.port).toBe(0);
    expect(config.autoResume).toBe(false);
    expect(config.webDist).toBe('/srv/web');
    expect(() => resolveConfig({ host: 'localhost' } as never)).toThrow();
    expect(() => resolveConfig({ port: 70000 })).toThrow();
    expect(() => configFromArgv(['--bogus'])).toThrow();
    expect(configFromArgv(['-h']).help).toBe(true);
  });
});
