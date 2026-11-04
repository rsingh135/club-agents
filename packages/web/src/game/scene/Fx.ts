import { type Container, Graphics } from 'pixi.js';

import type { Rng } from '../sim/rng.js';
import type { FxEvent } from '../sim/SimState.js';

interface Particle {
  g: Graphics;
  vx: number;
  vy: number;
  life: number;
  ttl: number;
  grow: number;
}

/** Tiny particle system for smoke/splash/delete puffs. Disabled under reduced motion. */
export class FxLayer {
  private readonly particles: Particle[] = [];
  enabled = true;

  constructor(
    private readonly layer: Container,
    private readonly rng: Rng,
  ) {}

  spawn(ev: FxEvent): void {
    if (!this.enabled) return;
    const presets = {
      smoke: { n: 6, color: 0x8a8f99, r: 3, vy: -28, ttl: 1400, grow: 1.8, alpha: 0.7 },
      splash: { n: 10, color: 0xbfe6ff, r: 2, vy: -70, ttl: 700, grow: 0.6, alpha: 0.9 },
      delete: { n: 8, color: 0xd64545, r: 2, vy: -40, ttl: 800, grow: 1.2, alpha: 0.9 },
    } as const;
    const p = presets[ev.kind];
    for (let i = 0; i < p.n; i++) {
      const g = new Graphics().circle(0, 0, p.r).fill({ color: p.color, alpha: p.alpha });
      g.position.set(ev.x + this.rng.range(-6, 6), ev.y - 30 + this.rng.range(-4, 4));
      this.layer.addChild(g);
      this.particles.push({
        g,
        vx: this.rng.range(-18, 18),
        vy: p.vy + this.rng.range(-10, 10),
        life: 0,
        ttl: p.ttl * this.rng.range(0.7, 1.1),
        grow: p.grow,
      });
    }
  }

  update(dtMs: number): void {
    const dt = dtMs / 1000;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      if (!p) continue;
      p.life += dtMs;
      const t = p.life / p.ttl;
      if (t >= 1) {
        p.g.destroy();
        this.particles.splice(i, 1);
        continue;
      }
      p.g.x += p.vx * dt;
      p.g.y += p.vy * dt;
      p.vy += 40 * dt;
      p.g.alpha = 1 - t;
      p.g.scale.set(1 + t * p.grow);
    }
  }

  clear(): void {
    for (const p of this.particles) p.g.destroy();
    this.particles.length = 0;
  }
}
