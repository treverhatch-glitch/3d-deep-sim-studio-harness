/** harness/engines/pipelines.mjs — the door to each engine's side of the pipelines (contract.mjs, part "pipelines"). */
import { pipelines as threejs } from './threejs/pipelines.mjs';
import { pipelines as unity } from './unity/pipelines.mjs';

const ENGINES = Object.freeze({ unity, threejs });
export const pipelineEngines = () => ENGINES;
/** { <engine>: its adapter } for one kind: 'validation'. */
export const pipelineAdapters = (kind) => Object.fromEntries(Object.entries(ENGINES).map(([name, e]) => [name, e[kind]]));
