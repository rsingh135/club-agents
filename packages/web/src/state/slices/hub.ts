/**
 * `hub` slice: the domain `World` (produced only by the shared protocol
 * reducer), the last applied seq and the connection state owned by `net`.
 */
import { emptyWorld, reduce, SeqGapError, type HubEvent, type World } from '@club-agents/protocol';
import type { StoreApi } from 'zustand/vanilla';

import type { UiSlice } from './ui.js';

export type ConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'syncing'
  | 'open'
  | 'reconnecting'
  | 'offline'
  | 'unauthorized'
  | 'protocol_mismatch'
  | 'fixture';

export interface ConnectionState {
  status: ConnectionStatus;
  /** Reconnect attempt number; 0 once connected. */
  attempt: number;
  hubId: string | null;
  headSeq: number | null;
  lastError: string | null;
  /** The hub's suggested working directory for new agents (its launch folder). */
  defaultCwd: string | null;
  /** When `status` last changed (ms epoch). */
  since: number;
}

export interface HubSlice {
  world: World;
  /** Equal to `world.seq`; kept explicit so `hello.afterSeq` reads one field. */
  lastSeq: number;
  /** Count of snapshots applied; lets listeners tell a world replacement from live events. */
  snapshots: number;
  connection: ConnectionState;
  applySnapshot(world: World): void;
  /**
   * Reduce a contiguous batch in one `set()`. Stops at the first seq gap and
   * returns it (the world keeps everything applied before the gap).
   */
  applyEvents(events: readonly HubEvent[]): SeqGapError | null;
  setConnection(patch: Partial<ConnectionState>): void;
}

export const EVENT_RING_SIZE = 500;

export interface HubSliceOptions {
  readonly world?: World;
  readonly now?: () => number;
}

/** The part of the app state this slice reads and writes (it mirrors events into `ui.eventRing`). */
export interface HubSliceHost {
  hub: HubSlice;
  ui: UiSlice;
}

export function createHubSlice(
  set: StoreApi<HubSliceHost>['setState'],
  get: StoreApi<HubSliceHost>['getState'],
  options: HubSliceOptions = {},
): HubSlice {
  const now = options.now ?? Date.now;
  const world = options.world ?? emptyWorld();
  return {
    world,
    lastSeq: world.seq,
    snapshots: 0,
    connection: {
      status: 'idle',
      attempt: 0,
      hubId: null,
      headSeq: null,
      lastError: null,
      defaultCwd: null,
      since: now(),
    },

    applySnapshot(next) {
      set((state) => ({
        hub: { ...state.hub, world: next, lastSeq: next.seq, snapshots: state.hub.snapshots + 1 },
        ui: state.ui.eventRing.length > 0 ? { ...state.ui, eventRing: [] } : state.ui,
      }));
    },

    applyEvents(events) {
      if (events.length === 0) return null;
      const state = get();
      let next = state.hub.world;
      let gap: SeqGapError | null = null;
      let applied = 0;
      for (const event of events) {
        try {
          next = reduce(next, event);
          applied += 1;
        } catch (error) {
          if (error instanceof SeqGapError) {
            gap = error;
            break;
          }
          throw error;
        }
      }
      const collect = state.ui.openPanel === 'inspector';
      set((current) => {
        let ui = current.ui;
        if (collect) {
          const ring = [...current.ui.eventRing, ...events.slice(0, applied)];
          ui = {
            ...current.ui,
            eventRing: ring.length > EVENT_RING_SIZE ? ring.slice(-EVENT_RING_SIZE) : ring,
          };
        }
        return { hub: { ...current.hub, world: next, lastSeq: next.seq }, ui };
      });
      return gap;
    },

    setConnection(patch) {
      set((state) => {
        const statusChanged =
          patch.status !== undefined && patch.status !== state.hub.connection.status;
        return {
          hub: {
            ...state.hub,
            connection: {
              ...state.hub.connection,
              ...patch,
              since: statusChanged ? now() : state.hub.connection.since,
            },
          },
        };
      });
    },
  };
}
