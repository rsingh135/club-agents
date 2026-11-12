/**
 * WebSocket client for the hub. Owns the handshake, seq-gap detection,
 * reconnect/backoff and the batcher that feeds events into the store.
 *
 * Frames are validated with the protocol schemas; anything that does not parse
 * is logged and ignored. `ack`/`err` frames are fanned out to `onFrame`
 * listeners (the `CommandClient`).
 */
import {
  PROTOCOL_VERSION,
  ServerFrameSchema,
  type ClientFrame,
  type ServerFrame,
} from '@club-agents/protocol';

import { createEventBatcher, type EventBatcher } from '../state/batching.js';
import type { AppStore } from '../state/store.js';

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
}

export type WebSocketCtor = new (url: string) => WebSocketLike;

const WS_OPEN = 1;

export interface BackoffOptions {
  readonly baseMs: number;
  readonly maxMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { baseMs: 500, maxMs: 15_000 };

export interface HubSocketOptions {
  readonly store: AppStore;
  readonly url: string;
  readonly token: string;
  readonly clientId: string;
  readonly WebSocket?: WebSocketCtor;
  readonly backoff?: BackoffOptions;
  /** Keepalive interval; 0 disables. */
  readonly pingIntervalMs?: number;
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
  readonly setInterval?: (fn: () => void, ms: number) => unknown;
  readonly clearInterval?: (handle: unknown) => void;
  readonly batcher?: EventBatcher;
  readonly log?: (message: string, data?: unknown) => void;
}

export type Unsubscribe = () => void;

export function backoffDelay(attempt: number, options: BackoffOptions = DEFAULT_BACKOFF): number {
  if (attempt <= 0) return 0;
  return Math.min(options.maxMs, options.baseMs * 2 ** (attempt - 1));
}

export class HubSocket {
  private readonly store: AppStore;
  private readonly url: string;
  private readonly token: string;
  private readonly clientId: string;
  private readonly WebSocketImpl: WebSocketCtor;
  private readonly backoff: BackoffOptions;
  private readonly pingIntervalMs: number;
  private readonly timers: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
  private readonly batcher: EventBatcher;
  private readonly log: (message: string, data?: unknown) => void;

  private readonly frameListeners = new Set<(frame: ServerFrame) => void>();
  private readonly disconnectListeners = new Set<(reason: string) => void>();

  private ws: WebSocketLike | null = null;
  private attempt = 0;
  private reconnectTimer: unknown = null;
  private pingTimer: unknown = null;
  private stopped = true;
  /** Next event seq we expect from the server, or null before the first sync. */
  private nextSeq: number | null = null;
  /** Set after a seq gap: the next `hello` asks for a full snapshot. */
  private forceSnapshot = false;
  /**
   * Set by `resync()`: the close it triggers reconnects with no delay. Consumed
   * by that one close, so later failures fall back to normal backoff.
   */
  private immediateRetry = false;
  /** `hello.afterSeq` of the connection in flight (to interpret `welcome`). */
  private helloAfterSeq: number | null = null;

  constructor(options: HubSocketOptions) {
    this.store = options.store;
    this.url = options.url;
    this.token = options.token;
    this.clientId = options.clientId;
    this.WebSocketImpl = options.WebSocket ?? WebSocket;
    this.backoff = options.backoff ?? DEFAULT_BACKOFF;
    this.pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.timers = {
      setTimeout: options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimeout:
        options.clearTimeout ??
        ((handle) => {
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        }),
      setInterval: options.setInterval ?? ((fn, ms) => setInterval(fn, ms)),
      clearInterval:
        options.clearInterval ??
        ((handle) => {
          clearInterval(handle as ReturnType<typeof setInterval>);
        }),
    };
    this.log =
      options.log ??
      ((message, data) => {
        console.warn(`[hub-socket] ${message}`, data ?? '');
      });
    this.batcher =
      options.batcher ??
      createEventBatcher(this.store, {
        onGap: (gap) => {
          this.log('reducer seq gap', gap.message);
          this.resync();
        },
      });
  }

