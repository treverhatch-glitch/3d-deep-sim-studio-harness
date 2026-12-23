/** harness/engines/pipelines.mjs — the door to each engine's side of the pipelines (contract.mjs, part "pipelines"). */
import { pipelines as unity } from './unity/pipelines.mjs';

const ENGINES = Object.freeze({ unity });
export const pipelineEngines = () => ENGINES;
/** { <engine>: its adapter } for one kind: 'validation' | 'visual' | 'visualPaths'. */
export const pipelineAdapters = (kind) => Object.fromEntries(Object.entries(ENGINES).map(([name, e]) => [name, e[kind]]));
