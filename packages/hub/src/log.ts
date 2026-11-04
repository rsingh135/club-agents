/**
 * pino logger factory. Pretty output only when explicitly requested (the CLI
 * does so for a TTY); JSON lines otherwise so the daemon's stdout stays
 * machine-readable.
 */
import { pino, type Logger as PinoLogger } from 'pino';
import pretty from 'pino-pretty';

export type Logger = PinoLogger;

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LoggerOptions {
  readonly level?: LogLevel;
  readonly pretty?: boolean;
  /** Writable destination; defaults to stdout. */
  readonly destination?: NodeJS.WritableStream;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  if (options.pretty === true) {
    return pino(
      { level },
      pretty({
        colorize: true,
        translateTime: 'HH:MM:ss.l',
        ignore: 'pid,hostname',
        ...(options.destination !== undefined && { destination: options.destination }),
      }),
    );
  }
  return options.destination === undefined ? pino({ level }) : pino({ level }, options.destination);
}

/** A logger that drops everything; the default for tests and library use. */
export function silentLogger(): Logger {
  return pino({ level: 'silent' });
}
