/** What a test in tests/play gets: a fresh page of the built game each time. The studio's own program runs it (npm run engine -- gate). */
export interface PlayGame {
  /** The state of the rules, as plain data. */
  state(): Promise<any>;
  stats(): Promise<{ draws: number; triangles: number; geometries: number; textures: number; tick: number }>;
  outcome(): Promise<string>;
  save(): Promise<boolean>;
  load(): Promise<boolean>;
  /** Steps the game: with this input of the rules, else with the keys that are down. */
  tick(ticks: number, input?: unknown): Promise<void>;
  /** The rules' own plain player plays on. */
  autoplay(ticks: number): Promise<void>;
  press(action: string): Promise<void>;
  /** Holds a key of the keyboard down for a time, while the game runs. */
  hold(code: string, ms: number): Promise<void>;
  /** Presses a button of the card on the screen, by its id: 'new', 'go', 'on', 'again'. */
  choose(id: string): Promise<void>;
  text(selector?: string): Promise<string>;
  modules(): Promise<Record<string, boolean>>;
  page: { run(expression: string): Promise<any>; until(expression: string, ms?: number): Promise<void>; down(code: string): Promise<void>; up(code: string): Promise<void>; picture(file?: string): Promise<string> };
}
type Run = (game: PlayGame, more: { phone(): Promise<PlayGame> }) => Promise<void>;
export interface Play {
  test: { (name: string, run: Run): void; skip(name: string, run?: Run): void };
}
