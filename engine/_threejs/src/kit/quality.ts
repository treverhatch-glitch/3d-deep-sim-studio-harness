/** How much the picture costs. On "auto" it starts from the device, then follows the frame time: first fewer pixels, then a lower level. */
export type Level = 'low' | 'medium' | 'high';
export interface Look {
  level: Level;
  pixels: number;
  shadow: number;
  post: boolean;
  /** Share of grass, crowd and other extras. */
  density: number;
  /** How far things are drawn, metres. */
  far: number;
}
export const LOOKS: Record<Level, Look> = {
  low: { level: 'low', pixels: 1, shadow: 1024, post: false, density: 0.35, far: 90 },
  medium: { level: 'medium', pixels: 1.5, shadow: 2048, post: true, density: 0.65, far: 160 },
  high: { level: 'high', pixels: 2, shadow: 2048, post: true, density: 1, far: 260 },
};
const DOWN: Record<Level, Level> = { high: 'medium', medium: 'low', low: 'low' };
const SPAN = 90; // frames in one look at the speed
const SLOW_MS = 24; // under about 42 frames a second
const LEAST_SCALE = 0.6;

export interface Judged {
  scale: number;
  level: Level;
}
/** One step down when a stretch of frames was slow. It never goes back up by itself: a picture that keeps changing is worse than a plain one. */
export function judge(at: Judged, averageMs: number): Judged {
  if (averageMs < SLOW_MS) return at;
  if (at.scale > LEAST_SCALE) return { ...at, scale: Math.max(LEAST_SCALE, at.scale - 0.2) };
  return at.level === 'low' ? at : { level: DOWN[at.level], scale: 1 };
}

export function createQuality(chosen: () => 'auto' | Level, changed: (look: Look, scale: number) => void) {
  const small = Math.min(globalThis.innerWidth ?? 0, globalThis.innerHeight ?? 0) < 600;
  let at: Judged = { level: small ? 'medium' : 'high', scale: 1 };
  let sum = 0;
  let count = 0;
  const say = () => changed(LOOKS[at.level], at.scale);
  return {
    get look() {
      return LOOKS[at.level];
    },
    /** After the player chose another level. */
    apply(): void {
      const c = chosen();
      if (c !== 'auto') at = { level: c, scale: 1 };
      say();
    },
    /** Every drawn frame. A long pause (another tab) is no slow frame. */
    frame(ms: number): void {
      if (chosen() !== 'auto' || ms > 400) return;
      sum += ms;
      count += 1;
      if (count < SPAN) return;
      const now = judge(at, sum / count);
      sum = 0;
      count = 0;
      if (now.level === at.level && now.scale === at.scale) return;
      at = now;
      say();
    },
  };
}
export type QualityPart = ReturnType<typeof createQuality>;
