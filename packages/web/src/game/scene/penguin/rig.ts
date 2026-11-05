import { Container, Graphics } from 'pixi.js';

/**
 * Vector penguin, feet at (0, 0), ~56px tall at zoom 1. The body and flippers
 * are drawn in greys and tinted with the agent colour (white -> colour, grey
 * outline -> darker colour); face, belly, eyes, beak and feet stay untinted.
 */
export type Facing = 'down' | 'up' | 'side';

const TINT_FILL = 0xffffff;
const TINT_SHADE = 0xd2d2d2;
const TINT_INK = 0x7a7a7a;
const WHITE = 0xffffff;
const WHITE_SHADE = 0xdbe6f0;
const BEAK = 0xf9a51c;
const BEAK_DARK = 0xd9800d;
const FOOT = 0xf9a51c;
const EYE = 0x101828;

/** Rounded pear: one blob for head and body, the classic chubby silhouette. */
const bodyPath = (g: Graphics, half: number, dx = 0): Graphics =>
  g
    .moveTo(dx, -56)
    .bezierCurveTo(dx + half * 0.68, -56, dx + half * 0.88, -46, dx + half * 0.88, -36)
    .bezierCurveTo(dx + half * 0.88, -29, dx + half, -22, dx + half, -14)
    .bezierCurveTo(dx + half, -5, dx + half * 0.55, -2, dx, -2)
    .bezierCurveTo(dx - half * 0.55, -2, dx - half, -5, dx - half, -14)
    .bezierCurveTo(dx - half, -22, dx - half * 0.88, -29, dx - half * 0.88, -36)
    .bezierCurveTo(dx - half * 0.88, -46, dx - half * 0.68, -56, dx, -56)
    .closePath();

const drawBody = (g: Graphics, facing: Facing): void => {
  g.clear();
  const half = facing === 'side' ? 19 : 21;
  bodyPath(g, half).fill(TINT_FILL).stroke({ width: 2.4, color: TINT_INK, join: 'round' });
  // Shadow crescent on the far side.
  g.moveTo(7, -53)
    .bezierCurveTo(16, -48, half, -28, half - 3, -6)
    .bezierCurveTo(half - 9, -18, 15, -40, 7, -53)
    .closePath()
    .fill(TINT_SHADE);
  if (facing === 'up') {
    // Little tail.
    g.moveTo(-6, -6).quadraticCurveTo(0, 2, 6, -6).closePath().fill(TINT_SHADE);
  }
};

const drawFront = (g: Graphics, facing: Facing): void => {
  g.clear();
  if (facing === 'up') return;
  const dx = facing === 'side' ? 6 : 0;
  // Belly.
  g.ellipse(dx, -17, facing === 'side' ? 11 : 15, 13).fill(WHITE);
  g.ellipse(dx + 4, -10, facing === 'side' ? 6 : 9, 5).fill({ color: WHITE_SHADE, alpha: 0.5 });
  // Face mask: two lobes around the eyes meeting above the beak.
  if (facing === 'side') {
    g.circle(dx - 1, -38, 8.5).fill(WHITE);
  } else {
    g.circle(-6.5, -38, 9).fill(WHITE);
    g.circle(6.5, -38, 9).fill(WHITE);
    g.ellipse(0, -32, 9, 6).fill(WHITE);
  }
  // Sheen on the head.
  g.ellipse(-9 + dx * 0.4, -50, 5, 2.4).fill({ color: WHITE, alpha: 0.35 });
};

const drawEyes = (g: Graphics, facing: Facing): void => {
  g.clear();
  if (facing === 'up') return;
  const eye = (x: number): void => {
    g.ellipse(x, -39, 2.7, 3.8).fill(EYE);
    g.circle(x + 0.9, -40.4, 1.1).fill(WHITE);
  };
  if (facing === 'side') eye(7);
  else {
    eye(-5);
    eye(5);
  }
};

const drawBeak = (g: Graphics, facing: Facing): void => {
  g.clear();
  if (facing === 'up') return;
  if (facing === 'side') {
    g.moveTo(14, -35.5)
      .quadraticCurveTo(23, -34, 25, -31.5)
      .quadraticCurveTo(20, -29.5, 14, -29.5)
      .closePath()
      .fill(BEAK)
      .stroke({ width: 1.4, color: BEAK_DARK, join: 'round' });
    return;
  }
  g.ellipse(0, -30.5, 4, 2).fill(BEAK_DARK);
  g.ellipse(0, -32.5, 6, 2.8).fill(BEAK).stroke({ width: 1.2, color: BEAK_DARK });
};

const drawFoot = (g: Graphics): void => {
  g.clear();
  g.ellipse(0, 0, 7.5, 3.6).fill(FOOT).stroke({ width: 1.4, color: BEAK_DARK });
};

/** Flipper hangs from its pivot (the shoulder) and is rotated for gestures. */
const drawFlipper = (g: Graphics): void => {
  g.clear();
  g.moveTo(0, -2)
    .bezierCurveTo(-7, 0, -10, 12, -7, 21)
    .bezierCurveTo(-5, 24, -1, 18, 3, 7)
    .closePath()
    .fill(TINT_FILL)
    .stroke({ width: 2, color: TINT_INK, join: 'round' });
};

