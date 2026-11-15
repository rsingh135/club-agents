/**
 * Store selectors. Domain derivations reuse the protocol selectors; this file
 * only adds memoisation so React and the game get identity-stable results.
 */
import {
  agentFacts,
  latestUtterance,
  pendingPermissions,
  type Agent,
  type AgentFacts,
  type AgentId,
  type AgentKind,
  type HubCommand,
  type PermissionRequest,
  type World,
} from '@club-agents/protocol';

import type { AppState } from './store.js';

// ---------------------------------------------------------------------------
// memo helpers
// ---------------------------------------------------------------------------

/** Memoise on the identity of the single argument. */
export function memoOne<A extends object, R>(fn: (arg: A) => R): (arg: A) => R {
  let lastArg: A | null = null;
  let lastResult: R | undefined;
  return (arg) => {
    if (lastArg === arg && lastResult !== undefined) return lastResult;
    lastArg = arg;
    lastResult = fn(arg);
    return lastResult;
  };
}

export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// agents
// ---------------------------------------------------------------------------

export const selectWorld = (state: AppState): World => state.hub.world;
export const selectKinds = (state: AppState): Record<string, AgentKind> => state.hub.world.kinds;

const agentsOrderedOf = memoOne((agents: World['agents']): readonly Agent[] =>
  Object.values(agents),
);
/** All agents in spawn order; identity-stable while `world.agents` is. */
export const selectAgents = (state: AppState): readonly Agent[] =>
  agentsOrderedOf(state.hub.world.agents);

export const selectSelectedAgentId = (state: AppState): AgentId | null => state.ui.selectedAgentId;

export const selectSelectedAgent = (state: AppState): Agent | null => {
  const id = state.ui.selectedAgentId;
  return id === null ? null : (state.hub.world.agents[id] ?? null);
};

/**
 * `agentFacts(world)` with identity stability: the returned array is the
 * previous one when nothing changed, and each element keeps its identity
 * while shallow-equal to its predecessor. Lets the game subscribe with
 * `Object.is` and still ignore message streaming.
 */
export function createAgentFactsSelector(): (world: World) => readonly AgentFacts[] {
  let lastWorld: World | null = null;
  let lastFacts: readonly AgentFacts[] = [];
  return (world) => {
    if (world === lastWorld) return lastFacts;
    lastWorld = world;
    const fresh = agentFacts(world);
    const previousById = new Map(lastFacts.map((facts) => [facts.id, facts]));
    let changed = fresh.length !== lastFacts.length;
    const merged = fresh.map((facts, index) => {
      const previous = previousById.get(facts.id);
      if (previous && shallowEqual(previous, facts)) {
        if (lastFacts[index] !== previous) changed = true;
        return previous;
      }
      changed = true;
      return facts;
    });
    if (!changed) return lastFacts;
    lastFacts = merged;
    return merged;
  };
}

const defaultAgentFacts = createAgentFactsSelector();
export const selectAgentFacts = (state: AppState): readonly AgentFacts[] =>
  defaultAgentFacts(state.hub.world);

// ---------------------------------------------------------------------------
// permissions
// ---------------------------------------------------------------------------

const pendingOf = memoOne((world: World): readonly PermissionRequest[] =>
  pendingPermissions(world),
);
export const selectPendingPermissions = (state: AppState): readonly PermissionRequest[] =>
  pendingOf(state.hub.world);
export const selectPendingPermissionCount = (state: AppState): number =>
  pendingOf(state.hub.world).length;

// ---------------------------------------------------------------------------
// speech bubbles
// ---------------------------------------------------------------------------

export interface BubbleText {
  text: string;
  role: 'agent' | 'thought';
  completedAt: number | null;
}

export const BUBBLE_MAX_CHARS = 120;
export const BUBBLE_THROTTLE_MS = 300;

const SENTENCE_SPLIT = /(?<=[.!?…\n])\s+/;

/** Tail of `text` cut at a sentence boundary, at most `max` chars. */
export function bubbleTail(text: string, max = BUBBLE_MAX_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const sentences = trimmed.split(SENTENCE_SPLIT).filter((part) => part.length > 0);
  let out = '';
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    const sentence = sentences[i] ?? '';
    const candidate = out.length === 0 ? sentence : `${sentence} ${out}`;
    if (candidate.length > max) break;
    out = candidate;
  }
  if (out.length > 0) return out;
  return `…${trimmed.slice(-(max - 1)).trimStart()}`;
}

export interface BubbleAccessorOptions {
  readonly now?: () => number;
  readonly throttleMs?: number;
}

/**
 * Per-agent throttled `latestUtterance` (<= one recomputation per
 * `throttleMs`, default 300ms), returning the bubble-sized tail.
 */
export function createBubbleTextAccessor(
  getWorld: () => World,
  options: BubbleAccessorOptions = {},
): (agentId: string) => BubbleText | null {
  const now = options.now ?? Date.now;
  const throttleMs = options.throttleMs ?? BUBBLE_THROTTLE_MS;
  const cache = new Map<string, { at: number; value: BubbleText | null }>();
  return (agentId) => {
    const t = now();
    const cached = cache.get(agentId);
    if (cached && t - cached.at < throttleMs) return cached.value;
    // Ids reaching the bridge come from the world, so the brand is guaranteed.
    const utterance = latestUtterance(agentId as AgentId, getWorld());
    const value: BubbleText | null = utterance
      ? {
          text: bubbleTail(utterance.text),
          role: utterance.role,
          completedAt: utterance.completedAt,
        }
      : null;
    cache.set(agentId, { at: t, value });
    return value;
  };
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

/** Stable key naming what a command targets, for "is something pending for X" lookups. */
export function commandKeyOf(cmd: HubCommand): string {
  switch (cmd.type) {
    case 'agent.spawn':
      return `${cmd.type}:${cmd.kindId}`;
    case 'permission.resolve':
      return `${cmd.type}:${cmd.permissionId}`;
    case 'agent.prompt':
    case 'agent.cancel':
    case 'agent.stop':
    case 'agent.revive':
    case 'agent.remove':
    case 'agent.rename':
    case 'agent.setMode':
    case 'agent.getLogs':
      return `${cmd.type}:${cmd.agentId}`;
    case 'kinds.refresh':
    case 'hub.shutdown':
      return cmd.type;
  }
}

export const isCommandPending = (state: AppState, key: string): boolean =>
  Object.values(state.ui.pendingCommands).some((pending) => pending.key === key);

export const isAnyCommandPendingFor = (state: AppState, prefix: string): boolean =>
  Object.values(state.ui.pendingCommands).some((pending) => pending.key.startsWith(prefix));
