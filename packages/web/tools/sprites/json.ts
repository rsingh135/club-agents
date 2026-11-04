/**
 * Pretty JSON that matches the repo's Prettier output (2-space indent, arrays
 * collapsed onto one line when they fit in 100 columns) so `format:check`
 * passes on generated files without a Prettier dependency in this package.
 */
const PRINT_WIDTH = 100;
const INDENT = '  ';

const render = (value: unknown, depth: number): string => {
  const pad = INDENT.repeat(depth);
  const padIn = INDENT.repeat(depth + 1);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = (value as unknown[]).map((item) => render(item, depth + 1));
    const oneLine = `[${items.join(', ')}]`;
    if (!items.some((s) => s.includes('\n')) && pad.length + oneLine.length <= PRINT_WIDTH) {
      return oneLine;
    }
    return `[\n${items.map((s) => padIn + s).join(',\n')}\n${pad}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([k, v]) => `${padIn}${JSON.stringify(k)}: ${render(v, depth + 1)}`);
    return `{\n${lines.join(',\n')}\n${pad}}`;
  }
  const primitive: unknown = JSON.stringify(value);
  if (typeof primitive !== 'string')
    throw new Error(`prettyJson: cannot serialise ${typeof value}`);
  return primitive;
};

/** Serialises any JSON-compatible value (plain objects, arrays, primitives). */
export const prettyJson = (value: object): string => `${render(value, 0)}\n`;
