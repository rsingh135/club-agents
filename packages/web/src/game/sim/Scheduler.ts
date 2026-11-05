import type { AnimName } from '../../assets/skins/contract.js';
import type { AgentFacts, ToolKind } from '../bridge.js';
import type { MapData, ZoneId } from '../maps/types.js';

import { dist, type Point } from './geometry.js';
import { createRng, hashSeed, type Rng } from './rng.js';
import {
  deriveIntent,
  DOMINANCE_WINDOW_MS,
  dominantToolKind,
  kindShare,
  DWELL_MS,
  type EmoteKind,
  type Intent,
  pruneSamples,
  sampledKind,
  type ToolSample,
} from './semantics.js';
import type { Behaviour, EntityZone } from './SimState.js';

export const EMOTE_MIN_MS = 1200;
export const EMOTE_HOLD_MS = 3000;
export const EMOTE_QUEUE_CAP = 3;
/**
 * A waiting penguin stands beside the player, far enough that the two
 * nameplates (drawn under the feet) and bodies never overlap.
 */
export const PERMISSION_STANDOFF_PX = 88;
export const PERMISSION_FAR_PX = 600;
/**
 * A penguin that chose the Gate (it was far when it asked) comes on to the
 * player once this close, e.g. one still stepping off the boat when it asked.
 */
export const PERMISSION_NEAR_PX = 320;
export const OVERFLOW_JITTER_PX = 56;
/** Re-target a permission approach only when the player moved this far. */
const PERMISSION_RETARGET_PX = 64;
/** Within this distance of its target a penguin counts as arrived (dwell starts). */
export const ARRIVE_PX = 24;
/**
 * Dwell also counts as served this long after the zone decision even if the
 * penguin never got there (blocked path), so it can never get stuck.
 */
export const MAX_WALK_MS = 20_000;
/**
 * Mid-walk between work zones, a change needs the new kind to have held this
 * share of the whole window: a genuine switch of activity, not alternation.
 */
export const MIDWALK_DOMINANCE = 0.9;

export interface SchedulerDecision {
  agentId: string;
  behaviour: Behaviour;
  zone: EntityZone;
  /** Destination, or null to stay put. */
  target: Point | null;
  /** Pose once stationary. */
  anim: AnimName;
  wander: boolean;
  emote: EmoteKind | null;
}

/** One visible emote at a time, min 1.2s each, bounded backlog, identical cues coalesce. */
export class EmoteQueue {
  private current: { kind: EmoteKind; since: number } | null = null;
  private readonly pending: EmoteKind[] = [];

  push(kind: EmoteKind, now: number): void {
    const tail =
      this.pending.length > 0 ? this.pending[this.pending.length - 1] : this.current?.kind;
    if (tail === kind) return;
    if (this.current === null) {
      this.current = { kind, since: now };
      return;
    }
    if (this.pending.length >= EMOTE_QUEUE_CAP) this.pending.shift();
    this.pending.push(kind);
  }

  visible(now: number): EmoteKind | null {
    if (this.current && now - this.current.since >= EMOTE_MIN_MS && this.pending.length > 0) {
      const next = this.pending.shift();
      if (next) this.current = { kind: next, since: now };
    }
    if (this.current && this.pending.length === 0 && now - this.current.since >= EMOTE_HOLD_MS) {
      this.current = null;
    }
    return this.current?.kind ?? null;
  }

  get pendingCount(): number {
    return this.pending.length;
  }
}

interface AgentRecord {
  samples: ToolSample[];
  idleSince: number | null;
  zone: EntityZone | null;
  /** When the zone was decided. */
  zoneEnteredAt: number;
  /** When the penguin reached the zone's target; dwell counts from here. */
  arrivedAt: number | null;
  /** Behaviour the current zone was entered for. */
  zoneBehaviour: Behaviour | null;
  /** The permission approach chose the Gate (whether or not a slot was free). */
  permissionAtGate: boolean;
  lastStatus: AgentFacts['status'] | null;
  /** Previous tick's dominant kind (wins ties). */
  dominantKind: ToolKind | null;
  slot: { zone: ZoneId; index: number } | null;
  target: Point | null;
  permissionAnchor: Point | null;
  lastEmote: EmoteKind | null;
  emotes: EmoteQueue;
  rng: Rng;
}

export interface SchedulerOptions {
  seed?: number;
  /** Snaps a desired point onto walkable ground. Defaults to identity. */
  snap?: (p: Point) => Point;
}

/**
 * Turns agent facts into per-agent destinations/poses with anti-noise
 * hysteresis: a zone change needs the dominant tool kind over the last 4s AND
 * >= 3s dwell in the current zone (between work zones: counted from arrival
 * there), unless the intent bypasses (permission,
 * error, stop, detach, start). Owns zone slot occupancy and emote queues.
 */
