/** Contact sheet: every animation on its own labelled row, base+tinted accent, then accent alone. */
import { ANIMS, FRAME_SIZE } from '../../src/assets/skins/contract.js';
import { Canvas } from './canvas.js';
import { textWidth, GLYPH_H } from './font.js';
import type { FrameSet } from './frames.js';
import type { Rgba } from './palette.js';
import { SHEET_COLUMNS } from './sheet.js';

const SCALE = 3;
const GAP = 2 * SCALE;
const PAD = 4 * SCALE;
const LABEL_SCALE = 2;
const BG: Rgba = [143, 196, 232, 255]; // sky
const ACCENT_BG: Rgba = [58, 62, 74, 255];
const CELL_BG: Rgba = [167, 211, 240, 255];
const INK: Rgba = [24, 32, 48, 255];
const SCARF_TINT: Rgba = [230, 57, 70, 255];

export const buildPreview = (set: FrameSet): Buffer => {
  const labelW = Math.max(...ANIMS.map((a) => textWidth(a))) * LABEL_SCALE + PAD;
  const cellW = FRAME_SIZE.w * SCALE;
  const cellH = FRAME_SIZE.h * SCALE;
  const groupW = SHEET_COLUMNS * (cellW + GAP);
  const width = PAD + labelW + groupW + PAD + groupW;
  const height = PAD + ANIMS.length * (cellH + GAP);

  const canvas = new Canvas(width, height);
  canvas.fillRect(0, 0, width, height, BG);

  ANIMS.forEach((anim, row) => {
    const y = PAD + row * (cellH + GAP);
    canvas.drawText(anim, PAD, y + (cellH - GLYPH_H * LABEL_SCALE) / 2, LABEL_SCALE, INK);
    const frames = set.frames.filter((f) => f.anim === anim);
    frames.forEach((frame, col) => {
      const x = PAD + labelW + col * (cellW + GAP);
      canvas.fillRect(x, y, cellW, cellH, CELL_BG);
      canvas.drawGrid(frame.base, x, y, SCALE);
      canvas.drawGrid(frame.accent, x, y, SCALE, SCARF_TINT);

      const ax = PAD + labelW + groupW + PAD + col * (cellW + GAP);
      canvas.fillRect(ax, y, cellW, cellH, ACCENT_BG);
      canvas.drawGrid(frame.accent, ax, y, SCALE);
    });
  });
  return canvas.toPng();
};
