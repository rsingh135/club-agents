import type { AgentKind, AgentStatus, ToolKind } from '@club-agents/protocol';

export type Tone = 'ok' | 'busy' | 'warn' | 'danger' | 'muted' | 'info';

export const STATUS_LABEL: Readonly<Record<AgentStatus, string>> = {
  starting: 'Starting',
  idle: 'Idle',
  busy: 'Working',
  awaiting_permission: 'Needs permission',
  cancelling: 'Cancelling',
  stopping: 'Stopping',
  stopped: 'Stopped',
  crashed: 'Crashed',
  error: 'Error',
  detached: 'Detached',
};

export const STATUS_TONE: Readonly<Record<AgentStatus, Tone>> = {
  starting: 'info',
  idle: 'ok',
  busy: 'busy',
  awaiting_permission: 'warn',
  cancelling: 'warn',
  stopping: 'muted',
  stopped: 'muted',
  crashed: 'danger',
  error: 'danger',
  detached: 'muted',
};

export const TOOL_LABEL: Readonly<Record<ToolKind, string>> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'run',
  think: 'think',
  fetch: 'fetch',
  switch_mode: 'mode',
  other: 'tool',
};

/** Statuses in which the hub accepts a prompt (queues it when a turn is running). */
export const PROMPTABLE: ReadonlySet<AgentStatus> = new Set([
  'starting',
  'idle',
  'busy',
  'awaiting_permission',
  'cancelling',
]);

export const LIVE: ReadonlySet<AgentStatus> = new Set([
  'starting',
  'idle',
  'busy',
  'awaiting_permission',
  'cancelling',
]);

export const REVIVABLE: ReadonlySet<AgentStatus> = new Set([
  'stopped',
  'crashed',
  'error',
  'detached',
]);

export function kindName(kinds: Record<string, AgentKind>, kindId: string): string {
  return kinds[kindId]?.name ?? kindId;
}

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function formatTime(ts: number): string {
  return timeFormat.format(new Date(ts));
}

/** `/a/very/long/path/file.ts` -> `…/long/path/file.ts`. */
export function shortPath(path: string, keep = 3): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  if (parts.length <= keep) return path;
  return `…/${parts.slice(-keep).join('/')}`;
}

export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

export function shortId(id: string, tail = 6): string {
  return id.length <= tail ? id : `…${id.slice(-tail)}`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export function stringifyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
