import { Application, type Container } from 'pixi.js';
// The hub serves the app under a CSP without 'unsafe-eval'; this swaps Pixi's
// `new Function` shader/uniform codegen for eval-free equivalents.
import 'pixi.js/unsafe-eval';

import type { AgentFacts, CreateGame, GameApi, GameBridge, GameSettings } from './bridge.js';
import { attachInput } from './input/Pointer.js';
import { mountGuarded, throwIfCancelled } from './mountGuard.js';
import { ISLAND } from './maps/island.js';
import type { MapData } from './maps/types.js';
import { BubbleOverlay, type OverlayItem } from './overlay/BubbleOverlay.js';
import { bubbleTail, BUBBLE_UPDATE_MS, bubbleVisible } from './overlay/bubbleText.js';
import { createBackground, createZoneSigns, PALETTE } from './scene/Background.js';
import { Camera } from './scene/Camera.js';
import { FxLayer } from './scene/Fx.js';
import { createLayers, type Layers } from './scene/Layers.js';
import { PENGUIN_HEIGHT, PENGUIN_WIDTH } from './scene/penguin/dims.js';
import { PenguinView } from './scene/PenguinView.js';
import { createBoatGraphics, createPropViews } from './scene/PropView.js';
import { dist, type Point } from './sim/geometry.js';
import {
  nextWanderDelay,
  pickClearWanderTarget,
  resolveAnim,
  steer,
  stepMover,
  WALK_SPEED,
  WANDER_SPEED,
  facingFor,
} from './sim/Mover.js';
import { createNavMesh, type NavMesh } from './sim/pathfinding/index.js';
import { createRng, hashSeed, hashString, type Rng } from './sim/rng.js';
import { Scheduler, type SchedulerDecision } from './sim/Scheduler.js';
import type { EmoteKind } from './sim/semantics.js';
import { createEntity, type Entity, PLAYER_ID, type SimState } from './sim/SimState.js';
import { usesSoftwareRenderer } from './softwareRenderer.js';

const BOAT_SPEED = 160;
/** Same Blue as `PLAYER_PENGUIN_COLOR` (protocol), which agents never default to. */
const PLAYER_COLOR = 0x2a62c7;
const PLAYER_POS_HZ = 10;
const MAX_FRAME_MS = 1000;
const SUBSTEP_MS = 50;
/** `fast` (e2e, demos): the sim runs this many times faster than real time. */
const FAST_TIME_SCALE = 10;
const GHOST_ALPHA = 0.45;
/**
 * Texels per world pixel of the baked island: sharp up to the closest zoom, and
 * supersampled below it, which smooths edges without a multisampled bake (that
 * stalls page start-up for seconds on a CPU rasteriser).
 */
const BAKED_BACKGROUND_RESOLUTION = 2;

interface AgentRuntime {
  view: PenguinView;
  boat: Container | null;
  lastEmote: EmoteKind | null;
  /** Placed at its first slot without walking (page reload / pre-existing agents). */
  placed: boolean;
  bubble: { at: number; item: OverlayItem['bubble'] };
}

class Game implements GameApi {
  private readonly sim: SimState;
  private readonly rng: Rng;
  private readonly nav: NavMesh;
  private readonly scheduler: Scheduler;
  private readonly camera: Camera;
  private readonly layers: Layers;
  private readonly fx: FxLayer;
  private readonly overlay: BubbleOverlay;
  private readonly runtimes = new Map<string, AgentRuntime>();
  private playerView: PenguinView;
  private facts: readonly AgentFacts[];
  private selectedId: string | null;
  private settings: GameSettings;
  private focusId: string | null = null;
  private moveVec: Point = { x: 0, y: 0 };
  private lastPlayerSent: { t: number; x: number; y: number } = { t: -Infinity, x: NaN, y: NaN };
  private readonly disposers: Array<() => void> = [];
  private destroyed = false;
  /** Sim time per unit of real time (`FAST_TIME_SCALE` under `fast`). */
  timeScale = 1;

