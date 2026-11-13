/**
 * pino logger factory. Pretty output only when explicitly requested (the CLI
 * does so for a TTY); JSON lines otherwise so the daemon's stdout stays
 * machine-readable. Optionally tees JSON lines into a log file at its own
 * level, so the terminal can stay quiet while the file keeps everything.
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
  /** Also append JSON lines (mode 0600) to `path` at `level`. */
  readonly file?: { readonly path: string; readonly level: LogLevel };
}

const levelValue = (level: LogLevel): number =>
  level === 'silent' ? Number.POSITIVE_INFINITY : (pino.levels.values[level] ?? 0);

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  if (options.file !== undefined) return teeLogger(level, options, options.file);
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

function teeLogger(
  level: LogLevel,
  options: LoggerOptions,
  file: NonNullable<LoggerOptions['file']>,
): Logger {
  const streams: pino.StreamEntry[] = [];
  if (level !== 'silent') {
    const stream =
      options.pretty === true
        ? pretty({
            colorize: true,
            translateTime: 'HH:MM:ss.l',
            ignore: 'pid,hostname',
            ...(options.destination !== undefined && { destination: options.destination }),
          })
        : (options.destination ?? process.stdout);
    streams.push({ level, stream });
  }
  if (file.level !== 'silent') {
    const stream = pino.destination({ dest: file.path, append: true, sync: true, mode: 0o600 });
    streams.push({ level: file.level, stream });
  }
  const lowest = levelValue(level) <= levelValue(file.level) ? level : file.level;
  return pino({ level: lowest }, pino.multistream(streams));
}

/** A logger that drops everything; the default for tests and library use. */
export function silentLogger(): Logger {
  return pino({ level: 'silent' });
}