export class Scheduler {
  private readonly records = new Map<string, AgentRecord>();
  private readonly slotOwners: Record<ZoneId, Array<string | null>>;
  private readonly seed: number;
  private readonly snap: (p: Point) => Point;

  constructor(
    private readonly map: MapData,
    opts: SchedulerOptions = {},
  ) {
    this.seed = opts.seed ?? 1;
    this.snap = opts.snap ?? ((p): Point => p);
    this.slotOwners = Object.fromEntries(
      Object.values(map.zones).map((z) => [z.id, z.slots.map(() => null)]),
    ) as Record<ZoneId, Array<string | null>>;
  }

  /** Current emote for the overlay. */
  visibleEmote(agentId: string, now: number): EmoteKind | null {
    return this.records.get(agentId)?.emotes.visible(now) ?? null;
  }

  zoneOf(agentId: string): EntityZone | null {
    return this.records.get(agentId)?.zone ?? null;
  }

  /** Forget an agent and free its slot (entity removed). */
  release(agentId: string): void {
    const rec = this.records.get(agentId);
    if (!rec) return;
    this.releaseSlot(rec);
    this.records.delete(agentId);
  }

  /**
   * Called once per tick. `agentPos` lets the permission approach measure the
   * distance to the player from where the penguin actually is.
   */
  update(
    facts: readonly AgentFacts[],
    player: Point,
    now: number,
    agentPos: (agentId: string) => Point | null,
  ): Map<string, SchedulerDecision> {
    const out = new Map<string, SchedulerDecision>();
    const seen = new Set<string>();
    for (const f of facts) {
      seen.add(f.id);
      out.set(f.id, this.updateOne(f, player, now, agentPos(f.id)));
    }
    for (const id of [...this.records.keys()]) {
      if (!seen.has(id)) this.release(id);
    }
    return out;
  }

  private record(f: AgentFacts): AgentRecord {
    let rec = this.records.get(f.id);
    if (!rec) {
      rec = {
        samples: [],
        idleSince: null,
        zone: null,
        zoneEnteredAt: -Infinity,
        arrivedAt: null,
        zoneBehaviour: null,
        permissionAtGate: false,
        lastStatus: null,
        dominantKind: null,
        slot: null,
        target: null,
        permissionAnchor: null,
        lastEmote: null,
        emotes: new EmoteQueue(),
        rng: createRng(hashSeed(this.seed, f.seed)),
      };
      this.records.set(f.id, rec);
    }
    return rec;
  }

