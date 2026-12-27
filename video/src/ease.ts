export const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x));
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
/** How far `x` is from `a` to `b`, from 0 to 1. */
export const between = (x: number, a: number, b: number) => clamp((x - a) / (b - a));

export const smooth = (p: number) => p * p * (3 - 2 * p);
export const inCubic = (p: number) => p ** 3;
export const outCubic = (p: number) => 1 - (1 - p) ** 3;
export const inOut = (p: number) => (p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2);
export const outBack = (p: number, over = 1.9) =>
  1 + (over + 1) * (p - 1) ** 3 + over * (p - 1) ** 2;

/** A hit at 0 that rings out. Nothing before it. */
export const ring = (x: number, speed = 15, damping = 5.5) =>
  x < 0 ? 0 : Math.exp(-damping * x) * Math.cos(speed * x);
/** The same, but starting from rest: for things that are pushed, not struck. */
export const sway = (x: number, speed = 15, damping = 5.5) =>
  x < 0 ? 0 : Math.exp(-damping * x) * Math.sin(speed * x);
/** The crouch in the moments before 0. */
export const windUp = (x: number, length = 0.22) =>
  x < -length || x > 0 ? 0 : Math.sin(((x + length) / length) * Math.PI) ** 2;

/** The same "random" number between 0 and 1 for the same input, at any frame. */
export function chance(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
