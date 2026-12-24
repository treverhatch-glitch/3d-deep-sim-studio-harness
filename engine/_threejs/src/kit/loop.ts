/**
 * The clock of the game. The rules move in ticks of one fixed length, however fast the screen is; the picture is drawn once a frame and
 * told how far it is between two ticks. After a long pause the game goes on from where it was: it never tries to catch up a minute.
 */
const MOST_TICKS = 6;

/** How many ticks a frame of `ms` needs, and what is left over. */
export function due(left: number, ms: number, tickMs: number): { ticks: number; left: number } {
  const all = left + Math.min(ms, tickMs * MOST_TICKS);
  const ticks = Math.min(MOST_TICKS, Math.floor(all / tickMs + 1e-9));
  return { ticks, left: Math.max(0, all - ticks * tickMs) };
}

export function createLoop(o: { ticksPerSecond: number; tick(): void; draw(share: number, seconds: number): void; frame?(ms: number): void }) {
  const tickMs = 1000 / o.ticksPerSecond;
  let last = 0;
  let left = 0;
  let id = 0;
  let paused = false;
  /** The studio's tests step the game by hand. */
  let byHand = false;
  const frame = (now: number) => {
    id = requestAnimationFrame(frame);
    const ms = last ? now - last : 0;
    last = now;
    if (byHand || document.hidden) return;
    o.frame?.(ms);
    if (!paused) {
      const d = due(left, ms, tickMs);
      left = d.left;
      for (let i = 0; i < d.ticks; i += 1) o.tick();
    }
    o.draw(paused ? 0 : left / tickMs, Math.min(ms, 100) / 1000);
  };
  return {
    start: () => void (id = requestAnimationFrame(frame)),
    stop: () => cancelAnimationFrame(id),
    get paused() {
      return paused;
    },
    pause(on: boolean) {
      paused = on;
    },
    hand(ticks: number, seconds = tickMs / 1000) {
      byHand = true;
      for (let i = 0; i < ticks; i += 1) o.tick();
      o.draw(0, seconds);
    },
    free() {
      byHand = false;
    },
  };
}
export type Loop = ReturnType<typeof createLoop>;