  constructor(
    private readonly app: Application,
    private readonly host: HTMLElement,
    private readonly bridge: GameBridge,
    private readonly map: MapData,
    seed: number,
    /** WebGL runs on the CPU here: trade some crispness for frame rate. */
    softwareRenderer = false,
  ) {
    this.rng = createRng(seed);
    this.nav = createNavMesh(map);
    this.scheduler = new Scheduler(map, { seed, snap: (p) => this.nav.nearestWalkable(p) });
    this.layers = createLayers(app.stage);
    const background = createBackground(map, createRng(hashSeed(seed, 7)));
    // A CPU rasteriser repaints every layered fill of the island each frame;
    // one baked texture costs it a single pass. A GPU keeps the live vectors,
    // which stay crisp at every zoom.
    if (softwareRenderer) {
      background.cacheAsTexture({ resolution: BAKED_BACKGROUND_RESOLUTION, antialias: false });
    }
    this.layers.background.addChild(background);
    this.layers.labels.addChild(createZoneSigns(map));
    createPropViews(map, this.layers);
    this.fx = new FxLayer(this.layers.fx, createRng(hashSeed(seed, 11)));
    this.overlay = new BubbleOverlay(host);

    const player = createEntity({
      id: PLAYER_ID,
      kind: 'player',
      x: map.spawn.x,
      y: map.spawn.y,
      rng: createRng(hashSeed(seed, 3)),
      displayName: 'You',
      kindId: 'player',
      color: PLAYER_COLOR,
    });
    this.sim = { now: 0, entities: new Map(), player, departed: new Set(), fx: [] };
    this.playerView = new PenguinView(PLAYER_COLOR, PLAYER_ID);
    this.layers.entities.addChild(this.playerView.container);

    this.camera = new Camera(map.width, map.height, map.spawn);
    this.camera.setResolution(app.renderer.resolution);
    this.camera.setViewport(
      app.renderer.width / app.renderer.resolution,
      app.renderer.height / app.renderer.resolution,
    );

    this.facts = bridge.getAgentFacts();
    this.selectedId = bridge.getSelectedAgentId();
    this.settings = bridge.getSettings();
    this.applySettings();
    this.disposers.push(
      bridge.subscribeAgentFacts((f) => {
        this.facts = f;
      }),
      bridge.subscribeSelection((id) => {
        this.selectedId = id;
      }),
      bridge.subscribeSettings((s) => {
        this.settings = s;
        this.applySettings();
      }),
      attachInput(host, {
        screenToWorld: (p) => this.camera.screenToWorld(p),
        hitTestAgent: (w) => this.hitTestAgent(w),
        tapGround: (w) => {
          this.walkPlayerTo(w);
        },
        selectAgent: (id) => {
          bridge.select(id);
        },
        openChat: (id) => {
          bridge.openChat(id);
        },
        zoom: (dir) => {
          this.camera.zoomBy(dir);
        },
        moveVector: (v) => {
          this.moveVec = v;
          if (v.x !== 0 || v.y !== 0) {
            this.focusId = null;
            this.sim.player.path = [];
            this.sim.player.target = null;
          }
        },
        interact: () => {
          this.interact();
        },
      }),
    );

    const ro = new ResizeObserver(() => {
      this.resize();
    });
    ro.observe(host);
    this.disposers.push(() => {
      ro.disconnect();
    });
    this.resize();
  }