  private updateOne(
    f: AgentFacts,
    player: Point,
    now: number,
    pos: Point | null,
  ): SchedulerDecision {
    const rec = this.record(f);

    // Sample the active kind (only when it changes, so the array stays tiny).
    // Thought gaps count as `think`, so they compete over the window instead
    // of flipping the zone the moment a tool call ends.
    const kind = sampledKind(f);
    const last = rec.samples[rec.samples.length - 1];
    if (last?.kind !== kind) rec.samples.push({ kind, t: now });
    pruneSamples(rec.samples, now);

    if (f.status === 'idle') rec.idleSince ??= now;
    else rec.idleSince = null;

    // A new permission request (e.g. the next one after an approval, while the
    // zone is still `player`) decides afresh where to wait.
    if (f.status === 'awaiting_permission' && rec.lastStatus !== 'awaiting_permission') {
      rec.permissionAtGate = false;
      rec.permissionAnchor = null;
    }
    rec.lastStatus = f.status;

    // First sight has no history: trust the current tool so a reloaded page
    // drops a reading agent straight into the Library instead of the Plaza.
    const dominantKind =
      rec.zone === null
        ? kind
        : dominantToolKind(rec.samples, now, DOMINANCE_WINDOW_MS, rec.dominantKind);
    rec.dominantKind = dominantKind;
    const intent = deriveIntent(f, { dominantKind, idleSince: rec.idleSince }, now);

    const desiredZone: EntityZone = intent.zone === 'stay' ? (rec.zone ?? 'plaza') : intent.zone;
    // Between two work zones, dwell counts from arrival: re-deciding mid-walk
    // on alternating tools would turn a penguin around halfway between
    // far-apart zones and it would never stand anywhere. Mid-walk it changes
    // only for a clear switch (the new kind held ~the whole window). Leaving
    // idle/other states for work (or work for idle) may divert any time.
    if (
      rec.arrivedAt === null &&
      (pos === null || rec.target === null || dist(pos, rec.target) <= ARRIVE_PX)
    ) {
      rec.arrivedAt = now;
    }
    const sinceDecision = now - rec.zoneEnteredAt;
    let dwelled: boolean;
    if (rec.zoneBehaviour !== 'work' || intent.behaviour !== 'work') {
      dwelled = sinceDecision >= DWELL_MS;
    } else if (rec.arrivedAt !== null) {
      dwelled = now - rec.arrivedAt >= DWELL_MS;
    } else {
      dwelled =
        (sinceDecision >= DWELL_MS &&
          kindShare(rec.samples, now, dominantKind) >= MIDWALK_DOMINANCE) ||
        sinceDecision >= DWELL_MS + MAX_WALK_MS;
    }
    const mayChange = intent.bypass || dwelled || rec.zone === null;
    if (desiredZone !== rec.zone && mayChange) {
      this.enterZone(rec, f.id, desiredZone, now, intent.behaviour);
    }

    // Permission: approach the player (or the Gate when far away). Only while
    // actually waiting: once approved the penguin stays where it got to
    // instead of tailing the human for the rest of the turn.
    if (rec.zone === 'player' && f.status === 'awaiting_permission') {
      const from = pos ?? player;
      if (rec.permissionAtGate && dist(from, player) <= PERMISSION_NEAR_PX) {
        this.releaseSlot(rec);
        rec.permissionAtGate = false;
        rec.permissionAnchor = null;
      }
      if (dist(from, player) > PERMISSION_FAR_PX && !rec.permissionAtGate) {
        // Decided once: with every Gate slot taken the overflow point is
        // jittered, so re-deciding each tick would re-path every tick.
        this.releaseSlot(rec);
        rec.permissionAtGate = true;
        rec.slot = this.claimSlot('gate', f.id);
        rec.target = this.slotPoint(rec, 'gate');
        rec.permissionAnchor = null;
      } else if (!rec.permissionAtGate) {
        if (!rec.permissionAnchor || dist(rec.permissionAnchor, player) > PERMISSION_RETARGET_PX) {
          rec.permissionAnchor = { ...player };
          rec.target = this.snap(standoffPoint(player, from, PERMISSION_STANDOFF_PX));
        }
      }
    }

    if (intent.emote !== rec.lastEmote) {
      rec.lastEmote = intent.emote;
      if (intent.emote) rec.emotes.push(intent.emote, now);
    }

    return {
      agentId: f.id,
      behaviour: intent.behaviour,
      zone: rec.zone ?? 'plaza',
      target: rec.target,
      anim: intent.anim,
      wander: intent.wander,
      emote: rec.emotes.visible(now),
    };
  }

  private enterZone(
    rec: AgentRecord,
    agentId: string,
    zone: EntityZone,
    now: number,
    behaviour: Behaviour,
  ): void {
    this.releaseSlot(rec);
    rec.zone = zone;
    rec.zoneEnteredAt = now;
    rec.zoneBehaviour = behaviour;
    rec.arrivedAt = null;
    rec.permissionAnchor = null;
    rec.permissionAtGate = false;
    if (zone === 'player') {
      rec.target = null; // resolved against the player position below
      return;
    }
    rec.slot = this.claimSlot(zone, agentId);
    rec.target = this.slotPoint(rec, zone);
  }

  private claimSlot(zone: ZoneId, agentId: string): { zone: ZoneId; index: number } | null {
    const owners = this.slotOwners[zone];
    const idx = owners.indexOf(null);
    if (idx === -1) return null;
    owners[idx] = agentId;
    return { zone, index: idx };
  }

  private releaseSlot(rec: AgentRecord): void {
    if (!rec.slot) return;
    const owners = this.slotOwners[rec.slot.zone];
    if (owners[rec.slot.index] !== undefined) owners[rec.slot.index] = null;
    rec.slot = null;
  }

  private slotPoint(rec: AgentRecord, zone: ZoneId): Point {
    const z = this.map.zones[zone];
    const slot = rec.slot ? z.slots[rec.slot.index] : undefined;
    if (slot) return slot;
    // Overflow: jitter around the centroid (seeded, so visual tests are stable).
    const a = rec.rng.range(0, Math.PI * 2);
    const r = rec.rng.range(OVERFLOW_JITTER_PX * 0.5, OVERFLOW_JITTER_PX);
    return this.snap({ x: z.centroid.x + Math.cos(a) * r, y: z.centroid.y + Math.sin(a) * r });
  }
}

/** Point `standoff` px away from `anchor`, on the side facing `from`. */
/**
 * Where to wait next to `anchor`: level with it, `standoff` px to the side the
 * penguin approaches from (right when straight above/below). Standing above or
 * below would put one penguin's nameplate over the other's body.
 */
export const standoffPoint = (anchor: Point, from: Point, standoff: number): Point => {
  const side = from.x < anchor.x ? -1 : 1;
  return { x: anchor.x + side * standoff, y: anchor.y };
};

export type { Intent };
