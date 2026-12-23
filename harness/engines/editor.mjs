/** harness/engines/editor.mjs — the door to running an engine (contract.mjs, part "editor"). */
import { engineIn } from './contract.mjs';
import { editor as unity } from './unity/editor.mjs';

const ENGINES = Object.freeze({ unity });
export const editorEngines = () => ENGINES;
export const editorOf = (name) => engineIn(ENGINES, name);
