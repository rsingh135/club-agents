/**
 * A small SVG penguin in an agent's body colour, matching the in-world
 * cartoon penguins: coloured body and flippers, white face mask and belly,
 * orange beak and feet, all with a darker outline of the fill.
 */
import type { JSX } from 'react';

const BEAK = '#f6a21a';
const BEAK_LINE = '#b8650a';
const EYE = '#1a1a2e';

export function hexColor(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

/** Multiply each channel by `f` (0..1) for an outline shade. */
export function shadeHex(color: number, f: number): string {
  const r = Math.round(((color >> 16) & 0xff) * f);
  const g = Math.round(((color >> 8) & 0xff) * f);
  const b = Math.round((color & 0xff) * f);
  return hexColor((r << 16) | (g << 8) | b);
}

export function PenguinAvatar({
  color,
  size = 32,
  className,
  title,
}: {
  color: number;
  size?: number;
  className?: string;
  /** Accessible name; omitted = decorative. */
  title?: string;
}): JSX.Element {
  const fill = hexColor(color);
  const line = shadeHex(color, 0.55);
  return (
    <svg
      className={className}
      width={size}
      height={(size * 72) / 64}
      viewBox="0 0 64 72"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <g strokeWidth="2.5" strokeLinejoin="round">
        <ellipse cx="22" cy="67" rx="9" ry="4" fill={BEAK} stroke={BEAK_LINE} />
        <ellipse cx="42" cy="67" rx="9" ry="4" fill={BEAK} stroke={BEAK_LINE} />
        <ellipse
          cx="9"
          cy="44"
          rx="6"
          ry="13"
          transform="rotate(22 9 44)"
          fill={fill}
          stroke={line}
        />
        <ellipse
          cx="55"
          cy="44"
          rx="6"
          ry="13"
          transform="rotate(-22 55 44)"
          fill={fill}
          stroke={line}
        />
        <path
          d="M32 4C50 4 58 20 58 40C58 58 47 68 32 68C17 68 6 58 6 40C6 20 14 4 32 4Z"
          fill={fill}
          stroke={line}
        />
      </g>
      <ellipse cx="32" cy="48" rx="17" ry="17" fill="#fff" />
      <path
        d="M32 18C26 12 14 14 14 26C14 34 22 38 32 38C42 38 50 34 50 26C50 14 38 12 32 18Z"
        fill="#fff"
      />
      <ellipse cx="26" cy="25" rx="3" ry="4.2" fill={EYE} />
      <ellipse cx="38" cy="25" rx="3" ry="4.2" fill={EYE} />
      <circle cx="27" cy="23.4" r="1.1" fill="#fff" />
      <circle cx="39" cy="23.4" r="1.1" fill="#fff" />
      <ellipse cx="32" cy="32" rx="6" ry="3.2" fill={BEAK} stroke={BEAK_LINE} strokeWidth="1.2" />
    </svg>
  );
}
