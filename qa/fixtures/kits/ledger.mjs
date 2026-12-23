/** qa/fixtures/kits/ledger.mjs — a Unity project of the self-tests' own small game (./ledger): the shared template with its rules over it. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeProject } from '../../../harness/engines/unity/kit.mjs';

export const LEDGER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ledger');
export const LEDGER_SAVES = path.join(LEDGER, 'Assets', 'Tests', 'EditMode', 'Saves');
/** The project, written into a folder that is empty or not there; the folder. */
export function ledgerProject(dir) {
  makeProject({ kit: LEDGER, dir });
  return dir;
}
