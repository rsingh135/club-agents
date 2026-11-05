/**
 * `CommandHandler`: validates, de-duplicates and serialises hub commands.
 *
 * - Idempotency: `commandId` → outcome is kept in a 1000-entry LRU and in the
 *   `commands` table; a duplicate (even across restarts, within retention)
 *   replays the stored outcome without re-executing. Concurrent duplicates
 *   share the in-flight promise.
 * - Serialisation: commands start in arrival order, and the part of a command
 *   that reads and mutates hub state runs inside `ctx.serial(...)`, one at a
 *   time, so it observes the world exactly as the previous one left it.
 *   Slow I/O (downloads, registry fetches, adapter requests) runs *outside*
 *   the serial section, so one stuck command never blocks the others.
 *   An executor that wants full serialisation wraps its whole body in
 *   `ctx.serial` synchronously (before its first `await`), which keeps FIFO.
 * - Failures become `err` outcomes: `bad_command` for schema violations,
 *   the `HubError` code for domain failures, `internal` for anything else.
 */
import { z } from 'zod';
import {
  HubCommandSchema,
  HubErrorCodeSchema,
  JsonValueSchema,
  type HubCommand,
  type HubErrorCode,
  type JsonValue,
} from '@club-agents/protocol';

import { errorMessage, isHubError } from '../errors.js';
import type { Logger } from '../log.js';

export const CommandOutcomeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ack'), result: JsonValueSchema }),
  z.object({ type: z.literal('err'), code: HubErrorCodeSchema, message: z.string() }),
]);
export type CommandOutcome = z.infer<typeof CommandOutcomeSchema>;

export interface CommandContext {
  readonly commandId: string;
  /** Run `fn` in the hub-wide serial section (FIFO by call order). */
  serial<T>(fn: () => T | Promise<T>): Promise<T>;
}

/** Runs a validated command; returns its `ack.result`. Throws `HubError` for wire-visible failures. */
export type CommandExecutor = (cmd: HubCommand, ctx: CommandContext) => Promise<JsonValue>;

export interface CommandRecordStore {
  getCommand(commandId: string): { readonly result: unknown } | null;
  putCommand(commandId: string, ts: number, result: unknown): void;
}

export interface CommandHandlerOptions {
  readonly lruSize?: number;
  readonly now?: () => number;
  readonly logger?: Logger;
}

export const COMMAND_LRU_SIZE = 1000;

export function errOutcome(code: HubErrorCode, message: string): CommandOutcome {
  return { type: 'err', code, message };
}

export class CommandHandler {
  private readonly store: CommandRecordStore;
  private readonly executor: CommandExecutor;
  private readonly lruSize: number;
  private readonly now: () => number;
  private readonly logger: Logger | undefined;
  private readonly lru = new Map<string, CommandOutcome>();
  private readonly inflight = new Map<string, Promise<CommandOutcome>>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    store: CommandRecordStore,
    executor: CommandExecutor,
    options: CommandHandlerOptions = {},
  ) {
    this.store = store;
    this.executor = executor;
    this.lruSize = options.lruSize ?? COMMAND_LRU_SIZE;
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
  }

  /** Resolve `commandId` to an outcome, executing `raw` once at most. Never rejects. */
  handle(commandId: string, raw: unknown): Promise<CommandOutcome> {
    const cached = this.recall(commandId);
    if (cached !== null) return Promise.resolve(cached);
    const running = this.inflight.get(commandId);
    if (running !== undefined) return running;

    const parsed = HubCommandSchema.safeParse(raw);
    if (!parsed.success) {
      const outcome = errOutcome('bad_command', z.prettifyError(parsed.error));
      this.remember(commandId, outcome);
      return Promise.resolve(outcome);
    }
    const cmd = parsed.data;

    const tracked = this.execute(commandId, cmd).finally(() => {
      this.inflight.delete(commandId);
    });
    this.inflight.set(commandId, tracked);
    return tracked;
  }

  private async execute(commandId: string, cmd: HubCommand): Promise<CommandOutcome> {
    let outcome: CommandOutcome;
    try {
      const result = await this.executor(cmd, {
        commandId,
        serial: (fn) => this.serial(fn),
      });
      outcome = { type: 'ack', result };
    } catch (error) {
      if (isHubError(error)) {
        outcome = errOutcome(error.code, error.message);
      } else {
        this.logger?.error({ err: error, commandId, type: cmd.type }, 'command failed');
        outcome = errOutcome('internal', errorMessage(error));
      }
    }
    this.remember(commandId, outcome);
    return outcome;
  }

  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private recall(commandId: string): CommandOutcome | null {
    const cached = this.lru.get(commandId);
    if (cached !== undefined) {
      this.lru.delete(commandId);
      this.lru.set(commandId, cached);
      return cached;
    }
    const stored = this.store.getCommand(commandId);
    if (stored === null) return null;
    const parsed = CommandOutcomeSchema.safeParse(stored.result);
    if (!parsed.success) {
      this.logger?.warn({ commandId }, 'stored command outcome unreadable; re-executing');
      return null;
    }
    this.lru.set(commandId, parsed.data);
    this.trim();
    return parsed.data;
  }

  private remember(commandId: string, outcome: CommandOutcome): void {
    try {
      this.store.putCommand(commandId, this.now(), outcome);
    } catch (error) {
      this.logger?.error({ err: error, commandId }, 'could not persist command outcome');
    }
    this.lru.set(commandId, outcome);
    this.trim();
  }

  private trim(): void {
    while (this.lru.size > this.lruSize) {
      const oldest = this.lru.keys().next();
      if (oldest.done === true) break;
      this.lru.delete(oldest.value);
    }
  }
}
