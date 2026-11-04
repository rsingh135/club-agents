import { type Container, Graphics } from 'pixi.js';

import type { MapData, PropDef } from '../maps/types.js';

const C = {
  wood: 0x8b5a2b,
  woodDark: 0x6e4621,
  metal: 0x9aa3ad,
  metalDark: 0x5f6b76,
  screen: 0x2bd47a,
  screenBg: 0x10231a,
  pine: 0x2f7d4f,
  pineDark: 0x215c3a,
  rock: 0x8c949c,
  snow: 0xffffff,
  red: 0xd64545,
  light: 0xfff2a8,
  book: [0xd64545, 0x3b82f6, 0xf2a33a, 0x7c3aed],
} as const;

/** Draws one prop into `g` with its origin at the footprint's top-left. */
export const drawProp = (g: Graphics, prop: PropDef): void => {
  const { w, h } = prop.rect;
  switch (prop.kind) {
    case 'bookshelf': {
      g.rect(0, -36, w, h + 36).fill(C.wood);
      for (let row = 0; row < 3; row++) {
        const y = -32 + row * 14;
        for (let i = 0; i < 6; i++) {
          g.rect(4 + i * 12, y, 9, 11).fill(C.book[(i + row) % C.book.length] ?? C.red);
        }
        g.rect(0, y + 11, w, 2).fill(C.woodDark);
      }
      break;
    }
    case 'stool':
      g.ellipse(w / 2, h / 2, w / 2, h / 2).fill(C.woodDark);
      break;
    case 'workbench':
      g.rect(0, -16, w, h + 16).fill(C.wood);
      g.rect(0, -16, w, 6).fill(C.woodDark);
      g.rect(10, -28, 24, 12).fill(C.metal);
      g.rect(w - 50, -26, 30, 10).fill(C.metalDark);
      break;
    case 'anvil':
      g.rect(2, -8, w - 4, h + 8).fill(C.metalDark);
      g.rect(0, -14, w, 8).fill(C.metal);
      break;
    case 'terminal':
      g.rect(0, -30, w, h + 30).fill(C.metalDark);
      g.rect(5, -26, w - 10, 22).fill(C.screenBg);
      for (let i = 0; i < 4; i++) g.rect(8, -23 + i * 5, 10 + ((i * 7) % 18), 2).fill(C.screen);
      g.rect(6, h - 8, w - 12, 3).fill(C.metal);
      break;
    case 'pipe':
      g.rect(0, -40, w, h + 40).fill(C.metal);
      g.rect(0, -40, w, 6).fill(C.metalDark);
      g.rect(0, 40, w, 6).fill(C.metalDark);
      g.rect(0, 120, w, 6).fill(C.metalDark);
      break;
    case 'bench':
      g.rect(0, -10, w, 8).fill(C.wood);
      g.rect(0, 2, w, 6).fill(C.woodDark);
      g.rect(4, 8, 6, h).fill(C.woodDark);
      g.rect(w - 10, 8, 6, h).fill(C.woodDark);
      break;
    case 'telescope':
      g.rect(w / 2 - 2, -20, 4, h + 20).fill(C.metalDark);
      g.moveTo(w / 2, -20)
        .lineTo(w / 2 + 14, -34)
        .stroke({ width: 6, color: C.metal });
      break;
    case 'lighthouse':
      g.rect(10, -110, w - 20, h + 110).fill(C.snow);
      g.rect(10, -110, w - 20, 22).fill(C.red);
      g.rect(10, -60, w - 20, 22).fill(C.red);
      g.rect(6, -130, w - 12, 22).fill(C.metalDark);
      g.rect(12, -126, w - 24, 14).fill(C.light);
      g.rect(0, h - 6, w, 6).fill(C.rock);
      break;
    case 'gate_post':
      g.rect(0, -40, w, h + 40).fill(C.wood);
      g.rect(-4, -46, w + 8, 8).fill(C.woodDark);
      break;
    case 'tree':
      g.rect(w / 2 - 4, 4, 8, h - 4).fill(C.woodDark);
      g.poly([0, 8, w, 8, w / 2, -36]).fill(C.pine);
      g.poly([3, -14, w - 3, -14, w / 2, -48]).fill(C.pineDark);
      g.poly([6, -30, w - 6, -30, w / 2, -58]).fill(C.pine);
      break;
    case 'rock':
      g.ellipse(w / 2, h / 2, w / 2, h / 2).fill(C.rock);
      g.ellipse(w / 2 - 4, h / 2 - 4, w / 4, h / 4).fill(C.snow);
      break;
    case 'snowman':
      g.circle(w / 2, h - 10, 14).fill(C.snow);
      g.circle(w / 2, h - 30, 10).fill(C.snow);
      g.circle(w / 2 - 3, h - 32, 1.5).fill(0x111111);
      g.circle(w / 2 + 3, h - 32, 1.5).fill(0x111111);
      g.poly([w / 2, h - 29, w / 2 + 8, h - 28, w / 2, h - 26]).fill(0xf2a33a);
      break;
    case 'lamp':
      g.rect(w / 2 - 2, -36, 4, h + 36).fill(C.metalDark);
      g.rect(w / 2 - 6, -44, 12, 10).fill(C.light);
      break;
    case 'crate':
      g.rect(0, -16, w, h + 16).fill(C.wood);
      g.rect(0, -16, w, h + 16).stroke({ width: 2, color: C.woodDark });
      g.moveTo(0, -16).lineTo(w, h).stroke({ width: 2, color: C.woodDark });
      break;
    case 'sign':
      g.rect(w / 2 - 2, -20, 4, h + 20).fill(C.woodDark);
      g.rect(0, -32, w, 14).fill(C.wood);
      break;
  }
};

/** Flat props stay in `props`; tall ones go to `entities` so penguins sort against them. */
const FLAT: ReadonlySet<PropDef['kind']> = new Set(['stool', 'bench', 'lamp']);

export const createPropViews = (
  map: MapData,
  layers: { props: Container; entities: Container },
): void => {
  for (const prop of map.props) {
    const g = new Graphics({ label: `prop:${prop.id}` });
    drawProp(g, prop);
    g.position.set(prop.rect.x, prop.rect.y);
    if (FLAT.has(prop.kind)) {
      layers.props.addChild(g);
    } else {
      g.zIndex = prop.rect.y + prop.rect.h;
      layers.entities.addChild(g);
    }
  }
};

/** Little rowing boat used by arrivals/departures; origin = waterline centre. */
export const createBoatGraphics = (): Graphics => {
  const g = new Graphics({ label: 'boat' });
  g.poly([-30, -6, 30, -6, 22, 8, -22, 8]).fill(C.wood);
  g.rect(-30, -8, 60, 4).fill(C.woodDark);
  g.rect(-2, -34, 3, 28).fill(C.woodDark);
  g.poly([2, -34, 24, -14, 2, -14]).fill(C.snow);
  g.ellipse(0, 12, 34, 6).fill({ color: 0xffffff, alpha: 0.25 });
  return g;
};