const drawLaptop = (g: Graphics): void => {
  g.roundRect(-15, -26, 30, 19, 3).fill(0x3d4a5f).stroke({ width: 1.5, color: 0x1f2937 });
  g.roundRect(-12, -23.5, 24, 14, 2).fill(0x7fd8ff);
  g.rect(-9, -20, 12, 2).fill(WHITE);
  g.rect(-9, -16, 16, 2).fill(WHITE);
  g.roundRect(-18, -8, 36, 5, 2).fill(0xa3b1c2).stroke({ width: 1.5, color: 0x5a6577 });
};

const drawBook = (g: Graphics): void => {
  g.roundRect(-13, -30, 26, 18, 2).fill(0x2f6fd0).stroke({ width: 1.5, color: 0x1d4a91 });
  g.rect(-11, -28, 10, 14).fill(0xfdf6e3);
  g.rect(1, -28, 10, 14).fill(0xfdf6e3);
  g.rect(-0.75, -30, 1.5, 18).fill(0x1d4a91);
};

const drawHammer = (g: Graphics): void => {
  g.roundRect(-2, 6, 4, 22, 2).fill(0x9a6233);
  g.roundRect(-8, 24, 16, 9, 2).fill(0x8a96a8).stroke({ width: 1.5, color: 0x4b5563 });
};

const drawProp = (g: Graphics, kind: RigProp): void => {
  g.clear();
  if (kind === 'laptop') drawLaptop(g);
  else if (kind === 'book') drawBook(g);
};

export type RigProp = 'none' | 'laptop' | 'book';

/** Parts of one penguin; PenguinView poses them every frame. */
export class PenguinRig {
  readonly root = new Container();
  /** Everything that waddles and bobs together. */
  readonly body = new Container();
  readonly tinted: Graphics[];
  private readonly bodyG = new Graphics();
  private readonly front = new Graphics();
  readonly eyes = new Graphics();
  private readonly beak = new Graphics();
  readonly footL = new Graphics();
  readonly footR = new Graphics();
  /** Viewer-left and viewer-right flippers (pivot = shoulder). */
  readonly flipperL = new Graphics();
  readonly flipperR = new Graphics();
  private readonly hammer = new Graphics();
  private readonly prop = new Graphics();
  private facing: Facing | null = null;
  private propKind: RigProp | null = null;

  constructor() {
    drawFoot(this.footL);
    drawFoot(this.footR);
    drawFlipper(this.flipperL);
    drawFlipper(this.flipperR);
    drawHammer(this.hammer);
    this.flipperR.scale.x = -1;
    this.hammer.scale.x = -1;
    this.hammer.visible = false;
    this.tinted = [this.bodyG, this.flipperL, this.flipperR];
    this.body.addChild(
      this.footL,
      this.footR,
      this.bodyG,
      this.front,
      this.eyes,
      this.beak,
      this.prop,
      this.flipperL,
      this.hammer,
      this.flipperR,
    );
    this.root.addChild(this.body);
    this.setFacing('down');
  }

  setTint(color: number): void {
    for (const g of this.tinted) g.tint = color;
  }

  setFacing(facing: Facing): void {
    if (facing === this.facing) return;
    this.facing = facing;
    drawBody(this.bodyG, facing);
    drawFront(this.front, facing);
    drawEyes(this.eyes, facing);
    drawBeak(this.beak, facing);
    this.eyes.pivot.set(0, -39);
    this.eyes.position.set(0, -39);
    if (facing === 'side') {
      this.flipperL.visible = false;
      this.flipperR.position.set(-1, -30);
      this.footL.position.set(-3, -2);
      this.footR.position.set(7, -2);
    } else {
      this.flipperL.visible = true;
      this.flipperL.position.set(-17, -30);
      this.flipperR.position.set(17, -30);
      this.footL.position.set(-8, -2);
      this.footR.position.set(8, -2);
    }
    // Back view: flippers and feet tuck behind the body.
    const behind = facing === 'up';
    this.body.setChildIndex(this.footL, 0);
    this.body.setChildIndex(this.footR, 1);
    this.body.setChildIndex(this.flipperL, behind ? 0 : this.body.children.length - 1);
    this.body.setChildIndex(this.flipperR, behind ? 0 : this.body.children.length - 1);
  }

  /**
   * The hammer is a sibling of the right flipper (children inherit tint), so
   * it copies the flipper's transform after every pose.
   */
  syncHammer(visible: boolean): void {
    this.hammer.visible = visible;
    if (!visible) return;
    this.hammer.position.copyFrom(this.flipperR.position);
    this.hammer.rotation = this.flipperR.rotation;
  }

  setProp(kind: RigProp): void {
    if (kind === this.propKind) return;
    this.propKind = kind;
    drawProp(this.prop, kind);
  }
}