  // ----------------------------------------------------------------- GameApi

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const d of this.disposers) d();
    this.disposers.length = 0;
    for (const rt of this.runtimes.values()) {
      rt.view.destroy();
      rt.boat?.destroy();
    }
    this.runtimes.clear();
    this.overlay.destroy();
    this.fx.clear();
    this.app.destroy(true, { children: true });
  }

  focusAgent(agentId: string): void {
    if (this.sim.entities.has(agentId)) this.focusId = agentId;
  }

  worldToScreen(p: Point): Point {
    return this.camera.worldToScreen(p);
  }

  readonly debug: GameApi['debug'] = {
    entities: () => {
      const out: ReturnType<GameApi['debug']['entities']> = [];
      const p = this.sim.player;
      out.push({ agentId: PLAYER_ID, x: p.x, y: p.y, zone: p.zone ?? 'none', anim: p.anim });
      for (const e of this.sim.entities.values()) {
        out.push({ agentId: e.id, x: e.x, y: e.y, zone: e.zone ?? 'none', anim: e.anim });
      }
      return out;
    },
  };

  // -------------------------------------------------------------------- tick

  /**
   * One ticker frame: sub-steps the sim, then syncs views, camera and overlay.
   * `wallMs` is real elapsed time (not Pixi's `deltaMS`, which Pixi caps at
   * 100 ms, so below 10 fps the world would fall behind the agents it shows).
   * One frame advances the sim at most `MAX_FRAME_MS` (a background tab, or
   * `fast` on a slow machine), so a slow frame never queues even more work.
   */
  frame(wallMs: number): void {
    if (this.destroyed) return;
    const deltaMS = Math.min(wallMs * this.timeScale, MAX_FRAME_MS);
    let dt = deltaMS;
    while (dt > 0) {
      const step = Math.min(dt, SUBSTEP_MS);
      this.simStep(step);
      dt -= step;
    }
    this.render(deltaMS);
  }

  private simStep(dt: number): void {
    const sim = this.sim;
    sim.now += dt;
    this.syncEntities();
    // Only agents with a live entity: departed penguins must not hold zone slots.
    const live = this.facts.filter((f) => sim.entities.has(f.id));
    const decisions = this.scheduler.update(
      live,
      { x: sim.player.x, y: sim.player.y },
      sim.now,
      (id) => {
        const e = sim.entities.get(id);
        return e ? { x: e.x, y: e.y } : null;
      },
    );
    for (const e of sim.entities.values()) {
      const d = decisions.get(e.id);
      if (d) this.applyDecision(e, d);
      this.stepAgent(e, dt);
    }
    this.stepPlayer(dt);
    for (const ev of sim.fx) this.fx.spawn(ev);
    sim.fx.length = 0;
  }

  private render(deltaMS: number): void {
    const sim = this.sim;
    const frameMs = deltaMS;
    for (const [id, e] of sim.entities) {
      if (e.removed) {
        this.removeEntity(id);
        continue;
      }
      const rt = this.runtimes.get(id);
      if (!rt) continue;
      rt.view.sync(e, this.selectedId === id, frameMs);
      if (e.ride && rt.boat) {
        rt.boat.visible = true;
        rt.boat.position.set(Math.round(e.x), Math.round(e.y + 6));
        rt.boat.zIndex = e.y + 7;
      } else if (rt.boat) {
        rt.boat.visible = false;
      }
    }
    this.playerView.sync(sim.player, false, frameMs);
    this.fx.update(deltaMS);

    const focus = this.focusId !== null ? sim.entities.get(this.focusId) : undefined;
    const target = focus ?? sim.player;
    this.camera.update({ x: target.x, y: target.y - 16 }, deltaMS, this.settings.reducedMotion);
    const t = this.camera.transform();
    this.layers.world.position.set(t.x, t.y);
    this.layers.world.scale.set(t.scale);

    this.layoutOverlay();
    this.publishPlayerPos();
  }

  // ---------------------------------------------------------------- entities

  private syncEntities(): void {
    const sim = this.sim;
    const seen = new Set<string>();
    for (const f of this.facts) {
      seen.add(f.id);
      const leaving = f.status === 'stopping' || f.status === 'stopped';
      if (sim.departed.has(f.id)) {
        if (leaving) continue;
        sim.departed.delete(f.id);
      }
      let e = sim.entities.get(f.id);
      if (!e) {
        if (f.status === 'stopped') {
          sim.departed.add(f.id);
          continue;
        }
        e = this.spawnEntity(f);
      }
      if (e.displayName !== f.displayName) e.displayName = f.displayName;
      if (e.kindId !== f.kindId) e.kindId = f.kindId;
      if (e.color !== f.color) {
        e.color = f.color;
        this.runtimes.get(f.id)?.view.setTint(f.color);
      }
    }
    for (const id of [...sim.entities.keys()]) {
      if (!seen.has(id)) this.removeEntity(id);
    }
    for (const id of [...sim.departed]) {
      if (!seen.has(id)) sim.departed.delete(id);
    }
  }

  private spawnEntity(f: AgentFacts): Entity {
    const arriving = f.status === 'starting';
    const boatStart = this.map.boatPath[0] ?? this.map.dockLanding;
    const boatEnd = this.map.boatPath[this.map.boatPath.length - 1] ?? this.map.dockLanding;
    const plaza = this.map.zones.plaza.centroid;
    const e = createEntity({
      id: f.id,
      kind: 'agent',
      x: arriving ? boatStart.x : plaza.x,
      y: arriving ? boatStart.y : plaza.y,
      rng: createRng(hashSeed(f.seed, hashString(f.id))),
      displayName: f.displayName,
      kindId: f.kindId,
      color: f.color,
    });
    if (arriving) {
      e.ride = {
        phase: 'in',
        from: boatStart,
        to: boatEnd,
        startedAt: this.sim.now,
        durationMs: this.rideDuration(boatStart, boatEnd),
      };
      e.facing = 'left';
    }
    this.sim.entities.set(f.id, e);
    const view = new PenguinView(f.color, f.id);
    this.layers.entities.addChild(view.container);
    const boat = createBoatGraphics();
    boat.visible = false;
    this.layers.entities.addChild(boat);
    this.runtimes.set(f.id, {
      view,
      boat,
      lastEmote: null,
      placed: arriving,
      bubble: { at: -Infinity, item: null },
    });
    return e;
  }

  private removeEntity(id: string): void {
    const rt = this.runtimes.get(id);
    rt?.view.destroy();
    rt?.boat?.destroy();
    this.runtimes.delete(id);
    this.sim.entities.delete(id);
    this.scheduler.release(id);
    if (this.focusId === id) this.focusId = null;
  }

  private rideDuration(a: Point, b: Point): number {
    const ms = (dist(a, b) / BOAT_SPEED) * 1000;
    return this.settings.reducedMotion ? Math.min(ms, 400) : ms;
  }

  private applyDecision(e: Entity, d: SchedulerDecision): void {
    const rt = this.runtimes.get(e.id);
    const prevBehaviour = e.behaviour;
    e.behaviour = d.behaviour;
    e.zone = d.zone;
    e.poseAnim = d.anim;
    e.wanderAllowed = d.wander && !this.settings.reducedMotion;
    e.alpha = d.behaviour === 'ghost' ? GHOST_ALPHA : 1;

    if (d.behaviour === 'slumped' && prevBehaviour !== 'slumped') {
      this.sim.fx.push({ kind: 'smoke', x: e.x, y: e.y });
    }
    if (rt && d.emote !== rt.lastEmote) {
      if (d.emote === 'delete') this.sim.fx.push({ kind: 'delete', x: e.x, y: e.y });
      rt.lastEmote = d.emote;
    }

    if (e.ride) return; // on the boat: no walking until it docks

    if (rt && !rt.placed && d.target) this.place(e, rt, d.target);

    if (d.behaviour === 'depart') {
      this.setTarget(e, this.map.dockLanding, rt);
      return;
    }
    if (d.behaviour === 'slumped' || d.behaviour === 'ghost') {
      e.path = [];
      e.wanderAllowed = false;
      return;
    }
    if (d.target) this.setTarget(e, d.target, rt);
  }

  /** Drops an entity straight onto its first spot (pre-existing agents after a reload). */
  private place(e: Entity, rt: AgentRuntime, target: Point): void {
    rt.placed = true;
    const p = this.nav.nearestWalkable(target);
    e.x = p.x;
    e.y = p.y;
    e.path = [];
    e.target = target;
    e.wanderHome = target;
  }

  private setTarget(e: Entity, target: Point, rt: AgentRuntime | undefined): void {
    if (e.target && dist(e.target, target) < 1) return;
    if (rt && !rt.placed) {
      this.place(e, rt, target);
      return;
    }
    e.target = target;
    e.wanderHome = target;
    e.speed = WALK_SPEED;
    e.path = this.nav.findPath({ x: e.x, y: e.y }, target);
  }

  private stepAgent(e: Entity, dt: number): void {
    const sim = this.sim;
    if (e.ride) {
      const r = e.ride;
      const t = Math.min(1, (sim.now - r.startedAt) / Math.max(1, r.durationMs));
      e.x = r.from.x + (r.to.x - r.from.x) * t;
      e.y = r.from.y + (r.to.y - r.from.y) * t;
      e.facing = facingFor(r.to.x - r.from.x, 0, e.facing);
      e.anim = 'idle_side';
      if (t >= 1) {
        if (r.phase === 'in') {
          e.ride = null;
          e.x = this.map.dockLanding.x;
          e.y = this.map.dockLanding.y;
          e.facing = 'up';
          sim.fx.push({ kind: 'splash', x: r.to.x, y: r.to.y });
          if (e.target) e.path = this.nav.findPath({ x: e.x, y: e.y }, e.target);
        } else {
          e.removed = true;
          sim.departed.add(e.id);
        }
      }
      return;
    }

    if (e.path.length > 0) {
      const res = stepMover(e, dt);
      if (res.arrived && e.behaviour === 'depart' && dist(e, this.map.dockLanding) < 2) {
        this.boardBoat(e);
      }
      return;
    }

    if (e.behaviour === 'depart' && dist(e, this.map.dockLanding) < 2) {
      this.boardBoat(e);
      return;
    }

    if (e.wanderAllowed && e.wanderHome && sim.now >= e.nextWanderAt) {
      const candidate = pickClearWanderTarget(e, e.wanderHome, this.occupiedBy(e), (p) =>
        this.nav.isWalkable(p),
      );
      if (candidate !== null) {
        e.speed = WANDER_SPEED;
        e.path = this.nav.findPath({ x: e.x, y: e.y }, candidate);
      }
      e.nextWanderAt = sim.now + nextWanderDelay(e);
    }
    e.anim = resolveAnim(e);
  }

  /**
   * Where a wandering penguin should not stop: every other penguin (player
   * included), where each is heading, and every prop (lamps, signs, trees).
   */
  private occupiedBy(self: Entity): Point[] {
    const out: Point[] = this.map.props.map((p) => ({
      x: p.rect.x + p.rect.w / 2,
      y: p.rect.y + p.rect.h / 2,
    }));
    for (const other of [this.sim.player, ...this.sim.entities.values()]) {
      if (other === self || other.removed) continue;
      out.push({ x: other.x, y: other.y });
      const end = other.path[other.path.length - 1];
      if (end !== undefined) out.push(end);
    }
    return out;
  }

  private boardBoat(e: Entity): void {
    const berth = this.map.boatPath[this.map.boatPath.length - 1] ?? this.map.dockLanding;
    const away = this.map.boatPath[0] ?? berth;
    e.ride = {
      phase: 'out',
      from: berth,
      to: away,
      startedAt: this.sim.now,
      durationMs: this.rideDuration(berth, away),
    };
    e.path = [];
    e.target = null;
  }

  private stepPlayer(dt: number): void {
    const p = this.sim.player;
    if (this.moveVec.x !== 0 || this.moveVec.y !== 0) {
      const next = steer(p, this.moveVec, dt);
      if (this.nav.isWalkable(next)) {
        p.x = next.x;
        p.y = next.y;
      } else if (this.nav.isWalkable({ x: next.x, y: p.y })) {
        p.x = next.x;
      } else if (this.nav.isWalkable({ x: p.x, y: next.y })) {
        p.y = next.y;
      }
      p.facing = facingFor(this.moveVec.x, this.moveVec.y, p.facing);
      p.anim = p.facing === 'down' ? 'walk_down' : p.facing === 'up' ? 'walk_up' : 'walk_side';
      return;
    }
    if (p.path.length > 0) {
      stepMover(p, dt);
      return;
    }
    p.anim = resolveAnim(p);
  }

  private walkPlayerTo(world: Point): void {
    if (!this.nav.isWalkable(world)) return;
    const p = this.sim.player;
    p.speed = WALK_SPEED;
    p.target = world;
    p.path = this.nav.findPath({ x: p.x, y: p.y }, world);
    this.focusId = null;
  }

  /** E/Enter: open chat with the selected agent, else the nearest one within reach. */
  private interact(): void {
    const p = this.sim.player;
    let best: Entity | null = null;
    let bestD = 96;
    for (const e of this.sim.entities.values()) {
      const d = dist(e, p);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    const id =
      this.selectedId !== null && this.sim.entities.has(this.selectedId)
        ? this.selectedId
        : best?.id;
    if (id !== undefined) this.bridge.openChat(id);
  }

  private hitTestAgent(w: Point): string | null {
    let hit: Entity | null = null;
    for (const e of this.sim.entities.values()) {
      if (e.removed) continue;
      const inside =
        Math.abs(w.x - e.x) <= PENGUIN_WIDTH / 2 && w.y <= e.y + 4 && w.y >= e.y - PENGUIN_HEIGHT;
      if (inside && (!hit || e.y > hit.y)) hit = e;
    }
    return hit?.id ?? null;
  }

  // ----------------------------------------------------------------- overlay

  private layoutOverlay(): void {
    const sim = this.sim;
    const wall = Date.now();
    const perf = performance.now();
    const items: OverlayItem[] = [];
    const player = sim.player;
    items.push({
      id: PLAYER_ID,
      displayName: player.displayName,
      kindId: 'player',
      color: PLAYER_COLOR,
      // Same rounding as PenguinView.sync, so plates sit exactly on sprites.
      x: Math.round(player.x),
      y: Math.round(player.y),
      alpha: 1,
      selected: false,
      isPlayer: true,
      alert: false,
      plan: null,
      usagePct: null,
      emote: null,
      bubble: null,
    });
    for (const f of this.facts) {
      const e = sim.entities.get(f.id);
      const rt = this.runtimes.get(f.id);
      if (!e || !rt || e.removed) continue;
      const selected = this.selectedId === f.id;
      if (perf - rt.bubble.at >= BUBBLE_UPDATE_MS) {
        rt.bubble.at = perf;
        const b = this.bridge.getBubbleText(f.id);
        let item: OverlayItem['bubble'] = null;
        if (
          b !== null &&
          bubbleVisible({
            selected,
            distanceToPlayer: dist(e, player),
            showAll: this.settings.showAllBubbles,
            completedAt: b.completedAt,
            now: wall,
          })
        ) {
          const text = bubbleTail(b.text);
          if (text.length > 0) item = { text, role: b.role };
        }
        rt.bubble.item = item;
      }
      const emote = this.scheduler.visibleEmote(f.id, sim.now);
      items.push({
        id: f.id,
        displayName: e.displayName,
        kindId: e.kindId,
        color: e.color,
        x: Math.round(e.x),
        y: Math.round(e.y),
        alpha: e.alpha,
        selected,
        isPlayer: false,
        alert: f.status === 'awaiting_permission',
        plan: f.hasPlan ? { done: f.planDone, total: f.planTotal } : null,
        usagePct: f.usagePct,
        emote,
        bubble: rt.bubble.item ?? (emote === 'thought' ? { text: '…', role: 'thought' } : null),
      });
    }
    this.overlay.layout(
      items,
      (p) => this.camera.worldToScreen(p),
      this.camera.zoom,
      this.camera.viewport,
      (v) => this.camera.snap(v),
    );
  }

  private publishPlayerPos(): void {
    const p = this.sim.player;
    const t = performance.now();
    const last = this.lastPlayerSent;
    if (t - last.t < 1000 / PLAYER_POS_HZ) return;
    if (last.x === p.x && last.y === p.y) return;
    this.lastPlayerSent = { t, x: p.x, y: p.y };
    this.bridge.setPlayerPos({ x: p.x, y: p.y });
  }

  // ---------------------------------------------------------------- settings

  private applySettings(): void {
    this.fx.enabled = !this.settings.reducedMotion;
    if (this.settings.reducedMotion) this.fx.clear();
    this.overlay.setReducedMotion(this.settings.reducedMotion);
    this.layers.debug.visible = this.settings.debug;
  }

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.app.renderer.resize(w, h);
    this.camera.setViewport(w, h);
  }
}

