/**
 * Composes every animation frame of the penguin from the ASCII parts.
 * Frame counts come from the shared contract so art and renderer cannot drift.
 */
import {
  ANIMS,
  ANIM_FRAME_COUNTS,
  FRAME_SIZE,
  type AnimName,
} from '../../src/assets/skins/contract.js';
import * as P from './parts.js';
import { Grid, at, moved, type Layer } from './raster.js';

export interface FramePair {
  readonly base: Grid;
  readonly accent: Grid;
}

export interface Frame extends FramePair {
  readonly anim: AnimName;
  readonly index: number;
  readonly name: string;
}

export interface FrameSet {
  readonly frames: readonly Frame[];
  readonly animations: Readonly<Record<AnimName, readonly string[]>>;
}

export const frameName = (anim: AnimName, index: number): string => `${anim}_${index}`;

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

interface Gaze {
  readonly dx: number;
  readonly dy: number;
}

interface ComposeInput {
  readonly body: Layer;
  /** Body bob: body, face, arms, held props and scarf all follow. */
  readonly dy: number;
  /** Face layers (eyes, pupils, beak) in body space. */
  readonly face: readonly Layer[];
  /** Flippers and anything they hold, drawn over body + face, in body space. */
  readonly arms: readonly Layer[];
  /** Grounded layers drawn under the body (feet), in sheet space. */
  readonly feet: readonly Layer[];
  /** Grounded layers drawn in front of everything (sit feet), in sheet space. */
  readonly frontFeet: readonly Layer[];
  /** Accent (scarf) layers in body space. */
  readonly scarf: readonly Layer[];
}

const compose = (input: ComposeInput): FramePair => {
  const base = new Grid(FRAME_SIZE.w, FRAME_SIZE.h);
  const accent = new Grid(FRAME_SIZE.w, FRAME_SIZE.h);
  const bob = (layer: Layer): Layer => moved(layer, 0, input.dy);

  base.blitAll(input.feet);
  base.blit(bob(input.body));
  base.blitAll(input.face.map(bob));
  base.blitAll(input.arms.map(bob));
  base.blitAll(input.frontFeet);
  accent.blitAll(input.scarf.map(bob));
  return { base, accent };
};

const REST: Gaze = { dx: 0, dy: 0 };
const LOOK_DOWN: Gaze = { dx: 0, dy: 1 };
const LOOK_UP: Gaze = { dx: 0, dy: -1 };
const LOOK_UP_RIGHT: Gaze = { dx: 1, dy: -1 };

// Resting positions (body space, dy = 0).
const FLIPPER_L = at(P.FLIPPER_L, 4, 19);
const FLIPPER_R = at(P.FLIPPER_R, 25, 19);
const FLIPPER_SIDE = at(P.FLIPPER_SIDE, 12, 19);
const FOOT_L = at(P.FOOT_FRONT, 8, 36);
const FOOT_R = at(P.FOOT_FRONT, 18, 36);
const FOOT_NEAR = at(P.FOOT_SIDE_NEAR, 15, 36);
const FOOT_FAR = at(P.FOOT_SIDE_FAR, 10, 36);

const frontFace = (gaze: Gaze): Layer[] => [
  at(P.EYE, 10, 8),
  at(P.EYE, 18, 8),
  at(P.PUPIL, 11 + gaze.dx, 10 + gaze.dy),
  at(P.PUPIL, 19 + gaze.dx, 10 + gaze.dy),
  at(P.BEAK_FRONT, 14, 13),
];

const sideFace = (gaze: Gaze): Layer[] => [
  at(P.EYE, 17, 8),
  at(P.PUPIL, 19 + gaze.dx, 10 + gaze.dy),
  at(P.BEAK_SIDE, 22, 12),
];

type FrontTail = keyof typeof P.SCARF_TAIL_FRONT;
type BackTail = keyof typeof P.SCARF_TAIL_BACK;
type SideTail = keyof typeof P.SCARF_TAIL_SIDE;

