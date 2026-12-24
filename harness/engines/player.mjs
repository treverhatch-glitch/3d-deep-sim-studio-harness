/** harness/engines/player.mjs — the door to a built game of an engine (contract.mjs, part "player"). */
import { engineIn } from './contract.mjs';
import { player as threejs } from './threejs/player.mjs';
import { player as unity } from './unity/player.mjs';

const ENGINES = Object.freeze({ unity, threejs });
export const playerEngines = () => ENGINES;
export const playerOf = (name) => engineIn(ENGINES, name);
