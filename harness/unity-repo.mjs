/**
 * harness/unity-repo.mjs — two questions about an engine that anybody may ask without loading its train: where is its repository, and
 * does a train run on it now.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { git } from './helpers.mjs';
import { pidAlive } from './proc-identity.mjs';
import { mainRoot } from './worktree.mjs';
import { engineFiles } from './engine-tracks.mjs';
import { readTrack } from './engine.mjs';

/** The Unity track (engine/<game>/engine.json with engine "unity"), or null. */
export function unityTrack(engine = 'unity') {
  try {
    const t = readTrack();
    return t?.engine === engine ? t : null;
  } catch {
    return null;
  }
}

export const isRepo = (dir) => Boolean(dir) && fs.existsSync(dir) && git(dir, 'rev-parse', '--git-dir').status === 0;
export const lockFile = (root, engine = 'unity') => path.join(root, '.studio', 'locks', engineFiles(engine).lock);

/**
 * The Unity repo the harness reads refs in: engines.unity.gateWorktree, else the Unity track's folder, else engines.unity.cwd. Only ref
 * and object commands run there (rev-parse, merge-base, merge-tree --write-tree, commit-tree, update-ref): never checkout or clean.
 */
export function unityRepo(cfg, root = REPO_ROOT, engine = 'unity') {
  const track = unityTrack(engine);
  for (const d of [cfg?.gateWorktree, track?.folder, cfg?.cwd]) {
    if (typeof d !== 'string' || !d.trim()) continue;
    const abs = path.resolve(root, d);
    if (isRepo(abs)) return abs;
  }
  return null;
}

/** The running Unity train's record (a live holder of .studio/locks/unity-train.lock), or null. */
export function runningUnityTrain(root = mainRoot(), engine = 'unity') {
  const h = readJson(lockFile(root, engine));
  return h && h.pid && pidAlive(h.pid, h.identity) ? h : null;
}
