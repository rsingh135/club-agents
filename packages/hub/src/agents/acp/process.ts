/**
 * The agent subprocess: spawn from a `LaunchSpec`, expose stdio as an ACP
 * {@link Stream}, detect exit, and keep stderr diagnosable.
 *
 * - stdout: newline-delimited JSON-RPC. Lines that are not JSON objects
 *   (banners, stray prints) never reach the SDK; they go to `onStdoutNoise`.
 * - stderr: appended to a rotating file (`<logsDir>/<agentId>.log`,
 *   {@link LOG_FILE_MAX_BYTES} × {@link LOG_FILE_KEEP}) and a
 *   {@link STDERR_RING_SIZE}-line ring (`recentStderr()`), and forwarded line
 *   by line to `onStderrLine` (→ hub log + the manager's `agent.getLogs` ring).
 * - exit: `exited` resolves exactly once, also when the spawn itself fails.
 * - The child runs in its own process group so `kill` reaches what `npx`
 *   starts underneath it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

import { ndJsonStream, type Stream } from '@agentclientprotocol/sdk';
import type { AgentKind, LaunchSpec } from '@club-agents/protocol';

export const LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_FILE_KEEP = 3;
export const STDERR_RING_SIZE = 200;

export interface ProcessExit {
  readonly exitCode: number | null;
  readonly signal: string | null;
}

/** What the handle needs from a process; `acp-handle.test.ts` fakes it in-process. */
export interface AgentProcessLike {
  readonly pid: number | undefined;
  readonly stream: Stream;
  readonly exited: Promise<ProcessExit>;
  readonly hasExited: boolean;
  /** Set when the process could not be spawned at all (ENOENT, EACCES, ...). */
  readonly spawnError: Error | null;
  recentStderr(lines?: number): string[];
  /** Resolves with the exit, or `null` when the process is still alive after `ms`. */
  waitExit(ms: number): Promise<ProcessExit | null>;
  /** Close stdin, then SIGTERM, then SIGKILL; resolves once the process is gone. */
  terminate(graceMs: number): Promise<ProcessExit>;
  kill(signal: NodeJS.Signals): boolean;
}

/** Executable + args for a kind's launch spec (`npx -y <pkg> …` / binary / command). */
export function launchCommand(launch: LaunchSpec): { cmd: string; args: string[] } {
  switch (launch.type) {
    case 'npx':
      return { cmd: 'npx', args: ['-y', launch.package, ...launch.args] };
    case 'binary':
    case 'command':
      return { cmd: launch.cmd, args: [...launch.args] };
  }
}

/** Incremental UTF-8 line splitter (handles multi-byte characters across chunks). */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8');
  private rest = '';

  push(chunk: Buffer): string[] {
    const text = this.rest + this.decoder.write(chunk);
    const parts = text.split('\n');
    this.rest = parts.pop() ?? '';
    return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  }

  flush(): string | null {
    const tail = this.rest + this.decoder.end();
    this.rest = '';
    return tail.length > 0 ? tail : null;
  }
}

export interface RotatingLogFileOptions {
  readonly maxBytes?: number;
  /** Total files kept: the live one plus `.1 … .(keep-1)`. */
  readonly keep?: number;
  readonly onError?: (error: unknown) => void;
}

/** Append-only text log with size-based rotation (`x.log` → `x.log.1` → `x.log.2`). */
export class RotatingLogFile {
  readonly path: string;
  private readonly maxBytes: number;
  private readonly keep: number;
  private readonly onError: ((error: unknown) => void) | undefined;
  private size: number | null = null;
  private disabled = false;

  constructor(path: string, options: RotatingLogFileOptions = {}) {
    this.path = path;
    this.maxBytes = options.maxBytes ?? LOG_FILE_MAX_BYTES;
    this.keep = Math.max(1, options.keep ?? LOG_FILE_KEEP);
    this.onError = options.onError;
  }

  append(line: string): void {
    if (this.disabled) return;
    const data = line.endsWith('\n') ? line : `${line}\n`;
    const bytes = Buffer.byteLength(data, 'utf8');
    try {
      if (this.size === null) {
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
        this.size = existsSync(this.path) ? statSync(this.path).size : 0;
      }
      if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate();
      appendFileSync(this.path, data, { mode: 0o600 });
      this.size += bytes;
    } catch (error) {
      this.disabled = true;
      this.onError?.(error);
    }
  }

  private rotate(): void {
    const oldest = `${this.path}.${String(this.keep - 1)}`;
    if (this.keep > 1 && existsSync(oldest)) unlinkSync(oldest);
    for (let i = this.keep - 1; i >= 1; i -= 1) {
      const from = i === 1 ? this.path : `${this.path}.${String(i - 1)}`;
      if (existsSync(from)) renameSync(from, `${this.path}.${String(i)}`);
    }
    if (this.keep === 1 && existsSync(this.path)) unlinkSync(this.path);
    this.size = 0;
  }
}

export interface SpawnAgentProcessOptions {
  readonly kind: AgentKind;
  readonly cwd: string;
  /** Rotating stderr log; `null` disables the file. */
  readonly logFile: string | null;
  readonly onStderrLine?: (line: string) => void;
  readonly onStdoutNoise?: (line: string) => void;
  readonly onLogError?: (error: unknown) => void;
  readonly env?: NodeJS.ProcessEnv;
}

