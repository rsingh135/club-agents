/**
 * Test support: a minimal, lenient JSON-RPC 2.0 client over a child process's
 * stdio. Hand-rolled on purpose so the bin is exercised exactly as any ACP
 * client would, independent of the SDK and of the hub. Non-JSON lines are
 * collected in `garbage` instead of failing. Not shipped (tsconfig.build.json
 * excludes `__fixtures__`).
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BIN_TS = fileURLToPath(new URL('../bin.ts', import.meta.url));

export const scriptPath = (name: string): string =>
  fileURLToPath(new URL(`../../scripts/${name}.json`, import.meta.url));

export interface RpcNotification {
  method: string;
  params: unknown;
}

export interface IncomingRequest {
  id: number | string;
  method: string;
  params: unknown;
  respond(result: unknown): void;
  respondError(code: number, message: string): void;
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

interface Pending {
  resolve(value: unknown): void;
  reject(err: Error): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class StdioRpcClient {
  readonly notifications: RpcNotification[] = [];
  readonly garbage: string[] = [];
  readonly stderr: string[] = [];
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly incoming: IncomingRequest[] = [];
  private readonly waiters: Array<() => boolean> = [];

  constructor(private readonly child: ChildProcessByStdio<Writable, Readable, Readable>) {
    createInterface({ input: child.stdout }).on('line', (line) => {
      this.onLine(line);
    });
    createInterface({ input: child.stderr }).on('line', (line) => this.stderr.push(line));
    this.exited = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        for (const p of this.pending.values())
          p.reject(new Error(`agent exited (${String(code)})`));
        this.pending.clear();
        resolve({ code, signal });
        this.wake();
      });
    });
  }

  /** Spawns `src/bin.ts` through tsx with a bundled script name or an absolute `.json` path. */
  static spawn(script: string, extraArgs: string[] = []): StdioRpcClient {
    const file = script.endsWith('.json') ? script : scriptPath(script);
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', BIN_TS, '--script', file, ...extraArgs],
      { cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    return new StdioRpcClient(child);
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  /** Resolves with the next unanswered agent→client request for `method`. */
  nextRequest(method: string, timeoutMs = 5000): Promise<IncomingRequest> {
    return this.waitFor(() => {
      const index = this.incoming.findIndex((r) => r.method === method);
      if (index === -1) return undefined;
      const [req] = this.incoming.splice(index, 1);
      return req;
    }, timeoutMs);
  }

  /** Resolves once some notification satisfies `pred` (checked over all received so far). */
  waitForNotification(
    pred: (n: RpcNotification) => boolean,
    timeoutMs = 5000,
  ): Promise<RpcNotification> {
    return this.waitFor(() => this.notifications.find(pred), timeoutMs);
  }

  /** `session/update` payloads received so far, in order. */
  updates(): Array<Record<string, unknown>> {
    return this.notifications
      .filter((n) => n.method === 'session/update')
      .map((n) => (isRecord(n.params) && isRecord(n.params['update']) ? n.params['update'] : {}));
  }

  close(): void {
    this.child.stdin.end();
  }

  kill(): void {
    this.child.kill('SIGKILL');
  }

  private send(message: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.garbage.push(line);
      return;
    }
    if (!isRecord(message)) {
      this.garbage.push(line);
      return;
    }
    const { id, method } = message;
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') {
        const reqId = id;
        this.incoming.push({
          id: reqId,
          method,
          params: message['params'],
          respond: (result) => {
            this.send({ jsonrpc: '2.0', id: reqId, result });
          },
          respondError: (code, msg) => {
            this.send({ jsonrpc: '2.0', id: reqId, error: { code, message: msg } });
          },
        });
      } else {
        this.notifications.push({ method, params: message['params'] });
      }
    } else if (typeof id === 'number') {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      const error = message['error'];
      if (isRecord(error)) {
        pending.reject(
          new RpcError(
            typeof error['code'] === 'number' ? error['code'] : -1,
            typeof error['message'] === 'string' ? error['message'] : 'rpc error',
            error['data'],
          ),
        );
      } else {
        pending.resolve(message['result']);
      }
    }
    // Responses with `id: null` (parse errors etc.) are ignored: nothing awaits them.
    this.wake();
  }

  private waitFor<T>(probe: () => T | undefined, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out after ${String(timeoutMs)}ms waiting for condition`));
      }, timeoutMs);
      const attempt = (): boolean => {
        const value = probe();
        if (value === undefined) return false;
        clearTimeout(timer);
        resolve(value);
        return true;
      };
      if (!attempt()) this.waiters.push(attempt);
    });
  }

  private wake(): void {
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const waiter = this.waiters[i];
      if (waiter?.()) this.waiters.splice(i, 1);
    }
  }
}
