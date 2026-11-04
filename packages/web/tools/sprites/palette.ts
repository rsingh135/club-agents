/** Palette shared by every ASCII part. Chars are the indices used in parts.ts. */

export type Rgba = readonly [r: number, g: number, b: number, a: number];

const hex = (value: string): Rgba => {
  const m = /^#([0-9a-f]{6})$/i.exec(value);
  if (!m?.[1]) throw new Error(`palette: bad hex ${value}`);
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 255];
};

export const PALETTE: Readonly<Record<string, Rgba>> = {
  // penguin
  k: hex('#1b1d2a'), // body black
  h: hex('#2c3045'), // body highlight (also used as flipper edge so flippers read on black)
  d: hex('#12131c'), // body shade
  w: hex('#f4f6fb'), // belly
  W: hex('#d8dce8'), // belly shade
  o: hex('#f4a259'), // beak / feet
  O: hex('#d4823a'), // beak / feet shade
  e: hex('#ffffff'), // eye white
  p: hex('#0b0c12'), // pupil
  // props
  g: hex('#6b7280'), // keyboard body
  G: hex('#3a3f4c'), // keyboard keys
  t: hex('#9aa3b2'), // wrench light
  T: hex('#5d6673'), // wrench dark
  r: hex('#c0392b'), // book cover
  B: hex('#fbf6ec'), // book page
  l: hex('#a39e94'), // book text
  y: hex('#ffd166'), // spark
  // accent sheet (tintable)
  s: hex('#ffffff'), // scarf
  S: hex('#cfcfcf'), // scarf shade
};

/** Chars allowed on the accent sheet; everything else must be transparent there. */
export const ACCENT_CHARS: ReadonlySet<string> = new Set(['s', 'S']);

export const colorOf = (ch: string): Rgba => {
  const c = PALETTE[ch];
  if (c === undefined) throw new Error(`palette: unknown char ${JSON.stringify(ch)}`);
  return c;
};