const TEXT_ENCODER = new TextEncoder();

export class AgentProcess implements AgentProcessLike {
  readonly stream: Stream;
  readonly exited: Promise<ProcessExit>;
  private readonly child: ChildProcess;
  private readonly stdin: NodeJS.WritableStream;
  private readonly ring: string[] = [];
  private exit: ProcessExit | null = null;
  private error: Error | null = null;

  constructor(options: SpawnAgentProcessOptions) {
    const { cmd, args } = launchCommand(options.kind.launch);
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: { ...(options.env ?? process.env), ...options.kind.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    this.child = child;
    this.stdin = child.stdin;

    const logFile =
      options.logFile === null
        ? null
        : new RotatingLogFile(options.logFile, {
            ...(options.onLogError !== undefined && { onError: options.onLogError }),
          });

    this.exited = new Promise<ProcessExit>((resolve) => {
      let settled = false;
      const settle = (exit: ProcessExit): void => {
        if (settled) return;
        settled = true;
        this.exit = exit;
        resolve(exit);
      };
      child.once('exit', (code, signal) => {
        settle({ exitCode: code, signal });
      });
      child.once('error', (error) => {
        this.error = error;
        const tail = `spawn failed: ${error.message}`;
        this.pushStderr(tail);
        options.onStderrLine?.(tail);
        logFile?.append(tail);
        // 'exit' never fires when the spawn itself fails.
        settle({ exitCode: null, signal: null });
      });
    });

    // --- stderr -----------------------------------------------------------------
    const stderrLines = new LineSplitter();
    const onStderr = (line: string): void => {
      this.pushStderr(line);
      logFile?.append(line);
      options.onStderrLine?.(line);
    };
    child.stderr.on('data', (chunk: Buffer) => {
      for (const line of stderrLines.push(chunk)) onStderr(line);
    });
    child.stderr.on('end', () => {
      const tail = stderrLines.flush();
      if (tail !== null) onStderr(tail);
    });

    // --- stdout → ACP readable (JSON object lines only) --------------------------
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const stdoutLines = new LineSplitter();
    const onStdoutLine = (line: string): void => {
      const trimmed = line.trim();
      if (trimmed === '') return;
      if (trimmed.startsWith('{')) {
        try {
          controller?.enqueue(TEXT_ENCODER.encode(`${trimmed}\n`));
        } catch {
          // Reader cancelled (connection closed); nothing left to deliver.
        }
        return;
      }
      options.onStdoutNoise?.(line);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of stdoutLines.push(chunk)) onStdoutLine(line);
    });
    child.stdout.on('end', () => {
      const tail = stdoutLines.flush();
      if (tail !== null) onStdoutLine(tail);
      try {
        controller?.close();
      } catch {
        // already closed
      }
    });
    child.stdout.on('error', () => undefined);

    // --- stdin ------------------------------------------------------------------
    // EPIPE after the agent died is expected; the SDK sees the rejected write.
    child.stdin.on('error', () => undefined);
    const writable = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>;

    this.stream = ndJsonStream(writable, readable);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get hasExited(): boolean {
    return this.exit !== null;
  }

  get spawnError(): Error | null {
    return this.error;
  }

  recentStderr(lines = STDERR_RING_SIZE): string[] {
    return this.ring.slice(-lines);
  }

  waitExit(ms: number): Promise<ProcessExit | null> {
    if (this.exit !== null) return Promise.resolve(this.exit);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(null);
      }, ms);
      void this.exited.then((exit) => {
        clearTimeout(timer);
        resolve(exit);
      });
    });
  }

  /** Signal the whole process group (npx → agent); falls back to the child alone. */
  kill(signal: NodeJS.Signals): boolean {
    if (this.exit !== null) return false;
    const pid = this.child.pid;
    if (pid !== undefined && process.platform !== 'win32') {
      try {
        process.kill(-pid, signal);
        return true;
      } catch {
        // Group gone or not ours; fall through.
      }
    }
    try {
      return this.child.kill(signal);
    } catch {
      return false;
    }
  }

  closeStdin(): void {
    try {
      this.stdin.end();
    } catch {
      // already closed
    }
  }

  async terminate(graceMs: number): Promise<ProcessExit> {
    if (this.exit !== null) return this.exit;
    const step = Math.max(50, Math.floor(graceMs / 2));
    this.closeStdin();
    const afterClose = await this.waitExit(step);
    if (afterClose !== null) return afterClose;
    this.kill('SIGTERM');
    const afterTerm = await this.waitExit(step);
    if (afterTerm !== null) return afterTerm;
    this.kill('SIGKILL');
    return this.exited;
  }

  private pushStderr(line: string): void {
    this.ring.push(line);
    if (this.ring.length > STDERR_RING_SIZE)
      this.ring.splice(0, this.ring.length - STDERR_RING_SIZE);
  }
}

export function spawnAgentProcess(options: SpawnAgentProcessOptions): AgentProcess {
  return new AgentProcess(options);
}
