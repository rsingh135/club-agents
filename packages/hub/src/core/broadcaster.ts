/**
 * Fan-out of committed events to live subscribers (one per WebSocket session).
 * A throwing listener never affects the others or the committer.
 */
import type { HubEvent } from '@club-agents/protocol';

import type { Logger } from '../log.js';

export type EventListener = (events: readonly HubEvent[]) => void;

export class Broadcaster {
  private readonly listeners = new Set<EventListener>();
  private readonly logger: Logger | undefined;

  constructor(logger?: Logger) {
    this.logger = logger;
  }

  get size(): number {
    return this.listeners.size;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(events: readonly HubEvent[]): void {
    if (events.length === 0) return;
    for (const listener of [...this.listeners]) {
      try {
        listener(events);
      } catch (error) {
        this.logger?.error({ err: error }, 'event listener threw');
      }
    }
  }
}
