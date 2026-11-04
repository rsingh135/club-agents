/**
 * Hand-made ASCII pixel parts for the penguin (original design: round head,
 * visible flipper tips, small beak, big eyes). All parts are palette-indexed;
 * see palette.ts for the chars. Frame cell is 32x40, feet on the bottom rows.
 *
 * Coordinates in comments are the resting (dy = 0) sheet positions.
 */
import { art, mirrorH } from './raster.js';

// ---------------------------------------------------------------------------
// Bodies (32 wide, rows 3..36 of the cell → 34 rows tall, placed at y = 3)
// ---------------------------------------------------------------------------

export const BODY_Y = 3;

/** Facing the camera: head, neck step, white belly. */
export const BODY_FRONT = art([
  '..............kkkk..............',
  '............kkhhhhkk............',
  '..........kkhhkkkkkkkk..........',
  '.........khhkkkkkkkkkkk.........',
  '.........khkkkkkkkkkkkk.........',
  '........khkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkd........',
  '.........kkkkkkkkkkkkkd.........',
  '.........kkkkkkkkkkkkkd.........',
  '..........kkkkkkkkkkkk..........',
  '.........kkkkkkkkkkkkkk.........',
  '........kkkkkkkkkkkkkkkk........',
  '.......kkkkkwwwwwwwwkkkkk.......',
  '.......kkkkwwwwwwwwwwkkkk.......',
  '......kkkkwwwwwwwwwwwwkkkk......',
  '......kkkwwwwwwwwwwwwwwkkk......',
  '......kkkwwwwwwwwwwwwwwkkk......',
  '......kkkwwwwwwwwwwwwwwkkk......',
  '......kkkwwwwwwwwwwwwwwkkk......',
  '......kkkwwwwwwwwwwwwwwkkk......',
  '......kkkwwwwwwwwwwwwwwkkk......',
  '......kkkwwwwwwwwwwwwwWkkd......',
  '......kkkwwwwwwwwwwwwwWkkd......',
  '.......kkwwwwwwwwwwwwWWkd.......',
  '.......kkkwwwwwwwwwwWWkdd.......',
  '........kkwwwwwwwwwwWWkd........',
  '........kkkwwwwwwwwWWkdd........',
  '.........kkkwwwwwWWWkdd.........',
  '..........kkkkWWWWkddd..........',
]);

/** Facing away: same silhouette, no face. */
export const BODY_BACK = art([
  '..............kkkk..............',
  '............kkhhhhkk............',
  '..........kkhhkkkkkkkk..........',
  '.........khhkkkkkkkkkkk.........',
  '.........khkkkkkkkkkkkk.........',
  '........khkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkk........',
  '........kkkkkkkkkkkkkkkd........',
  '........kkkkkkkkkkkkkkkd........',
  '........kkkkkkkkkkkkkkkd........',
  '........kkkkkkkkkkkkkkkd........',
  '.........kkkkkkkkkkkkkd.........',
  '.........kkkkkkkkkkkkkd.........',
  '..........kkkkkkkkkkkk..........',
  '.........kkkkkkkkkkkkkk.........',
  '........kkkkkkkkkkkkkkkk........',
  '.......kkkkkkkkkkkkkkkkkk.......',
  '.......kkkkkkkkkkkkkkkkkk.......',
  '......kkkkkkkkkkkkkkkkkkkk......',
  '......kkkkkkkkkkkkkkkkkkkd......',
  '......kkkkkkkkkkkkkkkkkkkd......',
  '......kkkkkkkkkkkkkkkkkkkd......',
  '......kkkkkkkkkkkkkkkkkkkd......',
  '......kkkkkkkkkkkkkkkkkkkd......',
  '......kkkkkkkkkkkkkkkkkkkd......',
  '......kkkkkkkkkkkkkkkkkkdd......',
  '......kkkkkkkkkkkkkkkkkkdd......',
  '.......kkkkkkkkkkkkkkkkdd.......',
  '.......kkkkkkkkkkkkkkkddd.......',
  '........kkkkkkkkkkkkkddd........',
  '........kkkkkkkkkkkkdddd........',
  '.........kkkkkkkkkkdddd.........',
  '..........kkkkkkkkdddd..........',
]);

