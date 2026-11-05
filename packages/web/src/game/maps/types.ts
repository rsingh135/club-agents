import type { Point, Polygon, Rect } from '../sim/geometry.js';

export const ZONE_IDS = [
  'dock',
  'plaza',
  'library',
  'workshop',
  'boiler_room',
  'lookout',
  'lighthouse',
  'gate',
] as const;

export type ZoneId = (typeof ZONE_IDS)[number];

export const isZoneId = (v: string): v is ZoneId => (ZONE_IDS as readonly string[]).includes(v);

export interface Zone {
  id: ZoneId;
  /** Human label painted on the background and used by the HUD. */
  name: string;
  centroid: Point;
  /** Preferred standing spots, claimed first-free; overflow jitters around the centroid. */
  slots: readonly Point[];
  /** Where the zone label is painted. */
  label: Point;
  /** Radii of the painted ground marker, centred just below the centroid. */
  marker: { rx: number; ry: number };
}

export type PropKind =
  | 'bookshelf'
  | 'stool'
  | 'workbench'
  | 'anvil'
  | 'terminal'
  | 'pipe'
  | 'bench'
  | 'telescope'
  | 'lighthouse'
  | 'gate_post'
  | 'tree'
  | 'rock'
  | 'snowman'
  | 'lamp'
  | 'crate'
  | 'sign';

export interface PropDef {
  id: string;
  kind: PropKind;
  /** Footprint rectangle in world px (top-left origin). */
  rect: Rect;
  /** Blocking props are baked into the nav grid as holes. */
  blocks: boolean;
  text?: string;
}

export interface MapData {
  id: string;
  width: number;
  height: number;
  /** Nav grid cell size in px. */
  cellSize: number;
  /** Land you can stand on. Union of polygons. */
  walkable: readonly Polygon[];
  /** Extra non-prop holes (ponds etc.). */
  obstacles: readonly Polygon[];
  zones: Readonly<Record<ZoneId, Zone>>;
  props: readonly PropDef[];
  /** Player spawn. */
  spawn: Point;
  /** Where arriving penguins step off the boat / departing ones step on. */
  dockLanding: Point;
  /** Boat route: open water (first) → berth next to the pier (last). */
  boatPath: readonly Point[];
}
