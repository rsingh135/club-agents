/**
 * Request/response over the event socket: every command gets a UUID
 * `commandId`, resolves on `ack` (result validated against the per-command
 * schema) and rejects on `err`, timeout (30s) or disconnect. Pending commands
 * are mirrored into `ui.pendingCommands` for spinners and tests.
 */
import {
  HubCommandResultSchemas,
  type ClientFrame,
  type HubCommand,
  type HubCommandResult,
  type HubErrorCode,
  type ServerFrame,
} from '@club-agents/protocol';

import { commandKeyOf } from '../state/selectors.js';
import type { AppStore } from '../state/store.js';

export type CommandErrorCode =
  HubErrorCode | 'timeout' | 'disconnected' | 'not_connected' | 'bad_result';

export class CommandError extends Error {
  readonly code: CommandErrorCode;
  readonly commandId: string;
  constructor(code: CommandErrorCode, message: string, commandId: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
    this.commandId = commandId;
  }
}

/** What the HUD depends on; satisfied by `CommandClient` and the fixture hub. */
export interface CommandSender {
  send<C extends HubCommand>(cmd: C): Promise<HubCommandResult<C['type']>>;
}

export interface CommandTransport {
  send(frame: ClientFrame): boolean;
  onFrame(listener: (frame: ServerFrame) => void): () => void;
  onDisconnect(listener: (reason: string) => void): () => void;
}

export interface CommandClientOptions {
  readonly store: AppStore;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly randomUUID?: () => string;
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

export const COMMAND_TIMEOUT_MS = 30_000;

interface Pending {
  readonly cmd: HubCommand;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: CommandError) => void;
  readonly timer: unknown;
}

export class CommandClient implements CommandSender {
  private readonly transport: CommandTransport;
  private readonly store: AppStore;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly randomUUID: () => string;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly pending = new Map<string, Pending>();
  private readonly unsubscribe: Array<() => void>;

  constructor(transport: CommandTransport, options: CommandClientOptions) {
    this.transport = transport;
    this.store = options.store;
    this.timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.randomUUID = options.randomUUID ?? (() => crypto.randomUUID());
    this.setTimeoutFn = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn =
      options.clearTimeout ??
      ((handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
    this.unsubscribe = [
      transport.onFrame((frame) => {
        this.onFrame(frame);
      }),
      transport.onDisconnect((reason) => {
        this.failAll('disconnected', `connection lost (${reason})`);
      }),
    ];
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  send<C extends HubCommand>(cmd: C): Promise<HubCommandResult<C['type']>> {
    const commandId = this.randomUUID();
    return new Promise<HubCommandResult<C['type']>>((resolve, reject) => {
      if (!this.transport.send({ type: 'cmd', commandId, cmd })) {
        reject(new CommandError('not_connected', 'not connected to the hub', commandId));
        return;
      }
      const timer = this.setTimeoutFn(() => {
        this.settle(commandId)?.reject(
          new CommandError('timeout', `no answer after ${this.timeoutMs}ms`, commandId),
        );
      }, this.timeoutMs);
      this.pending.set(commandId, {
        cmd,
        resolve: (result) => {
          resolve(result as HubCommandResult<C['type']>);
        },
        reject,
        timer,
      });
      this.store.getState().ui.commandStarted({
        commandId,
        type: cmd.type,
        key: commandKeyOf(cmd),
        startedAt: this.now(),
      });
    });
  }

  dispose(): void {
    for (const off of this.unsubscribe) off();
    this.failAll('disconnected', 'client disposed');
  }

  private onFrame(frame: ServerFrame): void {
    if (frame.type === 'ack') {
      const pending = this.settle(frame.commandId);
      if (!pending) return;
      const schema = HubCommandResultSchemas[pending.cmd.type];
      const parsed = schema.safeParse(frame.result ?? {});
      if (parsed.success) pending.resolve(parsed.data);
      else {
        pending.reject(
          new CommandError('bad_result', `malformed ack for ${pending.cmd.type}`, frame.commandId),
        );
      }
      return;
    }
    if (frame.type === 'err' && frame.commandId !== undefined) {
      this.settle(frame.commandId)?.reject(
        new CommandError(frame.code, frame.message, frame.commandId),
      );
    }
  }

  /** Remove and return a pending entry, clearing its timer and store record. */
  private settle(commandId: string): Pending | undefined {
    const pending = this.pending.get(commandId);
    if (!pending) return undefined;
    this.pending.delete(commandId);
    this.clearTimeoutFn(pending.timer);
    this.store.getState().ui.commandFinished(commandId);
    return pending;
  }

  private failAll(code: CommandErrorCode, message: string): void {
    for (const commandId of [...this.pending.keys()]) {
      this.settle(commandId)?.reject(new CommandError(code, message, commandId));
    }
  }
}
