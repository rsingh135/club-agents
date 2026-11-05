/**
 * Agent adapters the CLI hands to `startHub`.
 *
 * `@club-agents/hub` does not export an ACP adapter factory yet; until it
 * does, the hub boots with no adapters and `agent.spawn` answers
 * `not_supported`. Wiring the real adapter is a one-line change here.
 */
import type { AgentAdapter, HubConfig, Logger } from '@club-agents/hub';

export function defaultAdapters(_config: HubConfig, _logger: Logger): AgentAdapter[] {
  return [];
}
