import { AcpAdapter, resolveConfig, silentLogger } from '@club-agents/hub';
import { describe, expect, it } from 'vitest';

import { defaultAdapters } from './adapters.js';
import { productionStartDeps } from './start.js';

describe('defaultAdapters', () => {
  it('gives the production hub the ACP adapter so agent.spawn works', () => {
    const config = resolveConfig({ dataDir: '/tmp/club-agents-adapters-test', webDist: null });
    const adapters = defaultAdapters(config, silentLogger());
    expect(adapters).toHaveLength(1);
    expect(adapters[0]).toBeInstanceOf(AcpAdapter);
    expect(adapters[0]?.id).toBe('acp');
  });

  it('is what the production start deps use', () => {
    expect(productionStartDeps().adapters).toBe(defaultAdapters);
  });
});
