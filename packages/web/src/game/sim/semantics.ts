import type { AnimName } from '../../assets/skins/contract.js';
import type { AgentFacts, ToolKind } from '../bridge.js';
import type { ZoneId } from '../maps/types.js';

import type { Behaviour } from './SimState.js';

/** Transient cue shown above a penguin (rendered by the DOM overlay). */
export type EmoteKind =
  'book' | 'wrench' | 'delete' | 'terminal' | 'thought' | 'signal' | 'alert' | 'smoke';

/** Zone a penguin should be in. `stay` = wherever it is now; `player` = near the human. */
export type IntentZone = ZoneId | 'stay' | 'player';

export interface Intent {
  behaviour: Behaviour;
  zone: IntentZone;
  anim: AnimName;
  emote: EmoteKind | null;
  /** Skip the 4s-dominance / 3s-dwell hysteresis (permission, errors, stop...). */
  bypass: boolean;
  /** Slow wander around the slot is allowed (idle only). */
  wander: boolean;
}

export interface ToolSample {
  kind: ToolKind | null;
  t: number;
}

/** Observed signals the Scheduler accumulates per agent; everything time-based lives here. */
export interface RecentActivity {
  dominantKind: ToolKind | null;
  /** Sim time at which the agent became idle, or null while not idle. */
  idleSince: number | null;
}

export const DOMINANCE_WINDOW_MS = 4000;
export const DWELL_MS = 3000;
export const IDLE_SIT_AFTER_MS = 20_000;

/**
 * Time-weighted most common tool kind over the trailing window. `null`
 * (no tool) competes too, so a 300ms `read` blip never drags a penguin to the
 * Library. Samples must be in ascending `t`. `incumbent` (the previous winner)
 * keeps the title on a tie, so evenly alternating kinds do not flap.
 */
export const dominantToolKind = (
  samples: readonly ToolSample[],
  now: number,
  windowMs = DOMINANCE_WINDOW_MS,
  incumbent?: ToolKind | null,
): ToolKind | null => {
  const weights = kindWeights(samples, now, windowMs);
  let best: ToolKind | null = null;
  let bestW = -1;
  for (const [kind, w] of weights) {
    if (w > bestW) {
      bestW = w;
      best = kind;
    }
  }
  if (incumbent !== undefined && best !== incumbent && (weights.get(incumbent) ?? -1) >= bestW) {
    return incumbent;
  }
  return best;
};

/** Time (ms) each kind held over the trailing window. */
export const kindWeights = (
  samples: readonly ToolSample[],
  now: number,
  windowMs = DOMINANCE_WINDOW_MS,
): Map<ToolKind | null, number> => {
  const from = now - windowMs;
  const weights = new Map<ToolKind | null, number>();
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s) continue;
    const next = samples[i + 1];
    const start = Math.max(s.t, from);
    const end = Math.min(next ? next.t : now, now);
    const w = end - start;
    if (w <= 0) continue;
    weights.set(s.kind, (weights.get(s.kind) ?? 0) + w);
  }
  return weights;
};

/** Fraction (0..1) of the whole window that `kind` held (unobserved time counts against it). */
export const kindShare = (
  samples: readonly ToolSample[],
  now: number,
  kind: ToolKind | null,
  windowMs = DOMINANCE_WINDOW_MS,
): number => (kindWeights(samples, now, windowMs).get(kind) ?? 0) / windowMs;

/** Drops samples that can no longer influence the window (keeps one older anchor). */
export const pruneSamples = (
  samples: ToolSample[],
  now: number,
  windowMs = DOMINANCE_WINDOW_MS,
): void => {
  const from = now - windowMs;
  while (samples.length > 1) {
    const second = samples[1];
    if (!second || second.t > from) break;
    samples.shift();
  }
};

const workIntent = (zone: ZoneId, anim: AnimName, emote: EmoteKind): Intent => ({
  behaviour: 'work',
  zone,
  anim,
  emote,
  bypass: false,
  wander: false,
});

/**
 * Pure mapping from agent facts + recent activity to what the penguin should
 * do (docs/PLAN.md "World semantics" table).
 */
export const deriveIntent = (facts: AgentFacts, recent: RecentActivity, now: number): Intent => {
  switch (facts.status) {
    case 'starting':
      return {
        behaviour: 'arrive',
        zone: 'plaza',
        anim: 'idle_down',
        emote: null,
        bypass: true,
        wander: false,
      };
    case 'idle': {
      const idleFor = recent.idleSince === null ? 0 : now - recent.idleSince;
      const sitting = idleFor >= IDLE_SIT_AFTER_MS;
      return {
        behaviour: 'idle',
        zone: 'plaza',
        anim: sitting ? 'sit' : 'idle_down',
        emote: null,
        bypass: false,
        wander: !sitting,
      };
    }
    case 'awaiting_permission':
      return {
        behaviour: 'permission',
        zone: 'player',
        anim: 'wave',
        emote: 'alert',
        bypass: true,
        wander: false,
      };
    case 'error':
    case 'crashed':
      return {
        behaviour: 'slumped',
        zone: 'stay',
        anim: 'sit',
        emote: 'smoke',
        bypass: true,
        wander: false,
      };
    case 'stopping':
    case 'stopped':
      return {
        behaviour: 'depart',
        zone: 'dock',
        anim: 'idle_down',
        emote: null,
        bypass: true,
        wander: false,
      };
    case 'detached':
      return {
        behaviour: 'ghost',
        zone: 'stay',
        anim: 'idle_down',
        emote: null,
        bypass: true,
        wander: false,
      };
    case 'busy':
    case 'cancelling':
      break;
  }

  // Thinking reaches the Lookout only through `dominantKind` (the Scheduler
  // samples thought gaps as `think`): the instantaneous flag is true in every
  // model-latency gap between tool calls and would yank penguins back and forth.
  if (recent.dominantKind === 'think') {
    return workIntent('lookout', 'think', 'thought');
  }
  switch (recent.dominantKind) {
    case 'read':
    case 'search':
      return workIntent('library', 'reading', 'book');
    case 'edit':
    case 'move':
      return workIntent('workshop', 'hammer', 'wrench');
    case 'delete':
      return workIntent('workshop', 'hammer', 'delete');
    case 'execute':
      return workIntent('boiler_room', 'typing', 'terminal');
    case 'fetch':
      return workIntent('lighthouse', 'idle_down', 'signal');
    case 'switch_mode':
    case 'other':
    case null:
      break;
  }
  return {
    behaviour: 'work',
    zone: 'stay',
    anim: facts.isTyping ? 'typing' : facts.isThinking ? 'think' : 'idle_down',
    emote: facts.isThinking ? 'thought' : null,
    bypass: false,
    wander: false,
  };
};

/** What the Scheduler samples each tick: thought gaps count as `think`. */
export const sampledKind = (facts: AgentFacts): ToolKind | null =>
  facts.activeToolKind ?? (facts.isThinking ? 'think' : null);
