import { Container } from 'pixi.js';

/**
 * Scene graph: `world` is what the camera moves; children are drawn in order.
 * `entities` y-sorts by zIndex (set to feet y) so penguins overlap correctly.
 */
export interface Layers {
  world: Container;
  background: Container;
  props: Container;
  entities: Container;
  /** Zone signs: above entities so facade plaques are never covered. */
  labels: Container;
  fx: Container;
  debug: Container;
}

export const createLayers = (stage: Container): Layers => {
  const world = new Container({ label: 'world' });
  const background = new Container({ label: 'background' });
  const props = new Container({ label: 'props' });
  const entities = new Container({ label: 'entities', sortableChildren: true });
  const labels = new Container({ label: 'labels' });
  const fx = new Container({ label: 'fx' });
  const debug = new Container({ label: 'debug', visible: false });
  world.addChild(background, props, entities, labels, fx, debug);
  stage.addChild(world);
  return { world, background, props, entities, labels, fx, debug };
};