const scarfFront = (tail: FrontTail): Layer[] => [
  at(P.SCARF_BAND_FRONT, 9, 16),
  at(P.SCARF_TAIL_FRONT[tail], 21, 19),
];
const scarfBack = (tail: BackTail): Layer[] => [
  at(P.SCARF_BAND_FRONT, 9, 16),
  at(P.SCARF_TAIL_BACK[tail], 14, 19),
];
const scarfSide = (tail: SideTail): Layer[] => [
  at(P.SCARF_BAND_SIDE, 8, 16),
  at(P.SCARF_TAIL_SIDE[tail], 1, 14),
];

interface FrontPose {
  readonly dy?: number;
  readonly gaze?: Gaze;
  /** Replaces the resting side flippers (and carries held props). */
  readonly arms?: readonly Layer[];
  readonly feet?: readonly Layer[];
  readonly frontFeet?: readonly Layer[];
  readonly tail?: FrontTail;
}

const front = (pose: FrontPose): FramePair =>
  compose({
    body: at(P.BODY_FRONT, 0, P.BODY_Y),
    dy: pose.dy ?? 0,
    face: frontFace(pose.gaze ?? REST),
    arms: pose.arms ?? [FLIPPER_L, FLIPPER_R],
    feet: pose.feet ?? [FOOT_L, FOOT_R],
    frontFeet: pose.frontFeet ?? [],
    scarf: scarfFront(pose.tail ?? 'rest'),
  });

interface BackPose {
  readonly dy?: number;
  readonly arms?: readonly Layer[];
  readonly feet?: readonly Layer[];
  readonly tail?: BackTail;
}

const back = (pose: BackPose): FramePair =>
  compose({
    body: at(P.BODY_BACK, 0, P.BODY_Y),
    dy: pose.dy ?? 0,
    face: [],
    arms: pose.arms ?? [FLIPPER_L, FLIPPER_R],
    feet: pose.feet ?? [FOOT_L, FOOT_R],
    frontFeet: [],
    scarf: scarfBack(pose.tail ?? 'rest'),
  });

interface SidePose {
  readonly dy?: number;
  readonly gaze?: Gaze;
  readonly arms?: readonly Layer[];
  /** Far foot first, near foot second (draw order). */
  readonly feet?: readonly Layer[];
  readonly tail?: SideTail;
}

const side = (pose: SidePose): FramePair =>
  compose({
    body: at(P.BODY_SIDE, 0, P.BODY_Y),
    dy: pose.dy ?? 0,
    face: sideFace(pose.gaze ?? REST),
    arms: pose.arms ?? [FLIPPER_SIDE],
    feet: pose.feet ?? [FOOT_FAR, FOOT_NEAR],
    frontFeet: [],
    scarf: scarfSide(pose.tail ?? 'rest'),
  });

// ---------------------------------------------------------------------------
// Animations
// ---------------------------------------------------------------------------

/** Front/back walk: lift one foot while the body rises, swing the opposite flipper out. */
const frontWalkPoses = (): FrontPose[] => [
  {
    dy: -1,
    feet: [moved(FOOT_L, 0, -1), FOOT_R],
    arms: [moved(FLIPPER_L, -1, -1), FLIPPER_R],
    tail: 'out',
  },
  { tail: 'rest' },
  {
    dy: -1,
    feet: [FOOT_L, moved(FOOT_R, 0, -1)],
    arms: [FLIPPER_L, moved(FLIPPER_R, 1, -1)],
    tail: 'in',
  },
  { tail: 'rest' },
];

