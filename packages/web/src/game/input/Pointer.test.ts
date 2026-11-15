import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Point } from '../sim/geometry.js';

import { attachInput, type InputHandlers } from './Pointer.js';

function handlers() {
  const moveVector = vi.fn<(v: Point) => void>();
  const interact = vi.fn<() => void>();
  const h: InputHandlers = {
    screenToWorld: (p) => p,
    hitTestAgent: () => null,
    tapGround: vi.fn(),
    selectAgent: vi.fn(),
    openChat: vi.fn(),
    zoom: vi.fn(),
    moveVector,
    interact,
  };
  return { ...h, moveVector, interact };
}

const key = (target: EventTarget, type: 'keydown' | 'keyup', k: string): KeyboardEvent => {
  const ev = new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
};

describe('attachInput keyboard', () => {
  let host: HTMLDivElement;
  let button: HTMLButtonElement;
  let detach: () => void;
  let h: ReturnType<typeof handlers>;

  beforeEach(() => {
    host = document.createElement('div');
    button = document.createElement('button');
    button.textContent = 'Allow once';
    document.body.append(host, button);
    h = handlers();
    detach = attachInput(host, h);
  });
  afterEach(() => {
    detach();
    host.remove();
    button.remove();
  });

  it('drives the game when nothing in the HUD has focus', () => {
    const down = key(document.body, 'keydown', 'ArrowUp');
    expect(down.defaultPrevented).toBe(true);
    expect(h.moveVector).toHaveBeenLastCalledWith({ x: 0, y: -1 });
    key(document.body, 'keyup', 'ArrowUp');
    expect(h.moveVector).toHaveBeenLastCalledWith({ x: 0, y: 0 });
    key(document.body, 'keydown', 'Enter');
    expect(h.interact).toHaveBeenCalledTimes(1);
  });

  it('leaves Enter and arrows to a focused HUD control', () => {
    button.focus();
    key(button, 'keydown', 'Enter');
    expect(h.interact).not.toHaveBeenCalled();
    const arrow = key(button, 'keydown', 'ArrowDown');
    expect(arrow.defaultPrevented).toBe(false);
    expect(h.moveVector).not.toHaveBeenCalled();
  });

  it('releases held keys when focus moves into the HUD', () => {
    key(document.body, 'keydown', 'w');
    expect(h.moveVector).toHaveBeenLastCalledWith({ x: 0, y: -1 });
    button.focus();
    expect(h.moveVector).toHaveBeenLastCalledWith({ x: 0, y: 0 });
  });
});