/** Profile facing RIGHT: belly on the right, tail bump at the lower left. */
export const BODY_SIDE = art([
  '............kkkkkk..............',
  '..........kkhhhhkkkk............',
  '.........khhkkkkkkkkk...........',
  '........khkkkkkkkkkkkk..........',
  '........khkkkkkkkkkkkk..........',
  '.......khkkkkkkkkkkkkkk.........',
  '.......kkkkkkkkkkkkkkkk.........',
  '.......kkkkkkkkkkkkkkkk.........',
  '.......kkkkkkkkkkkkkkkk.........',
  '.......kkkkkkkkkkkkkkkk.........',
  '........kkkkkkkkkkkkkk..........',
  '........kkkkkkkkkkkkkk..........',
  '.........kkkkkkkkkkkk...........',
  '.........kkkkkkkkkkkk...........',
  '........kkkkkkkkkkkkkk..........',
  '.......kkkkkkkkkwwwwwkk.........',
  '.......kkkkkkkkwwwwwwwkk........',
  '......kkkkkkkkwwwwwwwwwk........',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwwk.......',
  '......kkkkkkkwwwwwwwwwwWk.......',
  '......kkkkkkkwwwwwwwwwwWk.......',
  '.....kkkkkkkkwwwwwwwwwWWk.......',
  '....kkkkkkkkkwwwwwwwwwWWk.......',
  '...kkdkkkkkkkwwwwwwwwWWk........',
  '....ddkkkkkkkkwwwwwwWWkk........',
  '......dkkkkkkkkwwwwWWkk.........',
  '.......ddkkkkkkkWWWkkk..........',
]);

// ---------------------------------------------------------------------------
// Face
// ---------------------------------------------------------------------------

/** 4x5 eye white. Front eyes sit at (10,8) and (18,8); side eye at (17,8). */
export const EYE = art(['.ee.', 'eeee', 'eeee', 'eeee', '.ee.']);
export const PUPIL = art(['pp', 'pp']);

/** Front beak at (14,13). */
export const BEAK_FRONT = art(['oooo', '.OO.']);
/** Side beak at (22,12), pokes out past the head. */
export const BEAK_SIDE = art(['.oooo', 'ooooo', 'OOO..']);

// ---------------------------------------------------------------------------
// Flippers
// ---------------------------------------------------------------------------

/** Left flipper hanging at the side, at (4,19); right = mirror at (25,19). */
export const FLIPPER_L = art([
  '..k',
  '.kk',
  'hkk',
  'hkk',
  'hkk',
  'hkk',
  'hkk',
  '.hk',
  '.hk',
  '..h',
]);
export const FLIPPER_R = mirrorH(FLIPPER_L);

/** Side-view flipper lying over the belly, at (12,19). */
export const FLIPPER_SIDE = art([
  'kkk..',
  'hkkk.',
  '.hkkh',
  '.hkkh',
  '.hkkh',
  '..kkh',
  '..kkh',
  '..kkh',
  '..hkh',
  '...hh',
]);

/** Wave: right flipper straight out, at (25,18). */
export const WAVE_OUT = art(['.kkkk.', 'kkkkkk', '.hhhh.']);
/** Wave: right flipper at 45 degrees, at (24,13). */
export const WAVE_DIAG = art(['....kk', '...kkh', '..kkh.', '.kkh..', 'kkh...', 'kh....']);
/** Wave: right flipper straight up, at (25,10). */
export const WAVE_UP = art(['kk.', 'kkh', 'kkh', 'kkh', 'kkh', 'kkh', 'kkh', 'kkh', 'kkh', 'kk.']);

/** Typing: left flipper reaching forward over the belly, at (6,21). */
export const REACH_L_UP = art([
  'kk....',
  'kkk...',
  'hkkk..',
  '.hkkk.',
  '..hkkk',
  '...hkk',
  '....hk',
]);
/** Same, pressing one row lower (tip over the keyboard). */
export const REACH_L_DOWN = art([
  'kk....',
  'kkk...',
  'hkkk..',
  '.hkkk.',
  '..hkkk',
  '...hkk',
  '....kk',
  '....hk',
]);
export const REACH_R_UP = mirrorH(REACH_L_UP);
export const REACH_R_DOWN = mirrorH(REACH_L_DOWN);

/** Reading: flipper gripping the book edge, left at (6,26), right mirrored at (23,26). */
export const GRIP_L = art(['.kk', 'hkk', 'hkk', 'hkk', '.hk']);
export const GRIP_R = mirrorH(GRIP_L);

/** Think: right flipper raised from the shoulder to the beak, at (18,14). */
export const THINK_FLIPPER = art([
  'kkh......',
  'hkkh.....',
  '.hkkh....',
  '..hkkh...',
  '...hkkh..',
  '....hkkh.',
  '.....hkkh',
  '......hkk',
]);

// ---------------------------------------------------------------------------
// Feet
// ---------------------------------------------------------------------------

