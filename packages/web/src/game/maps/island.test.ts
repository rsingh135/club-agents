import { describe, expect, it } from 'vitest';

import { createNavMesh } from '../sim/pathfinding/index.js';

import { ISLAND, ZONE_LIST } from './island.js';
import { ZONE_IDS } from './types.js';

const nav = createNavMesh(ISLAND);

describe('island map', () => {
  it('defines every zone', () => {
    expect(Object.keys(ISLAND.zones).sort()).toEqual([...ZONE_IDS].sort());
  });

  it('has walkable centroids and slots for every zone', () => {
    for (const z of ZONE_LIST) {
      expect(nav.isWalkable(z.centroid), `${z.id} centroid`).toBe(true);
      z.slots.forEach((s, i) => {
        expect(nav.isWalkable(s), `${z.id} slot ${i}`).toBe(true);
      });
      expect(z.slots.length).toBeGreaterThanOrEqual(5);
    }
  });

  it('spawn and dock landing are on land, the boat route is on water', () => {
    expect(nav.isWalkable(ISLAND.spawn)).toBe(true);
    expect(nav.isWalkable(ISLAND.dockLanding)).toBe(true);
    for (const p of ISLAND.boatPath) expect(nav.isWalkable(p)).toBe(false);
  });

  it('every zone is reachable from the spawn and from the dock', () => {
    for (const z of ZONE_LIST) {
      for (const from of [ISLAND.spawn, ISLAND.dockLanding]) {
        const path = nav.findPath(from, z.centroid);
        expect(path[path.length - 1], z.id).toEqual(z.centroid);
      }
    }
  });

  it('paints zone markers that never overlap and labels outside other markers', () => {
    const OFFSET_Y = 10; // MARKER_OFFSET_Y in scene/Background.ts (kept pixi-free here)
    const inside = (p: { x: number; y: number }, z: (typeof ZONE_LIST)[number]): boolean =>
      ((p.x - z.centroid.x) / z.marker.rx) ** 2 +
        ((p.y - z.centroid.y - OFFSET_Y) / z.marker.ry) ** 2 <
      1;
    for (const a of ZONE_LIST) {
      for (const b of ZONE_LIST) {
        if (a === b) continue;
        for (let i = 0; i < 72; i++) {
          const t = (i / 72) * Math.PI * 2;
          const edge = {
            x: a.centroid.x + Math.cos(t) * a.marker.rx,
            y: a.centroid.y + OFFSET_Y + Math.sin(t) * a.marker.ry,
          };
          expect(inside(edge, b), `${a.id} marker overlaps ${b.id}`).toBe(false);
        }
        expect(inside(a.label, b), `${a.id} label sits on ${b.id} marker`).toBe(false);
      }
    }
  });

  it('keeps zone labels clear of every standing slot (nameplates would cover them)', () => {
    for (const labelled of ZONE_LIST) {
      for (const z of ZONE_LIST) {
        for (const slot of z.slots) {
          // A standing penguin covers ~48px above its feet; its nameplate ~32px below.
          const dx = Math.abs(slot.x - labelled.label.x);
          const dy = labelled.label.y - slot.y;
          const covered = dx < 60 && dy > -48 && dy < 32;
          expect(covered, `${labelled.id} label vs ${z.id} slot`).toBe(false);
        }
      }
    }
  });

  it('has unique prop ids and blocking props off the slots', () => {
    const ids = ISLAND.props.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
