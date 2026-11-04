/**
 * `node:http` server: static SPA (with CSP), `/healthz`, Host-header check
 * (DNS rebinding) and the per-launch token file.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

import type { JsonValue } from '@club-agents/protocol';

import type { Logger } from '../log.js';

export const RUN_DIR = 'run';
export const TOKEN_BYTES = 32;

/** Accepts `127.0.0.1:<port>` (and bare `127.0.0.1` on port 80). */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  if (host === `127.0.0.1:${port}`) return true;
  return port === 80 && host === '127.0.0.1';
}

export function expectedOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function cspHeader(port: number): string {
  return [
    `default-src 'self'`,
    `connect-src 'self' ws://127.0.0.1:${port} http://127.0.0.1:${port}`,
    `img-src 'self' data: blob:`,
    `style-src 'self' 'unsafe-inline'`,
    `font-src 'self' data:`,
    `worker-src 'self' blob:`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `frame-ancestors 'none'`,
  ].join('; ');
}

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export interface HttpServerOptions {
  /** Resolved lazily so port `0` works (known after `listen`). */
  readonly port: () => number;
  readonly webDist: string | null;
  readonly health: () => JsonValue;
  readonly logger: Logger;
}

const PLACEHOLDER = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>club-agents hub</title>
<style>body{font:16px system-ui;margin:3rem auto;max-width:40rem;padding:0 1rem;color:#222}code{background:#f3f3f3;padding:.1rem .3rem}</style>
</head><body><h1>club-agents hub is running</h1>
<p>The web app has not been built. Run <code>pnpm --filter @club-agents/web build</code> or start it with <code>pnpm dev</code>.</p>
<p>Health: <a href="/healthz">/healthz</a></p></body></html>`;

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type: string,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...extra,
  });
  res.end(body);
}

/** Map a URL path onto a file under `webDist`, or `null` when it escapes / is not a file. */
export function resolveStatic(webDist: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const root = resolve(webDist);
  const candidate = resolve(root, `.${normalize(`/${decoded}`)}`);
  if (candidate !== root && !candidate.startsWith(root + sep)) return null;
  try {
    return statSync(candidate).isFile() ? candidate : null;
  } catch {
    return null;
  }
}

export function createHttpServer(options: HttpServerOptions): Server {
  const { webDist, logger } = options;
  const indexPath = webDist === null ? null : join(webDist, 'index.html');

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const port = options.port();
    if (!isAllowedHost(req.headers.host, port)) {
      send(res, 403, 'forbidden: bad Host header', 'text/plain; charset=utf-8');
      return;
    }
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'method not allowed', 'text/plain; charset=utf-8', { allow: 'GET, HEAD' });
      return;
    }
    if (url.pathname === '/healthz' || url.pathname === '/api/healthz') {
      send(res, 200, JSON.stringify(options.health()), 'application/json; charset=utf-8', {
        'cache-control': 'no-store',
      });
      return;
    }
    const csp = { 'content-security-policy': cspHeader(port) };
    if (webDist === null || indexPath === null || !existsSync(indexPath)) {
      send(res, 200, PLACEHOLDER, 'text/html; charset=utf-8', {
        ...csp,
        'cache-control': 'no-store',
      });
      return;
    }
    const file =
      resolveStatic(webDist, url.pathname) ?? (extname(url.pathname) === '' ? indexPath : null);
    if (file === null) {
      send(res, 404, 'not found', 'text/plain; charset=utf-8');
      return;
    }
    const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
    const immutable = url.pathname.startsWith('/assets/');
    const body = await readFile(file);
    send(res, 200, body, type, {
      ...csp,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  };

  return createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      logger.error({ err: error, url: req.url }, 'http handler failed');
      if (!res.headersSent) send(res, 500, 'internal error', 'text/plain; charset=utf-8');
      else res.end();
    });
  });
}

export function tokenPath(dataDir: string, port: number): string {
  return join(dataDir, RUN_DIR, `${port}.token`);
}

/** Mint the per-launch token and write it to `<dataDir>/run/<port>.token` (0600). */
export function writeRunToken(dataDir: string, port: number): string {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  const dir = join(dataDir, RUN_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(tokenPath(dataDir, port), token, { mode: 0o600, flag: 'w' });
  return token;
}

export function removeRunToken(dataDir: string, port: number): void {
  rmSync(tokenPath(dataDir, port), { force: true });
}

export function hubUrl(port: number, token: string): string {
  return `http://127.0.0.1:${port}/#t=${token}`;
}
