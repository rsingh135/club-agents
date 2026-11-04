/** Themed display-name suggestions for new penguins. */
export const PENGUIN_NAMES = [
  'Waddles',
  'Pebble',
  'Frosty',
  'Glacier',
  'Puffin',
  'Tux',
  'Snowball',
  'Flipper',
  'Iceberg',
  'Skipper',
  'Nimbus',
  'Blizzard',
  'Floe',
  'Krill',
  'Marbles',
  'Sprocket',
  'Dottie',
  'Huddle',
  'Slush',
  'Aurora',
] as const;

/** First free themed name; falls back to `<name> <n>` once all are taken. */
export function suggestName(taken: Iterable<string>, seed = 0): string {
  const used = new Set<string>();
  for (const name of taken) used.add(name.toLowerCase());
  const start = Math.abs(seed) % PENGUIN_NAMES.length;
  for (let i = 0; i < PENGUIN_NAMES.length; i += 1) {
    const candidate = PENGUIN_NAMES[(start + i) % PENGUIN_NAMES.length] ?? 'Penguin';
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  let n = 2;
  const base = PENGUIN_NAMES[start] ?? 'Penguin';
  while (used.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}
