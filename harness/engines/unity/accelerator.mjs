/**
 * harness/engines/unity/accelerator.mjs — engines.<x>.accelerator.endpoint of studio/game.json: the Unity Accelerator (an import
 * cache on this machine or its network) that every work copy shares. Unset is off. harness/engines/unity/unity.mjs acceleratorConfig
 * asks here when its env setting is not set, probes the endpoint and builds the editor's arguments.
 */
import path from 'node:path';
import { REPO_ROOT } from '../../event.mjs';
import { readJson } from '../../fsafe.mjs';
import { isEndpoint } from '../../config-schemas/unity-phase2.mjs';

let told = false;

/** "host:port", or '' (off). A value that is not one is off too, and is said once: it never reaches a command line. */
export function acceleratorEndpoint({ root = REPO_ROOT, engine = 'unity', say = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const v = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.accelerator?.endpoint;
  if (v === undefined || v === '') return '';
  if (isEndpoint(v)) return v;
  if (!told) say(`[unity] cache server off: engines.${engine}.accelerator.endpoint ${JSON.stringify(v)} is not host:port`);
  told = true;
  return '';
}
