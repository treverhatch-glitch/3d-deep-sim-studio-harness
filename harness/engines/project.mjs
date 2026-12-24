/** harness/engines/project.mjs — the door to what an engine project's files say (contract.mjs, part "project"). Starts nothing. */
import { engineIn } from './contract.mjs';
import { project as threejs } from './threejs/project.mjs';
import { project as unity } from './unity/project.mjs';

const ENGINES = Object.freeze({ unity, threejs });
export const projectEngines = () => ENGINES;
export const projectOf = (name) => engineIn(ENGINES, name);
/** The engine a folder is a project of, or ''. */
export const engineAt = (dir) => Object.keys(ENGINES).find((name) => ENGINES[name].is(dir)) || '';
