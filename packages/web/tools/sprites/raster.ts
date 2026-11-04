/**
 * Tiny palette-indexed raster used to compose sprite frames from ASCII art.
 * An `Art` block is a rectangular list of strings; `.` is transparent and every
 * other char is a palette index (see palette.ts).
 */

export type Art = readonly string[];

export interface Layer {
  readonly art: Art;
  readonly x: number;
  readonly y: number;
}

export const TRANSPARENT = '.';

/** Asserts that an ASCII block is non-empty and rectangular; returns it unchanged. */
export const art = (rows: readonly string[]): Art => {
  const first = rows[0];
  if (first === undefined) throw new Error('art(): empty block');
  rows.forEach((row, i) => {
    if (row.length !== first.length) {
      throw new Error(`art(): row ${i} is ${row.length} wide, expected ${first.length}`);
    }
  });
  return rows;
};

export const widthOf = (a: Art): number => a[0]?.length ?? 0;
export const heightOf = (a: Art): number => a.length;

/** Horizontal mirror (used to derive right-hand parts from left-hand ones). */
export const mirrorH = (a: Art): Art =>
  a.map((row) => {
    let out = '';
    for (let i = row.length - 1; i >= 0; i--) out += row[i] ?? '';
    return out;
  });

export const at = (a: Art, x: number, y: number): Layer => ({ art: a, x, y });

export const moved = (layer: Layer, dx: number, dy: number): Layer => ({
  art: layer.art,
  x: layer.x + dx,
  y: layer.y + dy,
});

export class Grid {
  private readonly cells: string[];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cells = new Array<string>(width * height).fill(TRANSPARENT);
  }

  get(x: number, y: number): string {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return TRANSPARENT;
    return this.cells[y * this.width + x] ?? TRANSPARENT;
  }

  set(x: number, y: number, ch: string): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      throw new Error(`Grid.set(): (${x},${y}) is outside ${this.width}x${this.height}`);
    }
    this.cells[y * this.width + x] = ch;
  }

  /** Paints a layer on top; transparent chars leave the grid untouched. */
  blit(layer: Layer): void {
    layer.art.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        const ch = row[rx];
        if (ch === undefined || ch === TRANSPARENT) continue;
        this.set(layer.x + rx, layer.y + ry, ch);
      }
    });
  }

  blitAll(layers: readonly Layer[]): void {
    for (const layer of layers) this.blit(layer);
  }

  rows(): string[] {
    const out: string[] = [];
    for (let y = 0; y < this.height; y++) {
      out.push(this.cells.slice(y * this.width, (y + 1) * this.width).join(''));
    }
    return out;
  }

  isEmptyRow(y: number): boolean {
    for (let x = 0; x < this.width; x++) if (this.get(x, y) !== TRANSPARENT) return false;
    return true;
  }
}
