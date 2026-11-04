/**
 * `HubError`: a failure with a wire-level `HubErrorCode`. Thrown by the
 * agent manager and the catalog, mapped to an `err` frame by the command
 * handler. Anything else that escapes a command is reported as `internal`.
 */
import type { HubErrorCode } from '@club-agents/protocol';

export class HubError extends Error {
  readonly code: HubErrorCode;

  constructor(code: HubErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HubError';
    this.code = code;
  }
}

export function isHubError(error: unknown): error is HubError {
  return error instanceof HubError;
}

/** Message of any thrown value, for logs and `err` frames. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
