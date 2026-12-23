/**
 * harness/owner-key.mjs — where the owner's keys are: the public one, as the main checkout committed it, and the private one on the owner's
 * own machine. And which folder is the main checkout, found by git and never taken from an environment a lane could set.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { git } from './helpers.mjs';

export const OWNER_PUB_REL = 'studio/keys/owner-ed25519.pub.pem';
/** The studio's main checkout, found by git from here (never from STUDIO_MAIN_ROOT, which a lane could point anywhere). */
export function mainCheckout(from = REPO_ROOT) {
  const r = git(from, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const common = r.status === 0 ? String(r.stdout).trim() : '';
  if (common && path.basename(common) === '.git') return path.dirname(common);
  const top = git(from, 'rev-parse', '--show-toplevel');
  return top.status === 0 ? String(top.stdout).trim() : from;
}
const same = (a, b) => {
  const n = (p) => {
    try {
      p = fs.realpathSync.native(p);
    } catch {
      p = path.resolve(p);
    }
    return process.platform === 'win32' ? p.toLowerCase() : p;
  };
  return n(a) === n(b);
};
/** Is this process in a lane copy (a worktree other than the main checkout)? */
export const inLane = (from = REPO_ROOT) => !same(mainCheckout(from), from);

/** The owner's public key as `root`'s last commit holds it, or null. */
export function ownerPubAt(root) {
  const r = git(root, 'show', `HEAD:${OWNER_PUB_REL}`);
  const pem = r.status === 0 ? String(r.stdout) : '';
  return /BEGIN PUBLIC KEY/.test(pem) ? pem : null;
}
/** The owner's private key: STUDIO_OWNER_KEY, else in the owner's home folder. */
export const ownerKeyPath = (env = process.env) => env.STUDIO_OWNER_KEY || path.join(os.homedir(), '.studio-owner', 'owner-ed25519.pem');
