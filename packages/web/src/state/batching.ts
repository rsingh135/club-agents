/**
 * Event batching: incoming hub events are queued and applied with ONE store
 * `set()` per animation frame, so 300 events/s cost one React commit per frame
 * at most (and zero when nothing subscribed changes).
 */
import type { HubEvent, SeqGapError } from '@club-agents/protocol';

import type { AppStore } from './store.js';

export interface EventBatcher {
  push(events: readonly HubEvent[]): void;
  /** Apply everything queued right now (used before reconnecting). */
  flush(): void;
  /** Drop everything queued (used when a snapshot replaces the world). */
  clear(): void;
  size(): number;
  dispose(): void;
}

export interface EventBatcherOptions {
  /** Defaults to `requestAnimationFrame`, falling back to a 16ms timeout. */
  readonly schedule?: (callback: () => void) => unknown;
  readonly cancel?: (handle: unknown) => void;
  /** Called when the reducer rejected a batch because of a seq gap. */
  readonly onGap?: (gap: SeqGapError) => void;
}

function defaultSchedule(callback: () => void): unknown {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
  return setTimeout(callback, 16);
}

function defaultCancel(handle: unknown): void {
  if (typeof cancelAnimationFrame === 'function' && typeof handle === 'number') {
    cancelAnimationFrame(handle);
    return;
  }
  clearTimeout(handle as ReturnType<typeof setTimeout>);
}

export function createEventBatcher(
  store: AppStore,
  options: EventBatcherOptions = {},
): EventBatcher {
  const schedule = options.schedule ?? defaultSchedule;
  const cancel = options.cancel ?? defaultCancel;
  let queue: HubEvent[] = [];
  let handle: unknown = null;
  let disposed = false;

  const flush = (): void => {
    if (handle !== null) {
      cancel(handle);
      handle = null;
    }
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    const gap = store.getState().hub.applyEvents(batch);
    if (gap) options.onGap?.(gap);
  };

  return {
    push(events) {
      if (disposed || events.length === 0) return;
      for (const event of events) queue.push(event);
      handle ??= schedule(flush);
    },
    flush,
    clear() {
      queue = [];
      if (handle !== null) {
        cancel(handle);
        handle = null;
      }
    },
    size: () => queue.length,
    dispose() {
      disposed = true;
      this.clear();
    },
  };
}
