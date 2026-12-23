/**
 * harness/engines/unity/warm-cache.mjs: a Unity work copy kept warm for reuse (its own Library/ stays; the marker
 * .studio-warm-worktree protects it within the limits of janitor-copies.mjs warmKept), and the guard on Unity's
 * batch-mode flags (-noUpm is refused; the flags UT-1 step 5 dropped are never added). Nothing here shares or links a
 * Library folder between copies: two editors must never write one cache.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pidAlive, readJson } from '../../fsafe.mjs';
import { git } from '../../helpers.mjs';
import { claimHolder, copyChanges, readCopiesManifest, registerCopy, WARM_MARKER } from '../../janitor-copies.mjs';

export { WARM_MARKER };
export const DROPPED_STEP5_FLAGS = Object.freeze([
  '-disable-assembly-updater', '-disableManagedDebugger', '-job-worker-count',
]);

/** engines.unity.trim's switches (false turns each one off) and the keys that roll them back. */
export function unityTrimConfig(root) {
  const raw = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.unity?.trim : null;
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    warmWorktree: o.warmWorktree !== false,
    enterPlayModeFast: o.enterPlayModeFast !== false,
    rollbackKeys: ['engines.unity.trim.warmWorktree', 'engines.unity.trim.enterPlayModeFast'],
  };
}

/** Mark a work copy warm and list it in the copies register. { ok, marker } | { ok: false, why }. */
export function markWarmWorktree(dir, { root = null, engine = 'unity', repo = null, reason = 'warm-reuse' } = {}) {
  const marker = path.join(dir, WARM_MARKER);
  try {
    if (root) registerCopy(root, { path: dir, kind: 'engine-worktree', engine, repo, warm: true });
    fs.writeFileSync(marker, `${JSON.stringify({ warm: true, engine, reason, at: new Date().toISOString() }, null, 2)}\n`);
  } catch (e) { return { ok: false, why: `${dir} was not marked warm: ${e.message}` }; }
  return { ok: true, marker };
}

/** Remove the warm marker, so the ordinary cleanup may take the copy. True when it is gone; a failure throws. */
export function unmarkWarmWorktree(dir) {
  const marker = path.join(dir, WARM_MARKER);
  fs.rmSync(marker, { force: true });
  return !fs.existsSync(marker);
}

/** Why this copy may not be moved to another commit now (its task is claimed, its owner runs, it has changes), or ''. */
function inUse(root, dir) {
  if (!root) return 'the studio is not given, so who holds the copy is unknown';
  const same = (p) => path.resolve(root, p) === path.resolve(dir);
  const entry = readCopiesManifest(root).copies.find((c) => same(c.path));
  const inLanes = path.dirname(path.resolve(dir)) === path.resolve(root, '.lanes', 'engine');
  const task = entry?.task || (inLanes ? path.basename(dir) : null);
  const by = claimHolder(task, root);
  if (by) return `its task ${task} is claimed by ${by}`;
  if (Number.isInteger(entry?.pid) && entry.pid !== process.pid && pidAlive(entry.pid)) return `its owner (pid ${entry.pid}) runs`;
  const changes = copyChanges(dir);
  if (!changes) return 'git cannot read its state';
  return changes.length ? `it has ${changes.length} uncommitted change(s)` : '';
}

/**
 * Reuse a work copy with a warm Library/: move it to targetRef (detached) when it is clean and nobody holds it, and mark
 * it warm. { ok, reused } | { ok: false, reused: false, why }. A copy without a Library is left as it is (reused: false).
 */
export function prepareWarmWorktree({ root = null, dir, targetRef = null, trimCfg = null } = {}) {
  const cfg = trimCfg || unityTrimConfig(root);
  const libDir = path.join(dir, 'Library');
  if (!cfg.warmWorktree || !fs.existsSync(libDir) || !fs.readdirSync(libDir).length) return { ok: true, reused: false };
  const no = (why) => ({ ok: false, reused: false, why });
  if (targetRef) {
    if (!fs.existsSync(path.join(dir, '.git'))) return no(`${dir} is not a git work copy`);
    const held = inUse(root, dir);
    if (held) return no(`${dir} is not moved to ${targetRef}: ${held}`);
    const r = git(dir, 'checkout', '--detach', targetRef);
    const said = String(r.stderr || r.error?.message).slice(0, 200).trim();
    if (r.status !== 0) return no(`git could not move ${dir} to ${targetRef}: ${said}`);
  }
  const m = markWarmWorktree(dir, { root, reason: 'warm-in-place-reuse' });
  return m.ok ? { ok: true, reused: true } : no(m.why);
}

/**
 * Guard Unity batchmode CLI args against forbidden flags (INV-UT1.2: `-noUpm` is strictly excluded).
 * Throws an Error with code `EFORBIDDEN_UNITY_FLAG` if `-noUpm` is present.
 */
export function assertSafeUnityArgs(args = []) {
  for (const a of args || []) {
    const s = String(a || '').trim().toLowerCase();
    if (s === '-noupm' || s === '--noupm') {
      const err = new Error('INV-UT1.2 violation: -noUpm is strictly forbidden in Unity batchmode flags');
      err.code = 'EFORBIDDEN_UNITY_FLAG';
      throw err;
    }
  }
  return args;
}

/**
 * Build standard Unity batchmode test arguments (never emits -noUpm or Step 5 noise flags).
 */
export function buildUnityBatchArgs({
  projectPath, platform = 'PlayMode', resultsFile = null, logFile = '-',
  graphics = false, category = null, extraArgs = [],
} = {}) {
  assertSafeUnityArgs(extraArgs);
  const args = [
    '-batchmode',
    ...(graphics ? [] : ['-nographics']),
    '-projectPath', projectPath,
    '-runTests',
    '-testPlatform', platform,
    ...(category ? ['-testCategory', category] : []),
    ...(resultsFile ? ['-testResults', resultsFile] : []),
    '-logFile', logFile,
    ...(extraArgs || []),
  ];
  return assertSafeUnityArgs(args);
}
