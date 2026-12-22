/** The color of the slicing criterion. */
export const criterionColor = '#3fb950';

/** The colors of the forward slice by distance, nearest first; farther values take the last. */
const forwardColors = [
  '#f5d547',
  '#f6a93b',
  '#f07a3a',
  '#e5533f',
  '#d23a5c',
  '#b52f78'
];

/** The colors of the backward slice by distance, nearest first; farther values take the last. */
const backwardColors = [
  '#5fe3c9',
  '#3fc2e6',
  '#4a9cf2',
  '#5a7cf0',
  '#6563d9',
  '#5a4bbf'
];

/** Returns the color of signed distance `d` from the slicing criterion. */
export function distanceColor(d: number): string {
  if (d === 0) {
    return criterionColor;
  }
  const ramp = d > 0 ? forwardColors : backwardColors;
  return ramp[Math.min(Math.abs(d), ramp.length) - 1]!;
}

/** Returns `hex`, a `#rrggbb` color, with opacity `alpha`. */
export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
