import { clamp, type Point } from '../sim/geometry.js';

export const ZOOM_STEPS: readonly number[] = [0.5, 0.75, 1, 1.5, 2];
const FOLLOW_LERP_PER_MS = 0.008;

export interface CameraTransform {
  x: number;
  y: number;
  scale: number;
}

/**
 * Pure camera: world-space centre + discrete zoom, clamped to the map, with a
 * single `worldToScreen` shared by the Pixi scene and the DOM overlay.
 * Screen coordinates are relative to the canvas top-left.
 */
export class Camera {
  private cx: number;
  private cy: number;
  private zoomIndex = ZOOM_STEPS.indexOf(1);
  private viewW = 1;
  private viewH = 1;

  constructor(
    private readonly mapW: number,
    private readonly mapH: number,
    start: Point,
  ) {
    this.cx = start.x;
    this.cy = start.y;
  }

  get zoom(): number {
    return ZOOM_STEPS[this.zoomIndex] ?? 1;
  }

  get centre(): Point {
    return { x: this.cx, y: this.cy };
  }

  get viewport(): { w: number; h: number } {
    return { w: this.viewW, h: this.viewH };
  }

  setViewport(w: number, h: number): void {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
    this.clampCentre();
  }

  /** Snaps to the target. */
  jumpTo(p: Point): void {
    this.cx = p.x;
    this.cy = p.y;
    this.clampCentre();
  }

  /** Eases towards the target (frame-rate independent); `instant` snaps (reduced motion). */
  update(target: Point, dtMs: number, instant = false): void {
    if (instant) {
      this.jumpTo(target);
      return;
    }
    const t = 1 - Math.exp(-FOLLOW_LERP_PER_MS * dtMs);
    this.cx += (target.x - this.cx) * t;
    this.cy += (target.y - this.cy) * t;
    this.clampCentre();
  }

  /** +1 zooms in one step, -1 out. Returns whether the zoom changed. */
  zoomBy(direction: 1 | -1): boolean {
    const next = clamp(this.zoomIndex + direction, 0, ZOOM_STEPS.length - 1);
    if (next === this.zoomIndex) return false;
    this.zoomIndex = next;
    this.clampCentre();
    return true;
  }

  setZoom(zoom: number): void {
    const idx = ZOOM_STEPS.indexOf(zoom);
    if (idx !== -1) {
      this.zoomIndex = idx;
      this.clampCentre();
    }
  }

  /** Container transform: integer pixel offsets at zoom 1 keep pixel art crisp. */
  transform(): CameraTransform {
    const z = this.zoom;
    let x = this.viewW / 2 - this.cx * z;
    let y = this.viewH / 2 - this.cy * z;
    if (z === 1) {
      x = Math.round(x);
      y = Math.round(y);
    }
    return { x, y, scale: z };
  }

  worldToScreen(p: Point): Point {
    const t = this.transform();
    return { x: p.x * t.scale + t.x, y: p.y * t.scale + t.y };
  }

  screenToWorld(p: Point): Point {
    const t = this.transform();
    return { x: (p.x - t.x) / t.scale, y: (p.y - t.y) / t.scale };
  }

  private clampCentre(): void {
    const z = this.zoom;
    const halfW = this.viewW / 2 / z;
    const halfH = this.viewH / 2 / z;
    this.cx = halfW * 2 >= this.mapW ? this.mapW / 2 : clamp(this.cx, halfW, this.mapW - halfW);
    this.cy = halfH * 2 >= this.mapH ? this.mapH / 2 : clamp(this.cy, halfH, this.mapH - halfH);
  }
}
