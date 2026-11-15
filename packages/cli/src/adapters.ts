/**
 * Agent adapters the CLI hands to `startHub`: the ACP adapter, which covers
 * every registry agent and the builtin `test-agent`.
 */
import { createAcpAdapter, type AgentAdapter, type HubConfig, type Logger } from '@club-agents/hub';

export function defaultAdapters(config: HubConfig, logger: Logger): AgentAdapter[] {
  return [createAcpAdapter(config, logger)];
}
