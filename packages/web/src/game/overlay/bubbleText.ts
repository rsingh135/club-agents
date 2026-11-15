export const BUBBLE_MAX_CHARS = 120;
export const BUBBLE_UPDATE_MS = 300;
export const BUBBLE_LINGER_MS = 6000;
export const BUBBLE_NEAR_PX = 350;

/** Splits on sentence terminators (keeping them), collapsing whitespace. */
export const splitSentences = (text: string): string[] => {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (trimmed.length === 0) return [];
  const parts = trimmed.match(/[^.!?…]+(?:[.!?…]+["')\]]*)?\s*/g) ?? [trimmed];
  return parts.map((s) => s.trim()).filter((s) => s.length > 0);
};

/**
 * Tail of a streaming message for a speech bubble: the latest whole sentences
 * that fit in `max` chars. If the final sentence alone is too long, its last
 * `max` chars are shown with a leading ellipsis.
 */
export const bubbleTail = (text: string, max = BUBBLE_MAX_CHARS): string => {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= max) return trimmed;
  const sentences = splitSentences(trimmed);
  let acc = '';
  for (let i = sentences.length - 1; i >= 0; i--) {
    const s = sentences[i];
    if (s === undefined) continue;
    const candidate = acc.length === 0 ? s : `${s} ${acc}`;
    if (candidate.length > max) break;
    acc = candidate;
  }
  if (acc.length > 0) return acc;
  return `…${trimmed.slice(trimmed.length - (max - 1)).trimStart()}`;
};

export interface BubbleVisibility {
  selected: boolean;
  distanceToPlayer: number;
  showAll: boolean;
  completedAt: number | null;
  now: number;
}

/** Whether a speech/thought bubble is shown for this agent right now. */
export const bubbleVisible = (v: BubbleVisibility): boolean => {
  if (v.completedAt !== null && v.now - v.completedAt > BUBBLE_LINGER_MS) return false;
  return v.showAll || v.selected || v.distanceToPlayer <= BUBBLE_NEAR_PX;
};
