/**
 * harness/holdout-dir.mjs — 2.78.0 (PU-54): where the held-out cases live. No imports beyond node: the path guard hook
 * (.claude/hooks/guard-paths.mjs) and harness/holdout.mjs both use it.
 *
 * STUDIO_HOLDOUT_DIR, else <main checkout's parent>/<main checkout's folder name>-holdout. The main checkout is
 * STUDIO_MAIN_ROOT, else the folder above `.lanes/<agent>` when `start` is inside a lane copy, else `start`.
 * It is outside every checkout on purpose: a lane copy links studio/ to the main checkout's, so anything under studio/
 * is readable from a lane. blueStateDenied: the playthrough lane's blue path deny (docs/PLAYTHROUGH.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { slash } from './helpers.mjs';

export function mainRootOf(start, env = process.env) {
  if (env.STUDIO_MAIN_ROOT) return path.resolve(env.STUDIO_MAIN_ROOT);
  const m = slash(path.resolve(start)).match(/^(.*?)\/\.lanes\/[^/]+(\/.*)?$/);
  return m ? path.resolve(m[1]) : path.resolve(start);
}

export function holdoutDir(start, env = process.env) {
  if (env.STUDIO_HOLDOUT_DIR) return path.resolve(env.STUDIO_HOLDOUT_DIR);
  const main = mainRootOf(start, env);
  return path.join(path.dirname(main), `${path.basename(main)}-holdout`);
}

/** Does this session belong to a builder or a lane copy? Reviewer, Producer, Director and the owner never do. */
export function isBuilderSession(start, env = process.env) {
  const role = String(env.STUDIO_ROLE || '').toLowerCase();
  if (/^(reviewer|producer|director|owner)$/.test(role)) return false;
  if (role === 'builder') return true;
  if (/\/\.lanes\/[^/]+/.test(slash(path.resolve(start)))) return true;
  return Boolean(env.STUDIO_MAIN_ROOT) && path.resolve(env.STUDIO_MAIN_ROOT) !== path.resolve(start);
}

const SEG = String.raw`[\\/][^\\/\s'"]+[\\/]`;
const STATE_RE = new RegExp(String.raw`(^|[\\/\s'"=])\.studio[\\/]playthroughs` + SEG + String.raw`(state|findings` + SEG
  + String.raw`state-(before|after)\.json|findings` + SEG + 'repro-save)', 'i');
/**
 * 3.60 (a): a blue playtester plays from the screen only. The session's agent (STUDIO_AGENT, else STUDIO_LOCK_OWNER)
 * whose newest playthrough (.studio/playthroughs/<id>/manifest.json) is blue may not read a run's state: the dumps, the
 * checks' track, the kept saves and a bundle's state files. A path deny, as the holdout's is: true when `text` names one.
 */
export function blueStateDenied(text, start, env = process.env) {
  if (!STATE_RE.test(String(text || ''))) return false;
  const who = String(env.STUDIO_AGENT || env.STUDIO_LOCK_OWNER || '').trim();
  if (!who) return false;
  const dir = path.join(mainRootOf(start, env), '.studio', 'playthroughs');
  let newest = null;
  try {
    for (const n of fs.readdirSync(dir)) {
      let m = null;
      try { m = JSON.parse(fs.readFileSync(path.join(dir, n, 'manifest.json'), 'utf8')); } catch { continue; }
      if (m?.by === who && (!newest || String(m.started) > String(newest.started))) newest = m;
    }
  } catch { return false; }
  return newest?.persona === 'blue';
}
