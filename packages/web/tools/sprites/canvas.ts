/** RGBA8888 canvas with PNG encode/decode via pngjs (Node only). */
import { PNG } from 'pngjs';

import { glyphFor, GLYPH_ADVANCE } from './font.js';
import { colorOf, type Rgba } from './palette.js';
import { TRANSPARENT, type Grid } from './raster.js';

export const CLEAR: Rgba = [0, 0, 0, 0];

export class Canvas {
  readonly data: Buffer;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    if (width <= 0 || height <= 0) throw new Error(`Canvas: bad size ${width}x${height}`);
    this.data = Buffer.alloc(width * height * 4);
  }

  setPixel(x: number, y: number, [r, g, b, a]: Rgba): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      throw new Error(`Canvas.setPixel(): (${x},${y}) is outside ${this.width}x${this.height}`);
    }
    const i = (y * this.width + x) * 4;
    this.data[i] = r;
    this.data[i + 1] = g;
    this.data[i + 2] = b;
    this.data[i + 3] = a;
  }

  getPixel(x: number, y: number): Rgba {
    const i = (y * this.width + x) * 4;
    return [this.data[i] ?? 0, this.data[i + 1] ?? 0, this.data[i + 2] ?? 0, this.data[i + 3] ?? 0];
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgba): void {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) this.setPixel(xx, yy, color);
    }
  }

  /**
   * Paints a palette grid at (x, y), each cell `scale` pixels wide. `tint`
   * multiplies the palette colour (how the renderer tints the accent sheet).
   */
  drawGrid(grid: Grid, x: number, y: number, scale = 1, tint?: Rgba): void {
    for (let gy = 0; gy < grid.height; gy++) {
      for (let gx = 0; gx < grid.width; gx++) {
        const ch = grid.get(gx, gy);
        if (ch === TRANSPARENT) continue;
        const color = tint ? multiply(colorOf(ch), tint) : colorOf(ch);
        this.fillRect(x + gx * scale, y + gy * scale, scale, scale, color);
      }
    }
  }

  drawText(text: string, x: number, y: number, scale: number, color: Rgba): void {
    let cx = x;
    for (const ch of text) {
      const glyph = glyphFor(ch);
      glyph.forEach((row, gy) => {
        for (let gx = 0; gx < row.length; gx++) {
          if (row[gx] !== '#') continue;
          this.fillRect(cx + gx * scale, y + gy * scale, scale, scale, color);
        }
      });
      cx += GLYPH_ADVANCE * scale;
    }
  }

  toPng(): Buffer {
    const png = new PNG({ width: this.width, height: this.height });
    this.data.copy(png.data);
    return PNG.sync.write(png);
  }
}

const multiply = (a: Rgba, b: Rgba): Rgba => [
  Math.round((a[0] * b[0]) / 255),
  Math.round((a[1] * b[1]) / 255),
  Math.round((a[2] * b[2]) / 255),
  Math.round((a[3] * b[3]) / 255),
];

export interface PngInfo {
  readonly width: number;
  readonly height: number;
  readonly data: Buffer;
}

export const decodePng = (buffer: Buffer): PngInfo => {
  const png = PNG.sync.read(buffer);
  return { width: png.width, height: png.height, data: png.data };
};
