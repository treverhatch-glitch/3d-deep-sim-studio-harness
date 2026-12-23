/** harness/engines/project.mjs — the door to what an engine project's files say (contract.mjs, part "project"). Starts nothing. */
import { engineIn } from './contract.mjs';
import { project as unity } from './unity/project.mjs';

const ENGINES = Object.freeze({ unity });
export const projectEngines = () => ENGINES;
export const projectOf = (name) => engineIn(ENGINES, name);
