/**
 * One WebSocket client. Handshake: `hello{token, afterSeq, clientId}` within
 * {@link AUTH_TIMEOUT_MS} → `welcome` → catch-up (`events` frames of at most
 * `EVENTS_PER_FRAME` when `afterSeq` is retained, else `snapshot`) → live
 * events. Then `cmd` → `ack`/`err`, `ping` → `pong`.
 */
import { timingSafeEqual } from 'node:crypto';

import {
  ClientFrameSchema,
  EVENTS_PER_FRAME,
  PROTOCOL_VERSION,
  type ClientFrameOf,
  type HubErrorCode,
  type HubEvent,
} from '@club-agents/protocol';
import { z } from 'zod';

import type { HubPort } from '../core/hub.js';
import type { Logger } from '../log.js';
import { CLOSE_HELLO_TIMEOUT, CLOSE_UNAUTHORIZED, type SocketTransport } from './ws.js';

export const AUTH_TIMEOUT_MS = 5000;

export interface SessionOptions {
  readonly token: string;
  readonly logger: Logger;
  readonly authTimeoutMs?: number;
  readonly eventsPerFrame?: number;
  /** Sent in `welcome` as the spawn dialog's suggested working directory. */
  readonly defaultCwd?: string;
}

export function tokenMatches(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class ClientSession {
  readonly transport: SocketTransport;
  private readonly hub: HubPort;
  private readonly token: string;
  private readonly logger: Logger;
  private readonly eventsPerFrame: number;
  private readonly defaultCwd: string | undefined;
  private authTimer: ReturnType<typeof setTimeout> | null;
  private unsubscribe: (() => void) | null = null;
  private authenticated = false;
  private closed = false;
  /** Last seq delivered to this client; live events at or below are skipped. */
  private deliveredSeq = 0;
  clientId: string | null = null;

  constructor(transport: SocketTransport, hub: HubPort, options: SessionOptions) {
    this.transport = transport;
    this.hub = hub;
    this.token = options.token;
    this.logger = options.logger;
    this.eventsPerFrame = options.eventsPerFrame ?? EVENTS_PER_FRAME;
    this.defaultCwd = options.defaultCwd;
    this.authTimer = setTimeout(() => {
      this.authTimer = null;
      if (this.authenticated) return;
      // Not a refusal: a page that was slow to start (a busy machine, a
      // software renderer) still holds a valid token, so it must be free to
      // reconnect. `unauthorized` is terminal for the client.
      this.logger.info({ remote: this.transport.remote }, 'no hello in time, closing client');
      this.close(CLOSE_HELLO_TIMEOUT, 'hello timeout');
    }, options.authTimeoutMs ?? AUTH_TIMEOUT_MS);
  }

  get isAuthenticated(): boolean {
    return this.authenticated;
  }

  onMessage(data: string): void {
    if (this.closed) return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      this.fail('bad_frame', 'invalid JSON', !this.authenticated);
      return;
    }
    const parsed = ClientFrameSchema.safeParse(json);
    if (!parsed.success) {
      this.fail('bad_frame', z.prettifyError(parsed.error), !this.authenticated);
      return;
    }
    const frame = parsed.data;
    if (!this.authenticated) {
      if (frame.type !== 'hello') {
        this.fail('unauthorized', 'hello required', true);
        return;
      }
      this.onHello(frame);
      return;
    }
    switch (frame.type) {
      case 'hello':
        this.fail('bad_frame', 'already authenticated', false);
        return;
      case 'ping':
        this.transport.send({ type: 'pong' });
        return;
      case 'cmd':
        void this.hub.execute(frame.commandId, frame.cmd).then((outcome) => {
          if (this.closed) return;
          if (outcome.type === 'ack') {
            this.transport.send({
              type: 'ack',
              commandId: frame.commandId,
              result: outcome.result,
            });
          } else {
            this.transport.send({
              type: 'err',
              commandId: frame.commandId,
              code: outcome.code,
              message: outcome.message,
            });
          }
        });
        return;
    }
  }

  onClose(): void {
    this.closed = true;
    if (this.authTimer !== null) clearTimeout(this.authTimer);
    this.authTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Server-initiated close (shutdown). */
  close(code: number, reason: string): void {
    this.transport.close(code, reason);
    this.onClose();
  }

  private onHello(frame: ClientFrameOf<'hello'>): void {
    if (!tokenMatches(this.token, frame.token)) {
      this.fail('unauthorized', 'bad token', true);
      return;
    }
    this.authenticated = true;
    this.clientId = frame.clientId;
    if (this.authTimer !== null) clearTimeout(this.authTimer);
    this.authTimer = null;

    // Subscribe first, then catch up synchronously: nothing can be committed
    // in between, and live events at or below `deliveredSeq` are skipped.
    this.unsubscribe = this.hub.subscribe((events) => {
      this.onLive(events);
    });
    this.transport.send({
      type: 'welcome',
      hubId: this.hub.hubId,
      protocolVersion: PROTOCOL_VERSION,
      headSeq: this.hub.headSeq,
      ...(this.defaultCwd !== undefined && { defaultCwd: this.defaultCwd }),
    });
    this.catchUp(frame.afterSeq);
    this.logger.debug(
      { clientId: this.clientId, afterSeq: frame.afterSeq, deliveredSeq: this.deliveredSeq },
      'client joined',
    );
  }

  private catchUp(afterSeq: number | null): void {
    const head = this.hub.headSeq;
    if (afterSeq === null || afterSeq > head) {
      this.sendSnapshot();
      return;
    }
    let cursor = afterSeq;
    while (cursor < head) {
      const chunk = this.hub.eventsAfter(cursor, this.eventsPerFrame);
      if (chunk === null || chunk.length === 0) {
        this.sendSnapshot();
        return;
      }
      this.transport.send({ type: 'events', events: chunk });
      cursor = chunk[chunk.length - 1]?.seq ?? head;
    }
    this.deliveredSeq = cursor;
  }

  private sendSnapshot(): void {
    const world = this.hub.world;
    this.transport.send({ type: 'snapshot', seq: world.seq, world });
    this.deliveredSeq = world.seq;
  }

  private onLive(events: readonly HubEvent[]): void {
    if (this.closed) return;
    const fresh = events.filter((event) => event.seq > this.deliveredSeq);
    if (fresh.length === 0) return;
    for (let i = 0; i < fresh.length; i += this.eventsPerFrame) {
      this.transport.send({ type: 'events', events: fresh.slice(i, i + this.eventsPerFrame) });
    }
    this.deliveredSeq = fresh[fresh.length - 1]?.seq ?? this.deliveredSeq;
  }

  private fail(code: HubErrorCode, message: string, close: boolean): void {
    this.transport.send({ type: 'err', code, message });
    if (close) {
      this.logger.info({ remote: this.transport.remote, code, message }, 'closing client');
      this.close(CLOSE_UNAUTHORIZED, code);
    }
  }
}
