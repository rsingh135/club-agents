import { Container, Graphics } from 'pixi.js';

import type { AnimName } from '../sim/anims.js';
import { scaleXFor } from '../sim/Mover.js';
import type { Entity } from '../sim/SimState.js';

import { type Facing, PenguinRig, type RigProp } from './penguin/rig.js';

const FACING: Readonly<Record<AnimName, Facing>> = {
  idle_down: 'down',
  idle_up: 'up',
  idle_side: 'side',
  walk_down: 'down',
  walk_up: 'up',
  walk_side: 'side',
  sit: 'down',
  wave: 'down',
  typing: 'down',
  reading: 'down',
  hammer: 'side',
  think: 'down',
};

const PROP: Partial<Record<AnimName, RigProp>> = { typing: 'laptop', reading: 'book' };

const BLINK_EVERY_MS = 3400;
const BLINK_MS = 140;

/**
 * One penguin: a tinted vector rig posed procedurally per animation (waddle,
 * flipper gestures, blinking), feet-anchored and y-sorted by zIndex.
 */
export class PenguinView {
  readonly container = new Container();
  private readonly rig = new PenguinRig();
  private readonly ring: Graphics;
  private anim: AnimName = 'idle_down';
  private clock: number;

  constructor(color: number, label: string) {
    this.container.label = `penguin:${label}`;
    // Stagger each penguin's cycles so a crowd never moves in lockstep.
    let h = 0;
    for (const ch of label) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    this.clock = h % 10_000;
    const shadow = new Graphics().ellipse(0, 0, 18, 5).fill({ color: 0x0a2a4a, alpha: 0.22 });
    this.ring = new Graphics()
      .ellipse(0, 0, 24, 8)
      .stroke({ width: 3, color: 0xffd54a, alpha: 0.95 });
    this.ring.visible = false;
    this.rig.setTint(color);
    this.container.addChild(shadow, this.ring, this.rig.root);
  }

  setTint(color: number): void {
    this.rig.setTint(color);
  }

  sync(e: Entity, selected: boolean, dtMs: number): void {
    this.container.position.set(Math.round(e.x), Math.round(e.y));
    this.container.zIndex = e.y;
    this.container.alpha = e.alpha;
    this.ring.visible = selected;
    if (e.anim !== this.anim) {
      this.anim = e.anim;
      this.clock = 0;
    }
    this.clock += dtMs;
    this.rig.root.scale.x = FACING[e.anim] === 'side' ? scaleXFor(e.facing) : 1;
    this.pose(e.anim, this.clock);
  }

  /** Sets every part's transform for `anim` at time `t` (ms). */
  private pose(anim: AnimName, t: number): void {
    const r = this.rig;
    r.setFacing(FACING[anim]);
    r.setProp(PROP[anim] ?? 'none');

    // Flipper angles: positive = raised outward, negative = swung inward.
    // The right flipper is mirrored, so its rotation runs the other way.
    const flippers = (left: number, right: number): void => {
      r.flipperL.rotation = left;
      r.flipperR.rotation = -right;
    };

    // Neutral pose.
    r.body.position.set(0, 0);
    r.body.rotation = 0;
    r.body.scale.set(1, 1);
    r.footL.y = r.footR.y = -2;
    flippers(0.12, 0.12);
    r.eyes.scale.y = t % BLINK_EVERY_MS < BLINK_MS ? 0.15 : 1;

    switch (anim) {
      case 'walk_down':
      case 'walk_up':
      case 'walk_side': {
        const s = Math.sin((t / 260) * Math.PI);
        r.body.rotation = s * 0.09;
        r.body.y = -Math.abs(s) * 3;
        r.footL.y = -2 - Math.max(0, s) * 3;
        r.footR.y = -2 - Math.max(0, -s) * 3;
        flippers(0.35 + s * 0.15, 0.35 - s * 0.15);
        break;
      }
      case 'sit':
        r.body.scale.set(1.04, 0.9);
        r.body.y = 1;
        flippers(0.25, 0.25);
        break;
      case 'wave':
        flippers(0.12, 2.3 + Math.sin(t / 110) * 0.45);
        r.body.rotation = -0.04;
        break;
      case 'typing': {
        const tap = Math.sin(t / 55) * 0.12;
        flippers(-0.75 + tap, -0.75 - tap);
        r.body.y = Math.abs(Math.sin(t / 400)) * -0.8;
        break;
      }
      case 'reading':
        flippers(-0.9, -0.9);
        r.body.rotation = Math.sin(t / 900) * 0.04;
        break;
      case 'hammer': {
        // Side view, one flipper: wind up slowly over the head, strike fast.
        const cycle = (t % 700) / 700;
        const windup = cycle < 0.7 ? cycle / 0.7 : 1 - (cycle - 0.7) / 0.3;
        r.flipperR.rotation = -0.9 + windup * 3;
        r.body.rotation = (windup - 0.5) * 0.06;
        break;
      }
      case 'think':
        flippers(0.12, -1.55);
        r.body.rotation = -0.06 + Math.sin(t / 1200) * 0.02;
        break;
      case 'idle_down':
      case 'idle_up':
      case 'idle_side': {
        // Gentle breathing.
        const b = Math.sin(t / 650);
        r.body.scale.set(1 - b * 0.012, 1 + b * 0.02);
      }
    }
    r.syncHammer(anim === 'hammer');
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