const ANIMATIONS: Readonly<Record<AnimName, () => FramePair[]>> = {
  idle_down: () => [front({}), front({ dy: 1 })],
  idle_up: () => [back({}), back({ dy: 1 })],
  idle_side: () => [side({}), side({ dy: 1 })],

  walk_down: () => frontWalkPoses().map(front),
  walk_up: () => frontWalkPoses().map((pose) => back(pose)),
  walk_side: () => [
    side({
      feet: [moved(FOOT_FAR, -2, 0), moved(FOOT_NEAR, 2, 0)],
      arms: [moved(FLIPPER_SIDE, 1, 0)],
      tail: 'up',
    }),
    side({ dy: -1, tail: 'rest' }),
    side({
      feet: [moved(FOOT_FAR, 6, 0), moved(FOOT_NEAR, -3, 0)],
      arms: [moved(FLIPPER_SIDE, -1, 0)],
      tail: 'down',
    }),
    side({ dy: -1, tail: 'rest' }),
  ],

  sit: () => [
    front({
      dy: 3,
      arms: [at(P.REACH_L_UP, 6, 21), at(P.REACH_R_UP, 20, 21)],
      feet: [],
      frontFeet: [at(P.FOOT_SIT, 6, 37), at(P.FOOT_SIT, 20, 37)],
    }),
  ],

  wave: () => [
    front({ arms: [FLIPPER_L, at(P.WAVE_OUT, 25, 18)] }),
    front({ arms: [FLIPPER_L, at(P.WAVE_DIAG, 24, 13)] }),
    front({ arms: [FLIPPER_L, at(P.WAVE_UP, 25, 10)] }),
    front({ arms: [FLIPPER_L, at(P.WAVE_DIAG, 24, 13)] }),
  ],

  typing: () => {
    const keyboard = at(P.KEYBOARD, 7, 28);
    const tap = (left: boolean, right: boolean): FramePair =>
      front({
        gaze: LOOK_DOWN,
        arms: [
          keyboard,
          at(left ? P.REACH_L_DOWN : P.REACH_L_UP, 6, 21),
          at(right ? P.REACH_R_DOWN : P.REACH_R_UP, 20, 21),
        ],
      });
    return [tap(true, false), tap(false, false), tap(false, true), tap(false, false)];
  },

  reading: () => [
    front({
      gaze: LOOK_DOWN,
      arms: [at(P.BOOK_A, 8, 24), at(P.GRIP_L, 6, 26), at(P.GRIP_R, 23, 26)],
    }),
    front({
      gaze: LOOK_DOWN,
      arms: [at(P.BOOK_B, 8, 24), at(P.GRIP_L, 6, 26), at(P.GRIP_R, 23, 25)],
    }),
  ],

  hammer: () => {
    const raised = front({
      arms: [FLIPPER_L, at(P.WRENCH_V, 25, 1), at(P.WAVE_UP, 25, 10)],
    });
    const mid = front({
      arms: [FLIPPER_L, at(P.WRENCH_V, 27, 4), at(P.WAVE_DIAG, 24, 13)],
    });
    const impact = front({
      gaze: LOOK_DOWN,
      arms: [FLIPPER_L, at(P.WRENCH_H, 11, 25), at(P.REACH_R_DOWN, 20, 21), at(P.SPARKS, 6, 24)],
    });
    return [raised, mid, impact, mid];
  },

  think: () => [
    front({ gaze: LOOK_UP, arms: [FLIPPER_L, at(P.THINK_FLIPPER, 18, 14)] }),
    front({ gaze: LOOK_UP_RIGHT, arms: [FLIPPER_L, at(P.THINK_FLIPPER, 18, 13)] }),
  ],
};

export const buildFrameSet = (): FrameSet => {
  const frames: Frame[] = [];
  const animations: Partial<Record<AnimName, string[]>> = {};
  for (const anim of ANIMS) {
    const pairs = ANIMATIONS[anim]();
    const expected = ANIM_FRAME_COUNTS[anim];
    if (pairs.length !== expected) {
      throw new Error(`${anim}: drew ${pairs.length} frames, contract wants ${expected}`);
    }
    const names: string[] = [];
    pairs.forEach((pair, index) => {
      const name = frameName(anim, index);
      names.push(name);
      frames.push({ anim, index, name, base: pair.base, accent: pair.accent });
    });
    animations[anim] = names;
  }
  // Every ANIMS key was assigned in the loop above.
  return { frames, animations: animations as Record<AnimName, string[]> };
};
