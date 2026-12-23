/** harness/main-root.mjs — which checkout is the studio: a copy an agent works in (.lanes/<agent>) shares the main one's board and state. */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { gitOut } from './helpers.mjs';

// A copy lives at <main>/.lanes/<agent>, so its path names the main checkout even when the shell lost STUDIO_MAIN_ROOT.
const fromPath = () => {
  const m = /^(.*)\/\.lanes\/[^/]+$/.exec(REPO_ROOT.replace(/\\/g, '/'));
  return m && fs.existsSync(path.join(m[1], '.git')) ? path.resolve(m[1]) : null;
};
export const mainRoot = () => (process.env.STUDIO_MAIN_ROOT ? path.resolve(process.env.STUDIO_MAIN_ROOT) : fromPath() || REPO_ROOT);
export const inLaneCopy = () => mainRoot() !== REPO_ROOT;
export const mainBranch = (root = mainRoot()) => gitOut(root, 'symbolic-ref', '--short', 'HEAD');
