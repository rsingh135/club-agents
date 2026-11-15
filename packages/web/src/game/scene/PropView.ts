import { type Container, Graphics } from 'pixi.js';

import type { MapData, PropDef } from '../maps/types.js';

import {
  drawBoilerHouse,
  drawLibrary,
  drawLighthouse,
  drawLookoutTower,
  drawWorkshop,
} from './art/buildings.js';
import {
  drawBench,
  drawBoat,
  drawCrate,
  drawGateArch,
  drawGatePost,
  drawLamp,
  drawPine,
  drawRock,
  drawSignPost,
  drawSnowman,
  drawTelescope,
} from './art/props.js';

/** Draws one prop into `g` with its origin at the footprint's top-left. */
export const drawProp = (g: Graphics, prop: PropDef): void => {
  const { w, h } = prop.rect;
  switch (prop.kind) {
    case 'library':
      drawLibrary(g, w, h);
      break;
    case 'workshop':
      drawWorkshop(g, w, h);
      break;
    case 'boiler_house':
      drawBoilerHouse(g, w, h);
      break;
    case 'lookout_tower':
      drawLookoutTower(g, w, h);
      break;
    case 'lighthouse':
      drawLighthouse(g, w, h);
      break;
    case 'tree':
      drawPine(g, w, h, prop.scale ?? 1);
      break;
    case 'rock':
      drawRock(g, w, h);
      break;
    case 'snowman':
      drawSnowman(g, w, h);
      break;
    case 'lamp':
      drawLamp(g, w, h);
      break;
    case 'bench':
      drawBench(g, w, h);
      break;
    case 'crate':
      drawCrate(g, w, h);
      break;
    case 'telescope':
      drawTelescope(g, w, h);
      break;
    case 'gate_post':
      drawGatePost(g, w, h);
      break;
    case 'gate_arch':
      drawGateArch(g, w);
      break;
    case 'sign':
      drawSignPost(g, w, h);
      break;
  }
};

/** Every prop is y-sorted with the penguins by the bottom of its footprint. */
export const createPropViews = (map: MapData, layers: { entities: Container }): void => {
  for (const prop of map.props) {
    const g = new Graphics({ label: `prop:${prop.id}` });
    drawProp(g, prop);
    g.position.set(prop.rect.x, prop.rect.y);
    g.zIndex = prop.rect.y + prop.rect.h;
    layers.entities.addChild(g);
  }
};

/** Rowing boat used by arrivals/departures; origin = waterline centre. */
export const createBoatGraphics = (): Graphics => {
  const g = new Graphics({ label: 'boat' });
  drawBoat(g);
  return g;
};
