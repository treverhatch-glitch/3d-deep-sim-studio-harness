/**
 * The studio's door into a running game: tests and playtesters read the state, step the clock and press actions through it. It is in
 * the test build and in `npm run dev`; a released build has none of this file (vite.config.ts sets STUDIO_BRIDGE).
 */
export interface Bridge {
  ready: boolean;
  state(): unknown;
  stats(): { draws: number; triangles: number; geometries: number; textures: number; tick: number };
  /** Steps the game by hand, `ticks` at a time, and draws once. */
  tick(ticks: number, input?: unknown): void;
  /** The input of the rules' own plain player, for a test that needs a game that is far on. */
  autoplay(ticks: number): void;
  press(action: string): void;
  outcome(): string;
  save(): boolean;
  load(): boolean;
  modules: Record<string, boolean>;
}
declare global {
  interface Window {
    studio?: Bridge;
  }
}
export function openBridge(bridge: Bridge): void {
  window.studio = bridge;
}