  /** True while a reconnect loop is active (not necessarily open). */
  get active(): boolean {
    return !this.stopped;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WS_OPEN;
  }

  connect(): void {
    this.stopped = false;
    this.open();
  }

  /** Stop for good: no reconnects, pending commands fail. */
  close(): void {
    this.stopped = true;
    this.clearReconnect();
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close(1000, 'client closed');
      this.batcher.flush();
      this.emitDisconnect('closed');
    }
    this.store.getState().hub.setConnection({ status: 'offline' });
  }

  /** Send a frame; false when the socket is not open. */
  send(frame: ClientFrame): boolean {
    const ws = this.ws;
    if (ws?.readyState !== WS_OPEN) return false;
    ws.send(JSON.stringify(frame));
    return true;
  }

  onFrame(listener: (frame: ServerFrame) => void): Unsubscribe {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onDisconnect(listener: (reason: string) => void): Unsubscribe {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  /** Drop the connection and come back asking for a fresh snapshot. */
  resync(reason = 'seq gap'): void {
    this.forceSnapshot = true;
    this.batcher.clear();
    const ws = this.ws;
    if (ws) {
      // Nothing more from this socket may touch the world: frames already in
      // flight belong to the stream we just decided not to trust.
      ws.onmessage = null;
      // Closing triggers `onclose`, which reconnects once with no delay.
      this.attempt = 0;
      this.immediateRetry = true;
      ws.close(4000, reason);
    } else if (!this.stopped) {
      this.scheduleReconnect(0);
    }
  }

  // ---------------------------------------------------------------------------

  private open(): void {
    this.clearReconnect();
    const connection = this.store.getState().hub.connection;
    this.store.getState().hub.setConnection({
      status: this.attempt === 0 && connection.hubId === null ? 'connecting' : 'reconnecting',
      attempt: this.attempt,
    });
    let ws: WebSocketLike;
    try {
      ws = new this.WebSocketImpl(this.url);
    } catch (error) {
      this.log('WebSocket constructor failed', error);
      this.onClosed(1006, 'constructor failed');
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.onOpened();
    };
    ws.onmessage = (ev) => {
      this.onMessage(ev.data);
    };
    ws.onerror = () => {
      /* the close event that follows carries the reason */
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.onClosed(ev.code, ev.reason);
    };
  }

  private onOpened(): void {
    const afterSeq = this.forceSnapshot ? null : this.store.getState().hub.lastSeq || null;
    this.forceSnapshot = false;
    this.helloAfterSeq = afterSeq;
    this.store.getState().hub.setConnection({ status: 'syncing' });
    this.send({ type: 'hello', token: this.token, afterSeq, clientId: this.clientId });
    this.startPing();
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') {
      this.log('non-text frame ignored');
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      this.log('frame is not JSON');
      return;
    }
    const parsed = ServerFrameSchema.safeParse(raw);
    if (!parsed.success) {
      this.log('frame failed validation', parsed.error.issues);
      return;
    }
    this.handleFrame(parsed.data);
  }

  private handleFrame(frame: ServerFrame): void {
    const hub = this.store.getState().hub;
    switch (frame.type) {
      case 'welcome': {
        if (frame.protocolVersion !== PROTOCOL_VERSION) {
          hub.setConnection({
            status: 'protocol_mismatch',
            hubId: frame.hubId,
            lastError: `hub speaks protocol v${frame.protocolVersion}, this UI v${PROTOCOL_VERSION}`,
          });
          this.stopped = true;
          this.ws?.close(1002, 'protocol mismatch');
          return;
        }
        this.attempt = 0;
        const afterSeq = this.helloAfterSeq;
        const knownHub = hub.connection.hubId;
        if (afterSeq !== null && knownHub !== null && frame.hubId !== knownHub) {
          // A different hub (e.g. restarted with a fresh database): its seqs
          // number a different event log, so a delta cannot continue our world.
          this.log('hub identity changed; resyncing', { was: knownHub, now: frame.hubId });
          this.resync('hub changed');
          return;
        }
        // Exactly caught up: no frame follows until something new happens. A
        // client ahead of the hub (`afterSeq > headSeq`) gets a snapshot, so it
        // stays `syncing` until that lands.
        const caughtUp = afterSeq !== null && afterSeq === frame.headSeq;
        if (afterSeq !== null && caughtUp) this.nextSeq = afterSeq + 1;
        hub.setConnection({
          status: caughtUp ? 'open' : 'syncing',
          attempt: 0,
          hubId: frame.hubId,
          headSeq: frame.headSeq,
          lastError: null,
          defaultCwd: frame.defaultCwd ?? null,
        });
        return;
      }
      case 'snapshot': {
        this.batcher.clear();
        hub.applySnapshot(frame.world);
        this.nextSeq = frame.seq + 1;
        hub.setConnection({ status: 'open', headSeq: frame.seq, lastError: null });
        return;
      }
      case 'events': {
        if (this.nextSeq === null) {
          // Delta resume: the first event tells us where the server picked up.
          const first = frame.events[0];
          if (first && first.seq !== hub.lastSeq + 1) {
            this.log('delta does not continue our world', { have: hub.lastSeq, got: first.seq });
            this.resync();
            return;
          }
          this.nextSeq = hub.lastSeq + 1;
        }
        for (const event of frame.events) {
          if (event.seq !== this.nextSeq) {
            this.log('seq gap', { expected: this.nextSeq, got: event.seq });
            this.resync();
            return;
          }
          this.nextSeq += 1;
        }
        this.batcher.push(frame.events);
        if (hub.connection.status !== 'open') {
          hub.setConnection({ status: 'open', lastError: null });
        }
        return;
      }
      case 'ack':
        this.emitFrame(frame);
        return;
      case 'err': {
        if (frame.commandId !== undefined) {
          this.emitFrame(frame);
          return;
        }
        if (frame.code === 'unauthorized') {
          hub.setConnection({ status: 'unauthorized', lastError: frame.message });
          this.stopped = true;
          return;
        }
        if (frame.code === 'shutting_down') {
          hub.setConnection({ lastError: 'hub is shutting down' });
          return;
        }
        this.log(`hub error ${frame.code}`, frame.message);
        hub.setConnection({ lastError: `${frame.code}: ${frame.message}` });
        return;
      }
      case 'pong':
        return;
    }
  }

  private onClosed(code: number, reason: string): void {
    this.stopPing();
    this.batcher.flush();
    this.nextSeq = null;
    this.emitDisconnect(reason || `closed (${code})`);
    const hub = this.store.getState().hub;
    if (this.stopped) {
      const status = hub.connection.status;
      if (status !== 'unauthorized' && status !== 'protocol_mismatch') {
        hub.setConnection({ status: 'offline' });
      }
      return;
    }
    if (code === 1013) {
      // Backpressure: the hub dropped us on purpose; our seq is intact.
      hub.setConnection({ lastError: 'hub closed the socket (backpressure)' });
    }
    this.attempt += 1;
    hub.setConnection({ status: 'reconnecting', attempt: this.attempt });
    const immediate = this.immediateRetry;
    this.immediateRetry = false;
    this.scheduleReconnect(immediate ? 0 : backoffDelay(this.attempt, this.backoff));
  }

  private scheduleReconnect(delayMs: number): void {
    this.clearReconnect();
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.open();
    }, delayMs);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      this.timers.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startPing(): void {
    this.stopPing();
    if (this.pingIntervalMs <= 0) return;
    this.pingTimer = this.timers.setInterval(() => {
      this.send({ type: 'ping' });
    }, this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      this.timers.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private emitFrame(frame: ServerFrame): void {
    for (const listener of this.frameListeners) listener(frame);
  }

  private emitDisconnect(reason: string): void {
    for (const listener of this.disconnectListeners) listener(reason);
  }
}
