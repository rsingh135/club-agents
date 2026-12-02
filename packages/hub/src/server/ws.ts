/**
 * WebSocket upgrade handling on `/ws`: Origin / Host checks, one
 * `SocketTransport` per connection with an outbound queue that closes the
 * socket with 1013 when `bufferedAmount` passes the backpressure limit.
 */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

import { WS_BACKPRESSURE_BYTES, type ServerFrame } from '@club-agents/protocol';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

import type { Logger } from '../log.js';
import { expectedOrigin, isAllowedHost } from './http.js';

export const WS_PATH = '/ws';
/** Close code: "try again later" (backpressure). */
export const CLOSE_OVERLOADED = 1013;
export const CLOSE_GOING_AWAY = 1001;
/** Application close codes (4000-4999). */
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_BAD_FRAME = 4400;
/** No `hello` inside the authentication window: nothing was refused, the client may retry. */
export const CLOSE_HELLO_TIMEOUT = 4408;

export interface SocketTransport {
  readonly remote: string;
  /** Origin header as received (undefined when absent). */
  readonly origin: string | undefined;
  send(frame: ServerFrame): void;
  close(code: number, reason: string): void;
  readonly isOpen: boolean;
}

export interface SocketHandlers {
  onMessage(data: string): void;
  onClose(code: number, reason: string): void;
}

export interface WsServerOptions {
  readonly server: Server;
  readonly port: () => number;
  readonly logger: Logger;
  readonly onConnection: (transport: SocketTransport) => SocketHandlers;
  readonly backpressureBytes?: number;
  readonly path?: string;
}

/**
 * Upgrade policy: path must be `/ws`; Host must be `127.0.0.1:<port>`;
 * Origin, when present, must equal `http://127.0.0.1:<port>` exactly. A
 * missing Origin (non-browser client) is admitted and gated by the `hello`
 * token.
 */
export function upgradeAllowed(
  req: IncomingMessage,
  port: number,
  path = WS_PATH,
): { ok: true } | { ok: false; reason: string } {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  if (url.pathname !== path) return { ok: false, reason: 'not found' };
  if (!isAllowedHost(req.headers.host, port)) return { ok: false, reason: 'bad Host header' };
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== expectedOrigin(port))
    return { ok: false, reason: 'bad Origin' };
  return { ok: true };
}

class OutboundQueue implements SocketTransport {
  readonly remote: string;
  readonly origin: string | undefined;
  private readonly ws: WebSocket;
  private readonly limit: number;
  private readonly queue: string[] = [];
  private scheduled = false;

  constructor(ws: WebSocket, remote: string, origin: string | undefined, limit: number) {
    this.ws = ws;
    this.remote = remote;
    this.origin = origin;
    this.limit = limit;
  }

  get isOpen(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(frame: ServerFrame): void {
    if (!this.isOpen) return;
    this.queue.push(JSON.stringify(frame));
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.drain();
    });
  }

  /** Flush what is queued (so a final `err` reaches the client), then close. */
  close(code: number, reason: string): void {
    this.drain();
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(code, reason);
    }
  }

  private drain(): void {
    while (this.queue.length > 0) {
      if (!this.isOpen) {
        this.queue.length = 0;
        return;
      }
      const data = this.queue.shift();
      if (data === undefined) return;
      if (this.ws.bufferedAmount + data.length > this.limit) {
        this.queue.length = 0;
        this.ws.close(CLOSE_OVERLOADED, 'backpressure');
        return;
      }
      this.ws.send(data);
    }
  }
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export function attachWebSocketServer(options: WsServerOptions): WebSocketServer {
  const { server, logger } = options;
  const limit = options.backpressureBytes ?? WS_BACKPRESSURE_BYTES;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const verdict = upgradeAllowed(req, options.port(), options.path);
    if (!verdict.ok) {
      logger.warn(
        { reason: verdict.reason, origin: req.headers.origin, host: req.headers.host },
        'upgrade refused',
      );
      const status = verdict.reason === 'not found' ? 404 : 403;
      socket.write(
        `HTTP/1.1 ${status} ${status === 404 ? 'Not Found' : 'Forbidden'}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`,
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const remote = `${req.socket.remoteAddress ?? '?'}:${String(req.socket.remotePort ?? '?')}`;
      const transport = new OutboundQueue(ws, remote, req.headers.origin, limit);
      const handlers = options.onConnection(transport);
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          transport.close(CLOSE_BAD_FRAME, 'binary frames not supported');
          return;
        }
        handlers.onMessage(rawDataToString(data));
      });
      ws.on('close', (code, reason) => {
        handlers.onClose(code, reason.toString());
      });
      ws.on('error', (error) => {
        logger.debug({ err: error, remote }, 'socket error');
      });
    });
  });

  return wss;
}
