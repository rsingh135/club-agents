/**
 * Size caps and world bounds shared by the hub's update-mapper / coalescer and
 * the reducer. Text caps are in UTF-16 code units (≈ bytes for ASCII).
 *
 * Per-event caps (`*_MAX_CHARS`, `MAX_*_ITEMS`) are enforced by the hub before
 * persistence; the reducer only enforces what spans events: accumulated
 * message text, message block count, and the per-agent world bounds.
 */

/** `ToolCall.rawInput` / `rawOutput`, after JSON serialisation. */
export const RAW_IO_MAX_CHARS = 32 * 1024;
/** Each side of a `diff` tool-call content item. */
export const DIFF_TEXT_MAX_CHARS = 256 * 1024;
/** A text block inside tool-call content. */
export const TOOL_TEXT_MAX_CHARS = 64 * 1024;
/** Total coalesced text of one `Message`. */
export const MESSAGE_TEXT_MAX_CHARS = 1024 * 1024;
/** Non-text blocks kept per message. */
export const MAX_MESSAGE_BLOCKS = 100;
/** Content items kept per tool call. */
export const MAX_TOOL_CONTENT_ITEMS = 50;
/** Locations kept per tool call. */
export const MAX_TOOL_LOCATIONS = 100;
/** Plan entries kept per agent. */
export const MAX_PLAN_ENTRIES = 200;

/** Coalescer: flush a text buffer after this many ms ... */
export const COALESCE_FLUSH_MS = 50;
/** ... or once it holds this many chars. */
export const COALESCE_FLUSH_CHARS = 4 * 1024;

/** Events per `events` server frame. */
export const EVENTS_PER_FRAME = 500;
/** WebSocket `bufferedAmount` above which the hub closes the socket (1013). */
export const WS_BACKPRESSURE_BYTES = 8 * 1024 * 1024;

/** Per-agent world bounds, enforced deterministically by the reducer. */
export interface WorldBounds {
  readonly maxMessagesPerAgent: number;
  readonly maxToolCallsPerAgent: number;
  readonly maxTurnsPerAgent: number;
}

export const WORLD_BOUNDS: WorldBounds = {
  maxMessagesPerAgent: 500,
  maxToolCallsPerAgent: 1000,
  maxTurnsPerAgent: 200,
};

export const LIMITS = {
  RAW_IO_MAX_CHARS,
  DIFF_TEXT_MAX_CHARS,
  TOOL_TEXT_MAX_CHARS,
  MESSAGE_TEXT_MAX_CHARS,
  MAX_MESSAGE_BLOCKS,
  MAX_TOOL_CONTENT_ITEMS,
  MAX_TOOL_LOCATIONS,
  MAX_PLAN_ENTRIES,
  COALESCE_FLUSH_MS,
  COALESCE_FLUSH_CHARS,
  EVENTS_PER_FRAME,
  WS_BACKPRESSURE_BYTES,
  WORLD_BOUNDS,
} as const;
