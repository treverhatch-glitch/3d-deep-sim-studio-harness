/** harness/engines/unity/pipelines.mjs — Unity's side of the validation and visual pipelines, for harness/engines/pipelines.mjs. */
import { unity as validation } from './checks/index.mjs';
import { unity as visual } from './visual.mjs';
import { graphicsOf, projectOf } from './visual-paths.mjs';

export const pipelines = Object.freeze({ validation, visual, visualPaths: { graphicsOf, projectOf } });
