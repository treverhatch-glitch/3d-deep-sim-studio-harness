/**
 * A world larger than memory, in square chunks. The ones round the player are made, a few a frame and nearest first; the ones left behind
 * are taken away with everything they hold. A little further out than in, so a player who walks along an edge makes nothing twice.
 */
export interface StreamOptions<Chunk> {
  size: number;
  /** How far chunks are made, metres. */
  radius: () => number;
  make(cx: number, cz: number): Chunk | Promise<Chunk>;
  drop(chunk: Chunk, cx: number, cz: number): void;
  perFrame?: number;
}
const key = (cx: number, cz: number) => `${cx},${cz}`;
const LATE = 1.25;

/** The chunks within `radius` of (x, z), nearest first. */
export function around(x: number, z: number, size: number, radius: number): [number, number][] {
  const out: [number, number, number][] = [];
  const n = Math.ceil(radius / size);
  const [mx, mz] = [Math.floor(x / size), Math.floor(z / size)];
  for (let i = -n; i <= n; i += 1)
    for (let k = -n; k <= n; k += 1) {
      const far = Math.hypot((mx + i + 0.5) * size - x, (mz + k + 0.5) * size - z);
      if (far <= radius + size * 0.5) out.push([mx + i, mz + k, far]);
    }
  return out.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]).map(([a, b]) => [a, b]);
}

export function createStream<Chunk>(o: StreamOptions<Chunk>) {
  const live = new Map<string, { cx: number; cz: number; chunk: Chunk | null; gone: boolean }>();
  const make = (cx: number, cz: number) => {
    const at = { cx, cz, chunk: null as Chunk | null, gone: false };
    live.set(key(cx, cz), at);
    const got = o.make(cx, cz);
    const put = (chunk: Chunk) => (at.gone ? o.drop(chunk, cx, cz) : void (at.chunk = chunk));
    if (got instanceof Promise) got.then(put, (e: unknown) => console.error(`chunk ${key(cx, cz)}: ${String(e)}`));
    else put(got);
  };
  return {
    get live() {
      return live.size;
    },
    /** Once a frame, with the player's place. `all`: make everything now (a loading screen). */
    update(x: number, z: number, all = false): void {
      const radius = o.radius();
      let left = all ? Infinity : (o.perFrame ?? 1);
      for (const [cx, cz] of around(x, z, o.size, radius)) {
        if (left <= 0) break;
        if (live.has(key(cx, cz))) continue;
        make(cx, cz);
        left -= 1;
      }
      for (const [k, at] of live) {
        const far = Math.hypot((at.cx + 0.5) * o.size - x, (at.cz + 0.5) * o.size - z);
        if (far <= (radius + o.size) * LATE) continue;
        live.delete(k);
        at.gone = true;
        if (at.chunk) o.drop(at.chunk, at.cx, at.cz);
      }
    },
    clear(): void {
      for (const at of live.values()) {
        at.gone = true;
        if (at.chunk) o.drop(at.chunk, at.cx, at.cz);
      }
      live.clear();
    },
  };
}
