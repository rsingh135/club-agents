/**
 * Supported Node range, kept free of imports so the bin can check it before
 * loading anything that needs `node:sqlite`.
 *
 * Floor: `node:sqlite` is unflagged from 22.13 and the hub's rollback path
 * needs `DatabaseSync#isTransaction` (22.16 / 24.0).
 */
export const MIN_NODE_VERSION = { major: 22, minor: 16 } as const;
export const MIN_NODE_LABEL = `${String(MIN_NODE_VERSION.major)}.${String(MIN_NODE_VERSION.minor)}`;

export function parseNodeVersion(version: string): { major: number; minor: number } {
  const match = /^v?(\d+)(?:\.(\d+))?/.exec(version);
  if (match?.[1] === undefined) return { major: 0, minor: 0 };
  return {
    major: Number.parseInt(match[1], 10),
    minor: match[2] === undefined ? 0 : Number.parseInt(match[2], 10),
  };
}

export function isSupportedNode(version: string): boolean {
  const { major, minor } = parseNodeVersion(version);
  if (major !== MIN_NODE_VERSION.major) return major > MIN_NODE_VERSION.major;
  return minor >= MIN_NODE_VERSION.minor;
}

/**
 * Hide Node's one-off "SQLite is an experimental feature" warning (Node 22/24):
 * it is noise for users of a finished CLI. Every other warning still prints.
 * Must run before `node:sqlite` is first loaded.
 */
export function silenceSqliteExperimentalWarning(): void {
  const emitWarning = process.emitWarning.bind(process);
  process.emitWarning = (warning: string | Error, ...rest: unknown[]) => {
    const first = rest[0];
    const type =
      typeof first === 'string'
        ? first
        : typeof first === 'object' && first !== null && 'type' in first
          ? (first as { type?: unknown }).type
          : warning instanceof Error
            ? warning.name
            : undefined;
    const message = typeof warning === 'string' ? warning : warning.message;
    if (type === 'ExperimentalWarning' && message.includes('SQLite')) return;
    (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
  };
}
