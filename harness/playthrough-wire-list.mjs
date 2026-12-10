/**
 * harness/playthrough-wire-list.mjs — the one list of the playthrough wire's commands (harness/playthrough-wire.json): which
 * are red only and which the Unity template answers. The harness's wire, the stand-in bridge and the Unity template's text
 * check (scripts/unity-bridge-check.mjs) all read it here; none keeps its own copy. Plain node, no other harness module.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WIRE_FILE = fileURLToPath(new URL('./playthrough-wire.json', import.meta.url));

/** The list in a file (the shared one): { commands, redOnly, harnessOnly, unity (blue and red), unityBlue, unityRed }, in file order. */
export function loadWire(file = WIRE_FILE) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8')).commands;
  if (!Array.isArray(list) || list.some((c) => typeof c?.name !== 'string')) throw new Error(`${file}: "commands" is a list of { name }`);
  const names = (pick) => list.filter(pick).map((c) => c.name);
  return { commands: names(() => true), redOnly: names((c) => c.red), harnessOnly: names((c) => c.harness), unity: names((c) => c.unity),
    unityBlue: names((c) => c.unity && !c.red), unityRed: names((c) => c.unity && c.red) };
}
