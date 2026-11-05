import { describe, expect, it } from 'vitest';

import { Camera, ZOOM_STEPS } from './Camera.js';

const cam = (): Camera => {
  const c = new Camera(2400, 1400, { x: 1200, y: 700 });
  c.setViewport(800, 600);
  return c;
};

describe('Camera', () => {
  it('clamps the centre so the viewport stays inside the map', () => {
    const c = cam();
    c.jumpTo({ x: 0, y: 0 });
    expect(c.centre).toEqual({ x: 400, y: 300 });
    c.jumpTo({ x: 99_999, y: 99_999 });
    expect(c.centre).toEqual({ x: 2000, y: 1100 });
  });

  it('centres a map smaller than the viewport', () => {
    const c = new Camera(400, 300, { x: 0, y: 0 });
    c.setViewport(800, 600);
    expect(c.centre).toEqual({ x: 200, y: 150 });
  });

  it('steps through discrete zoom levels and re-clamps', () => {
    const c = cam();
    expect(c.zoom).toBe(1);
    expect(c.zoomBy(1)).toBe(true);
    expect(c.zoom).toBe(1.5);
    for (let i = 0; i < 10; i++) c.zoomBy(1);
    expect(c.zoom).toBe(ZOOM_STEPS[ZOOM_STEPS.length - 1]);
    expect(c.zoomBy(1)).toBe(false);
    for (let i = 0; i < 10; i++) c.zoomBy(-1);
    expect(c.zoom).toBe(ZOOM_STEPS[0]);
    // At 0.5 the 800x600 viewport shows 1600x1200 of world: centre clamps accordingly.
    c.jumpTo({ x: 0, y: 0 });
    expect(c.centre).toEqual({ x: 800, y: 600 });
  });

  it('uses integer offsets at zoom 1', () => {
    const c = cam();
    c.jumpTo({ x: 1000.37, y: 700.51 });
    const t = c.transform();
    expect(Number.isInteger(t.x)).toBe(true);
    expect(Number.isInteger(t.y)).toBe(true);
    expect(t.scale).toBe(1);
  });

  it('snaps offsets to the device-pixel grid at every zoom and DPR', () => {
    for (const res of [1, 1.25, 1.5, 2]) {
      for (const z of ZOOM_STEPS) {
        const c = cam();
        c.setResolution(res);
        c.setZoom(z);
        c.jumpTo({ x: 1000.37, y: 700.51 });
        const t = c.transform();
        expect(Math.abs(t.x * res - Math.round(t.x * res))).toBeLessThan(1e-9);
        expect(Math.abs(t.y * res - Math.round(t.y * res))).toBeLessThan(1e-9);
      }
    }
  });

  it('places the overlay exactly where the renderer draws the sprite', () => {
    const c = cam();
    c.setResolution(1.5);
    c.setZoom(1.5);
    for (let i = 0; i < 50; i++) {
      c.update({ x: 1000 + i * 3.7, y: 700 + i * 1.3 }, 16);
      const ex = 100.5 + i * 0.37;
      const t = c.transform();
      // Renderer: sprite at round(e.x) inside the world container, then roundPixels.
      const sprite = Math.round((Math.round(ex) * t.scale + t.x) * 1.5) / 1.5;
      // Overlay: rounded world position through worldToScreen, then the same snap.
      const plate = c.snap(c.worldToScreen({ x: Math.round(ex), y: 0 }).x);
      expect(plate).toBeCloseTo(sprite, 9);
    }
  });

  it('worldToScreen / screenToWorld round-trip at every zoom', () => {
    const c = cam();
    c.setZoom(0.5);
    for (const z of ZOOM_STEPS) {
      c.setZoom(z);
      c.jumpTo({ x: 1234, y: 567 });
      for (const p of [
        { x: 1200, y: 700 },
        { x: 0, y: 0 },
        { x: 2400, y: 1400 },
        { x: 1234.5, y: 567.25 },
      ]) {
        const s = c.worldToScreen(p);
        const back = c.screenToWorld(s);
        expect(back.x).toBeCloseTo(p.x, 6);
        expect(back.y).toBeCloseTo(p.y, 6);
      }
    }
  });

  it('puts the followed point at the viewport centre', () => {
    const c = cam();
    c.jumpTo({ x: 1000, y: 700 });
    expect(c.worldToScreen({ x: 1000, y: 700 })).toEqual({ x: 400, y: 300 });
  });

  it('eases towards the target and snaps when instant', () => {
    const c = cam();
    c.jumpTo({ x: 1000, y: 700 });
    c.update({ x: 1100, y: 700 }, 16);
    expect(c.centre.x).toBeGreaterThan(1000);
    expect(c.centre.x).toBeLessThan(1100);
    c.update({ x: 1100, y: 700 }, 16, true);
    expect(c.centre.x).toBe(1100);
  });
});
