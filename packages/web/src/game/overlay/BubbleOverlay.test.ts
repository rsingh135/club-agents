import { describe, expect, it } from 'vitest';

import { BubbleOverlay, type OverlayItem } from './BubbleOverlay.js';

const item: OverlayItem = {
  id: 'ag_1',
  displayName: 'Pengu',
  kindId: 'claude-acp',
  color: 0xff0000,
  x: 100,
  y: 200,
  alpha: 1,
  selected: false,
  isPlayer: false,
  alert: false,
  plan: null,
  usagePct: null,
  emote: null,
  bubble: null,
};

describe('BubbleOverlay', () => {
  it('positions nameplates on the device-pixel grid it is given', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const overlay = new BubbleOverlay(host);
    const toScreen = () => ({ x: 151.3, y: 299.8 });
    overlay.layout([item], toScreen, 1.5, { w: 800, h: 600 }, (v) => Math.round(v * 2) / 2);
    const node = overlay.root.firstElementChild as HTMLElement | null;
    expect(node?.style.transform).toBe('translate(151.5px, 300px)');
    // Default (DPR 1): whole CSS pixels.
    overlay.layout([item], toScreen, 1.5, { w: 800, h: 600 });
    expect(node?.style.transform).toBe('translate(151px, 300px)');
    host.remove();
  });
});