/**
 * Front/back foot (6x4). Left at (8,36), right at (18,36). The narrow top row
 * is hidden under the body at rest and shows as a leg when the body bobs up.
 */
export const FOOT_FRONT = art(['..oo..', '.oooo.', 'oooooo', 'OOOOOO']);
/** Feet sticking out in front while sitting, at (7,37) and (19,37). */
export const FOOT_SIT = art(['.oooo.', 'oooooo', 'OOOOOO']);

/** Side feet point right. Near foot at (15,36); far (darker) foot at (10,36). */
export const FOOT_SIDE_NEAR = art(['...oo..', 'oooooo.', 'ooooooo', 'OOOOOOO']);
export const FOOT_SIDE_FAR = art(['..OO...', 'OOOOOO.', 'OOOOOOO']);

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

/** Implied keyboard in front of the belly, at (7,28). */
export const KEYBOARD = art([
  '.gggggggggggggggg.',
  'gGgGgGgGgGgGgGgGgG',
  'gggggggggggggggggg',
  '.GGGGGGGGGGGGGGGG.',
]);

/** Open book held in front, at (8,24). Two text layouts for the page flip. */
export const BOOK_A = art([
  'rBBBBBBBrBBBBBBBr',
  'rBllllBBrBBllllBr',
  'rBBBBBBBrBBBBBBBr',
  'rBlllllBrBlllllBr',
  'rBBBBBBBrBBBBBBBr',
  'rBllllBBrBBllllBr',
  'rBBBBBBBrBBBBBBBr',
  'rrrrrrrrrrrrrrrrr',
]);
export const BOOK_B = art([
  'rBBBBBBBrBBBBBBBr',
  'rBBllllBrBllllBBr',
  'rBBBBBBBrBBBBBBBr',
  'rBlllllBrBlllllBr',
  'rBBBBBBBrBBBBBBBr',
  'rBBllllBrBllllBBr',
  'rBBBBBBBrBBBBBBBr',
  'rrrrrrrrrrrrrrrrr',
]);

/** Open-end wrench: vertical (5x10, jaw up) and horizontal (10x5, jaw left). */
export const WRENCH_V = art([
  'tt.tt',
  'tt.tt',
  '.ttt.',
  '..tT.',
  '..tT.',
  '..tT.',
  '..tT.',
  '..tT.',
  '..tT.',
  '..TT.',
]);
export const WRENCH_H = art(['.tt.......', 'tt........', '.ttttttttt', 'tt.TTTTTTT', '.tt.......']);

/** Impact sparks for the hammer-down frame, at (6,25). */
export const SPARKS = art(['y....', '...y.', 'y....', '..y..']);

// ---------------------------------------------------------------------------
// Accent sheet: scarf only (pure white + 1px gray shade), tinted per agent.
// ---------------------------------------------------------------------------

/** Neck band for front/back views, at (9,16). */
export const SCARF_BAND_FRONT = art(['.ssssssssssss.', 'ssssssssssssss', 'SSSSSSSSSSSSSS']);
/** Neck band for the side view, at (8,16). */
export const SCARF_BAND_SIDE = art(['.ssssssssssss.', 'ssssssssssssss', 'SSSSSSSSSSSSSS']);

/** Front tail hanging over the right shoulder, at (21,19). */
export const SCARF_TAIL_FRONT = {
  rest: art(['.sss.', '.ssS.', '..sS.', '..sS.', '..sS.', '..SS.']),
  in: art(['.sss.', '.ssS.', '.sS..', 'sS...', 'sS...', 'SS...']),
  out: art(['.sss.', '.ssS.', '..sS.', '...sS', '...sS', '...SS']),
} as const;

/** Back tail hanging down the spine, at (14,19). */
export const SCARF_TAIL_BACK = {
  rest: art(['.ssss.', '.sssS.', '..ssS.', '..ssS.', '..ssS.', '..sSS.', '..sS..', '..SS..']),
  in: art(['.ssss.', '.sssS.', '.ssS..', '.ssS..', 'ssS...', 'sSS...', 'sS....', 'SS....']),
  out: art(['.ssss.', '.sssS.', '..ssS.', '...ssS', '...ssS', '...sSS', '....sS', '....SS']),
} as const;

/** Side tail trailing behind (to the left), at (1,14). */
export const SCARF_TAIL_SIDE = {
  rest: art(['........', '........', '........', '.sssssss', 'SSSSSSS.', '........']),
  up: art(['........', '.ss.....', '.sSs....', '..SSssss', '....SSS.', '........']),
  down: art(['........', '........', '........', '.....sss', '..ssSSS.', 'SSSS....']),
} as const;
