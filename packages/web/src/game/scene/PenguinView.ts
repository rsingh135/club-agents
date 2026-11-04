import { AnimatedSprite, Container, Graphics, type Texture } from 'pixi.js';

import type { AnimName } from '../../assets/skins/contract.js';
import type { Skin } from '../../assets/skins/SkinProvider.js';
import { scaleXFor } from '../sim/Mover.js';
import type { Entity } from '../sim/SimState.js';

const SIDE_ANIMS: ReadonlySet<AnimName> = new Set(['idle_side', 'walk_side', 'hammer']);
const HOLD_LAST: ReadonlySet<AnimName> = new Set(['sit']);

/**
 * Two stacked AnimatedSprites (base + accent tinted with the agent colour),
 * feet-anchored, y-sorted by zIndex. Animations swap only when they change.
 */
export class PenguinView {
  readonly container = new Container();
  private readonly base: AnimatedSprite;
  private readonly accent: AnimatedSprite | null;
  private readonly ring: Graphics;
  private readonly shadow: Graphics;
  private currentAnim: AnimName | null = null;

  constructor(
    private readonly skin: Skin,
    color: number,
    label: string,
  ) {
    this.container.label = `penguin:${label}`;
    this.shadow = new Graphics().ellipse(0, 0, 12, 4).fill({ color: 0x0a1a2a, alpha: 0.25 });
    this.ring = new Graphics()
      .ellipse(0, 0, 16, 6)
      .stroke({ width: 2, color: 0xffd54a, alpha: 0.95 });
    this.ring.visible = false;
    this.base = this.makeSprite(skin.base.idle_down);
    this.accent = skin.accent ? this.makeSprite(skin.accent.idle_down) : null;
    if (this.accent) this.accent.tint = color;
    this.container.addChild(this.shadow, this.ring, this.base);
    if (this.accent) this.container.addChild(this.accent);
    this.setAnim('idle_down');
  }

  private makeSprite(frames: Texture[]): AnimatedSprite {
    const s = new AnimatedSprite({ textures: frames, autoUpdate: true });
    s.anchor.set(0.5, 1);
    s.animationSpeed = this.skin.fps / 60;
    s.roundPixels = true;
    return s;
  }

  setTint(color: number): void {
    if (this.accent) this.accent.tint = color;
  }

  setAnim(anim: AnimName): void {
    if (anim === this.currentAnim) return;
    this.currentAnim = anim;
    const loop = !HOLD_LAST.has(anim);
    this.base.textures = this.skin.base[anim];
    this.base.loop = loop;
    this.base.gotoAndPlay(0);
    if (this.accent && this.skin.accent) {
      this.accent.textures = this.skin.accent[anim];
      this.accent.loop = loop;
      this.accent.gotoAndPlay(0);
    }
  }

  sync(e: Entity, selected: boolean): void {
    this.container.position.set(Math.round(e.x), Math.round(e.y));
    this.container.zIndex = e.y;
    this.container.alpha = e.alpha;
    this.setAnim(e.anim);
    const sx = SIDE_ANIMS.has(e.anim) ? scaleXFor(e.facing) : 1;
    this.base.scale.x = sx;
    if (this.accent) this.accent.scale.x = sx;
    this.ring.visible = selected;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
