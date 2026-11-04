/** Recently used working directories, kept in localStorage. */
export const RECENT_CWDS_KEY = 'club-agents.recentCwds';
export const RECENT_CWDS_MAX = 8;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function loadRecentCwds(storage: StorageLike | null): string[] {
  try {
    const raw = storage?.getItem(RECENT_CWDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, RECENT_CWDS_MAX)
      : [];
  } catch {
    return [];
  }
}

export function rememberCwd(storage: StorageLike | null, cwd: string): string[] {
  const next = [cwd, ...loadRecentCwds(storage).filter((item) => item !== cwd)].slice(
    0,
    RECENT_CWDS_MAX,
  );
  try {
    storage?.setItem(RECENT_CWDS_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked */
  }
  return next;
}

/** Absolute POSIX path, `~/...`, or a Windows drive path. */
export const ABSOLUTE_PATH = /^(\/|~\/|~$|[A-Za-z]:[\\/])/;

export function isAbsolutePath(value: string): boolean {
  return ABSOLUTE_PATH.test(value.trim());
}
