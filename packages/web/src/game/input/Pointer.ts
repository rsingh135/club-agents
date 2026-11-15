import type { Point } from '../sim/geometry.js';

export interface InputHandlers {
  /** Canvas-relative screen point → world. */
  screenToWorld(p: Point): Point;
  /** Agent id under a world point, or null. */
  hitTestAgent(world: Point): string | null;
  tapGround(world: Point): void;
  selectAgent(id: string | null): void;
  openChat(id: string): void;
  zoom(direction: 1 | -1, screen: Point): void;
  /** Keyboard movement vector, components in {-1,0,1}. */
  moveVector(v: Point): void;
  interact(): void;
}

const TAP_MAX_PX = 8;
const TAP_MAX_MS = 400;
const DOUBLE_TAP_MS = 320;
const WHEEL_STEP_MS = 90;

const MOVE_KEYS: Readonly<Record<string, Point>> = {
  w: { x: 0, y: -1 },
  a: { x: -1, y: 0 },
  s: { x: 0, y: 1 },
  d: { x: 1, y: 0 },
  arrowup: { x: 0, y: -1 },
  arrowleft: { x: -1, y: 0 },
  arrowdown: { x: 0, y: 1 },
  arrowright: { x: 1, y: 0 },
};

/**
 * Keys belong to the game only when no HUD control has focus: nothing focused
 * (body / document root) or focus inside the canvas host. Otherwise Enter
 * would also activate the focused button and arrows would hijack lists.
 */
const isGameTarget = (host: HTMLElement, t: EventTarget | null): boolean => {
  if (t === null || t === document.body || t === document.documentElement || t === window) {
    return true;
  }
  return t instanceof Node && host.contains(t);
};

/**
 * Pointer + keyboard input on the canvas host. Tap ground → walk; tap penguin
 * → select; double-tap penguin → chat; wheel → discrete zoom; WASD/arrows →
 * move; E/Enter → interact. Keys are ignored while a HUD control has focus.
 */
export const attachInput = (host: HTMLElement, h: InputHandlers): (() => void) => {
  let down: { x: number; y: number; t: number; id: number } | null = null;
  let lastTap: { t: number; agentId: string | null } | null = null;
  let lastWheel = 0;
  const keys = new Set<string>();

  const local = (ev: PointerEvent | WheelEvent): Point => {
    const r = host.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    const p = local(ev);
    down = { x: p.x, y: p.y, t: performance.now(), id: ev.pointerId };
  };

  const onPointerUp = (ev: PointerEvent): void => {
    if (down?.id !== ev.pointerId) return;
    const p = local(ev);
    const start = down;
    down = null;
    const now = performance.now();
    if (Math.hypot(p.x - start.x, p.y - start.y) > TAP_MAX_PX || now - start.t > TAP_MAX_MS) return;
    const world = h.screenToWorld(p);
    const agentId = h.hitTestAgent(world);
    if (agentId !== null) {
      if (lastTap?.agentId === agentId && now - lastTap.t <= DOUBLE_TAP_MS) {
        lastTap = null;
        h.openChat(agentId);
        return;
      }
      h.selectAgent(agentId);
    } else {
      h.tapGround(world);
    }
    lastTap = { t: now, agentId };
  };

  const onPointerCancel = (): void => {
    down = null;
  };

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const now = performance.now();
    if (now - lastWheel < WHEEL_STEP_MS || ev.deltaY === 0) return;
    lastWheel = now;
    h.zoom(ev.deltaY < 0 ? 1 : -1, local(ev));
  };

  const emitMove = (): void => {
    let x = 0;
    let y = 0;
    for (const k of keys) {
      const v = MOVE_KEYS[k];
      if (v) {
        x += v.x;
        y += v.y;
      }
    }
    h.moveVector({ x: Math.sign(x), y: Math.sign(y) });
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!isGameTarget(host, ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const k = ev.key.toLowerCase();
    if (k in MOVE_KEYS) {
      ev.preventDefault();
      if (!keys.has(k)) {
        keys.add(k);
        emitMove();
      }
      return;
    }
    if (k === 'e' || k === 'enter') {
      if (!ev.repeat) h.interact();
    }
  };

  const onKeyUp = (ev: KeyboardEvent): void => {
    const k = ev.key.toLowerCase();
    if (keys.delete(k)) emitMove();
  };

  const releaseKeys = (): void => {
    if (keys.size > 0) {
      keys.clear();
      emitMove();
    }
  };

  const onBlur = (): void => {
    releaseKeys();
    down = null;
  };

  // Focus moving into the HUD while a key is held: the keyup goes to the HUD
  // control, so let go now rather than walking on forever.
  const onFocusIn = (ev: FocusEvent): void => {
    if (!isGameTarget(host, ev.target)) releaseKeys();
  };

  host.addEventListener('pointerdown', onPointerDown);
  host.addEventListener('pointerup', onPointerUp);
  host.addEventListener('pointercancel', onPointerCancel);
  host.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  document.addEventListener('focusin', onFocusIn);

  return () => {
    host.removeEventListener('pointerdown', onPointerDown);
    host.removeEventListener('pointerup', onPointerUp);
    host.removeEventListener('pointercancel', onPointerCancel);
    host.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('focusin', onFocusIn);
  };
};
