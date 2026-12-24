/**
 * What the rules of a game are. Everything in src/sim is plain TypeScript: no Three.js, no page, no clock, no Math.random. It gets a
 * seed and one input a tick, and changes a state made of plain data (numbers, texts, lists, objects). So the studio can play whole games
 * without a browser, a saved game is the state itself, and the rules can move to another language with the recorded games as proof.
 */
export type Tuning = Record<string, number>;

export interface Rules<State, Input> {
  ticksPerSecond: number;
  /** The longest a whole game may take: the studio plays this far. */
  scenarioTicks: number;
  create(seed: number, tuning: Tuning): State;
  /** One tick. Changes the state in place and keeps nothing anywhere else. */
  step(state: State, input: Input, tuning: Tuning): void;
  /** '' while the game goes on. */
  outcome(state: State): '' | 'won' | 'lost';
  /** The rules this state breaks, one line each. The studio asks after every tick; the game itself never does. */
  check(state: State, tuning: Tuning): string[];
  /** A plain player that wins from the start. The studio plays with it. */
  policy(state: State, tuning: Tuning): Input;
  /** What a player who does nothing sends. */
  idle: Input;
}
