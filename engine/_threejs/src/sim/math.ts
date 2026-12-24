/**
 * Curves that give the same bits in every browser and in a port. Math.sin, cos, atan2, exp and pow may differ in the last digit between
 * browsers, and after a thousand ticks that is another game. Adding, multiplying, dividing, rounding and Math.sqrt are exact everywhere.
 */
export const PI = 3.141592653589793;
const TAU = PI * 2;

export function sin(a: number): number {
  let x = a - TAU * Math.floor(a / TAU + 0.5);
  if (x > PI / 2) x = PI - x;
  if (x < -PI / 2) x = -PI - x;
  const q = x * x;
  return x * (1 + q * (-1 / 6 + q * (1 / 120 + q * (-1 / 5040 + q * (1 / 362880 + q * (-1 / 39916800))))));
}
export const cos = (a: number): number => sin(a + PI / 2);

/** The angle of (x, z) as Math.atan2(y, x) gives it, to about a thousandth of a degree. */
export function atan2(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  const m = Math.min(ax, ay) / Math.max(ax, ay);
  const q = m * m;
  let a = m * (0.99997726 + q * (-0.33262347 + q * (0.19354346 + q * (-0.11643287 + q * (0.05265332 + q * -0.01172120)))));
  if (ay > ax) a = PI / 2 - a;
  if (x < 0) a = PI - a;
  return y < 0 ? -a : a;
}
export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
