/**
 * @club-agents/hub
 *
 * Programmatic entry point used by `@club-agents/cli` (and by tests) to boot a
 * hub in-process. The `club-agents-hub` bin in `main.ts` is a thin wrapper.
 *
 * Scaffold placeholder: the hub agent replaces this file.
 */
import { PROTOCOL_VERSION } from '@club-agents/protocol';

export const HUB_NAME = 'club-agents-hub' as const;

/** Default dev port; the Vite dev server proxies `/ws` and `/api` here. */
export const DEFAULT_DEV_PORT = 4400 as const;

export const hubProtocolVersion: number = PROTOCOL_VERSION;