/** Zone signs are Pixi Text: the web font must be ready before they rasterise. */
const loadWorldFont = async (): Promise<void> => {
  try {
    await document.fonts.load('700 15px "Fredoka Variable"');
  } catch {
    // Falls back to the next family in the sign style.
  }
};

/**
 * Mounts the PixiJS world into `host`. See `bridge.ts` for the contract.
 * `fast` runs the ticker at x10, `freeze` performs one sim step then stops the
 * ticker (deterministic screenshot), `seed` fixes every RNG.
 */
export const createGame: CreateGame = async (host, bridge, opts = {}) => {
  const seed = opts.seed ?? Date.now() >>> 0;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  host.style.overflow = 'hidden';

  const softwareRenderer = usesSoftwareRenderer();
  const app = new Application();
  await app.init({
    width: Math.max(1, host.clientWidth || 800),
    height: Math.max(1, host.clientHeight || 600),
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
    roundPixels: true,
    // MSAA about halves the frame rate when WebGL runs on the CPU.
    antialias: !softwareRenderer,
    backgroundColor: PALETTE.water,
    preference: 'webgl',
  });
  // Everything after init may throw (texture limits, a skin provider, a
  // cancelled mount): never leave the renderer or its canvas behind.
  const game = await mountGuarded(host, app, async () => {
    throwIfCancelled(opts.signal);
    app.canvas.setAttribute('aria-hidden', 'true');
    app.canvas.style.display = 'block';
    app.canvas.style.touchAction = 'none';
    app.canvas.style.userSelect = 'none';
    host.appendChild(app.canvas);

    await loadWorldFont();
    throwIfCancelled(opts.signal);
    return new Game(app, host, bridge, ISLAND, seed, softwareRenderer);
  });

  if (opts.fast) game.timeScale = FAST_TIME_SCALE;
  if (opts.freeze) {
    app.ticker.stop();
    game.frame(16);
    app.render();
  } else {
    app.ticker.add((ticker) => {
      game.frame(ticker.elapsedMS);
    });
    game.frame(16);
    app.render();
  }
  return game;
};
