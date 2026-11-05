import { Container, Graphics, type Renderer, Sprite, Text, type Texture } from 'pixi.js';

import type { MapData } from '../maps/types.js';
import type { Rng } from '../sim/rng.js';

export const PALETTE = {
  water: 0x2b6ea3,
  waterDeep: 0x235c89,
  shallows: 0x6fb3dc,
  iceEdge: 0xcfe9f7,
  snow: 0xf3f7fb,
  snowShade: 0xe3ecf4,
  path: 0xd9e3ec,
  pierWood: 0x8b5a2b,
  pierWoodDark: 0x6e4621,
  pond: 0xa9d7ef,
  zoneMarker: 0xffffff,
  label: 0x2a3b4c,
} as const;

/** Zone markers sit slightly below the centroid, under the penguins' feet. */
export const MARKER_OFFSET_Y = 10;

/**
 * Procedurally painted island so the world is coherent before real art lands.
 * Everything vector is baked into one texture (one draw call); labels stay as
 * `Text` so they read at every zoom.
 */
export const createBackground = (renderer: Renderer, map: MapData, rng: Rng): Container => {
  const root = new Container({ label: 'background-root' });
  const g = new Graphics();

  // Water with gentle banding.
  g.rect(0, 0, map.width, map.height).fill(PALETTE.water);
  for (let i = 0; i < 40; i++) {
    const y = rng.range(0, map.height);
    const x = rng.range(0, map.width);
    g.roundRect(x, y, rng.range(40, 160), 3, 2).fill({ color: PALETTE.shallows, alpha: 0.35 });
  }

  // Ice shelf + snow.
  const outline = map.walkable[0];
  if (outline) {
    const pts = outline.map((p) => ({ x: p.x, y: p.y }));
    g.poly(pts).stroke({ width: 44, color: PALETTE.shallows, alpha: 0.6, join: 'round' });
    g.poly(pts).stroke({ width: 22, color: PALETTE.iceEdge, join: 'round' });
    g.poly(pts).fill(PALETTE.snow);
    // Snow shading blotches.
    for (let i = 0; i < 70; i++) {
      const p = pts[rng.int(pts.length)];
      if (!p) continue;
      const c = { x: map.width / 2, y: map.height / 2 };
      const t = rng.range(0.15, 0.9);
      const x = p.x + (c.x - p.x) * t;
      const y = p.y + (c.y - p.y) * t;
      g.ellipse(x, y, rng.range(18, 60), rng.range(8, 24)).fill({
        color: PALETTE.snowShade,
        alpha: 0.7,
      });
    }
  }

  // Paths between zones (soft trodden snow).
  const z = map.zones;
  const links: ReadonlyArray<readonly [keyof typeof z, keyof typeof z]> = [
    ['plaza', 'library'],
    ['plaza', 'workshop'],
    ['plaza', 'lookout'],
    ['plaza', 'boiler_room'],
    ['plaza', 'gate'],
    ['gate', 'dock'],
    ['plaza', 'lighthouse'],
  ];
  for (const [a, b] of links) {
    g.moveTo(z[a].centroid.x, z[a].centroid.y)
      .lineTo(z[b].centroid.x, z[b].centroid.y)
      .stroke({ width: 34, color: PALETTE.path, cap: 'round' });
  }

  // Zone markers (soft discs).
  for (const zone of Object.values(z)) {
    const { rx, ry } = zone.marker;
    g.ellipse(zone.centroid.x, zone.centroid.y + MARKER_OFFSET_Y, rx, ry).fill({
      color: PALETTE.zoneMarker,
      alpha: 0.45,
    });
    g.ellipse(zone.centroid.x, zone.centroid.y + MARKER_OFFSET_Y, rx, ry).stroke({
      width: 3,
      color: PALETTE.iceEdge,
      alpha: 0.9,
    });
  }

  // Pond and pier.
  for (const hole of map.obstacles.slice(0, 1)) {
    g.poly(hole.map((p) => ({ x: p.x, y: p.y }))).fill(PALETTE.pond);
    g.poly(hole.map((p) => ({ x: p.x, y: p.y }))).stroke({ width: 4, color: PALETTE.iceEdge });
  }
  const pier = map.walkable[1];
  if (pier) {
    g.poly(pier.map((p) => ({ x: p.x, y: p.y }))).fill(PALETTE.pierWood);
    const [p0, p1, p2] = [pier[0], pier[1], pier[2]];
    if (p0 && p1 && p2) {
      for (let y = p0.y + 8; y < p2.y; y += 12) {
        g.rect(p0.x, y, p1.x - p0.x, 2).fill(PALETTE.pierWoodDark);
      }
    }
  }

  const texture: Texture = renderer.generateTexture({
    target: g,
    resolution: 1,
    textureSourceOptions: { scaleMode: 'nearest' },
  });
  g.destroy();
  const sprite = new Sprite(texture);
  root.addChild(sprite);

  for (const zone of Object.values(z)) {
    const label = new Text({
      text: zone.name.toUpperCase(),
      style: {
        fontFamily: 'ui-monospace, Menlo, monospace',
        fontSize: 16,
        fontWeight: '700',
        letterSpacing: 2,
        fill: PALETTE.label,
        stroke: { color: 0xffffff, width: 4, join: 'round' },
      },
      resolution: 2,
    });
    label.anchor.set(0.5);
    label.position.set(zone.label.x, zone.label.y);
    label.alpha = 0.85;
    root.addChild(label);
  }
  return root;
};
