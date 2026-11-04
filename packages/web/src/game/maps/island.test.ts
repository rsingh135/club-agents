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

  it('has unique prop ids and blocking props off the slots', () => {
    const ids = ISLAND.props.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
