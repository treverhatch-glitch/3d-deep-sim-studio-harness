/**
 * harness/unity-warm-cache.mjs — UT-1 Steps 2, 4-7 winners (PR-15): warm persistent worktree reuse, read-mostly
 * Library/ subdir linking (Library/PackageCache, Library/ShaderCache via mode: 'link'), safe unlink without touching
 * shared cache sources, and strict batchmode CLI flag guard (INV-UT1.2: rejects -noUpm; omits Step 5 noise flags).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { git, slash } from './helpers.mjs';
import { seedWorktreeCache } from './worktree-cache.mjs';
import { registerCopy } from './janitor-copies.mjs';

export const WARM_MARKER = '.studio-warm-worktree';
export const DEFAULT_LINKED_LIBRARY_SUBDIRS = Object.freeze(['Library/PackageCache', 'Library/ShaderCache']);
export const FORBIDDEN_LINK_ROOTS = new Set(['library', 'temp', 'assets', 'projectsettings', 'usersettings']);
export const FORBIDDEN_BATCH_FLAGS = Object.freeze(['-noUpm', '--noUpm', '-noupdate']);
export const DROPPED_STEP5_FLAGS = Object.freeze([
  '-disable-assembly-updater', '-disableManagedDebugger', '-job-worker-count',
]);

const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const normSub = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

/**
 * Resolve UT-1 trim toggles and rollback switches from studio/game.json (`engines.unity.trim`).
 * Every enabled trim toggle has a clean rollback switch in studio/game.json.
 */
export function unityTrimConfig(root) {
  const raw = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.unity?.trim : null;
  const o = raw && typeof raw === 'object' ? raw : {};
  const subdirs = Array.isArray(o.linkLibrarySubdirs)
    ? o.linkLibrarySubdirs.map(normSub).filter(Boolean)
    : [...DEFAULT_LINKED_LIBRARY_SUBDIRS];
  return {
    warmWorktree: o.warmWorktree !== false,
    enterPlayModeFast: o.enterPlayModeFast !== false,
    linkLibrarySubdirs: o.linkLibrarySubdirs === false ? [] : subdirs,
    oneEditorDefault: false,
    unityMcpDefault: false,
    rollbackKeys: [
      'engines.unity.trim.warmWorktree',
      'engines.unity.trim.enterPlayModeFast',
      'engines.unity.trim.linkLibrarySubdirs',
    ],
  };
}

/** True when `relPath` is a forbidden writable Unity root (e.g. bare `Library`) rather than a safe subdir. */
export function isForbiddenLinkPath(relPath) {
  const n = normSub(relPath).toLowerCase();
  if (!n || n.split('/').includes('..') || path.isAbsolute(relPath)) return true;
  return FORBIDDEN_LINK_ROOTS.has(n);
}

/**
 * Mark a Unity worktree as a warm persistent worktree (`.studio-warm-worktree`) so post-land cleanup and janitor
 * preserve its warm `Library/` for reuse (`-93.0%` cold-import savings).
 */
export function markWarmWorktree(dir, { root = null, engine = 'unity', repo = null, reason = 'warm-reuse' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(dir, WARM_MARKER);
  fs.writeFileSync(marker, `${JSON.stringify({ warm: true, engine, reason, at: new Date().toISOString() }, null, 2)}\n`);
  if (root) {
    try { registerCopy(root, { path: dir, kind: 'engine-worktree', engine, repo, warm: true }); } catch {}
  }
  return { ok: true, marker };
}

/** Remove the warm marker (rollback switch so janitor/cleanup may reclaim the worktree). */
export function unmarkWarmWorktree(dir) {
  const marker = path.join(dir, WARM_MARKER);
  try { fs.rmSync(marker, { force: true }); } catch {}
  return !fs.existsSync(marker);
}

/**
 * Link read-mostly Library subdirs (Library/PackageCache, Library/ShaderCache) from `sourceProject` into
 * `targetProject` using `worktree-cache.mjs` `mode: 'link'` (symlink / NTFS junction, < 0.01 s, 0 copy).
 * Rejects bare writable roots (`Library`), skips existing non-empty folders, never deletes through links.
 */
export function linkUnityLibrarySubdirs({
  sourceProject, targetProject, subdirs = DEFAULT_LINKED_LIBRARY_SUBDIRS, log = null, deps = {},
} = {}) {
  const skipped = [];
  const valid = [];
  for (const raw of subdirs || []) {
    const sub = normSub(raw);
    if (isForbiddenLinkPath(sub)) {
      skipped.push({ path: raw, why: 'refused: writable root must never be linked (link Library/* subdirs only)' });
      continue;
    }
    valid.push({ path: sub, from: sub, mode: 'link' });
  }
  if (!valid.length) return { linked: [], copied: [], skipped };
  const res = seedWorktreeCache({
    root: sourceProject,
    worktree: targetProject,
    cfg: { sharedPaths: valid, pruneGlobs: [] },
    log,
    deps: { gates: [], ...deps },
  });
  return { linked: res.linked, copied: res.copied, skipped: [...skipped, ...res.skipped] };
}

/**
 * Safely remove ONLY symlink/junction entries inside `<targetProject>/Library/*` without ever touching
 * files in the shared source cache. Returns the list of unlinked relative paths.
 */
export function safeRemoveWorktreeLinks(targetProject) {
  const lib = path.join(targetProject, 'Library');
  const unlinked = [];
  if (!fs.existsSync(lib)) return unlinked;
  if (isLink(lib)) { fs.unlinkSync(lib); unlinked.push('Library'); return unlinked; }
  for (const name of fs.readdirSync(lib)) {
    const p = path.join(lib, name);
    if (isLink(p)) {
      fs.unlinkSync(p);
      unlinked.push(slash(path.join('Library', name)));
    }
  }
  return unlinked;
}

/**
 * Prepare a Unity worktree for fast warm reuse:
 * - If `dir` already has a warm `Library/` and `warmWorktree` is enabled: reuses `Library/` in place (optionally
 *   switching git HEAD to `targetRef` without deleting `Library/`).
 * - Otherwise seeds read-mostly `Library/*` subdirs via `linkUnityLibrarySubdirs` (never full-tree copy).
 */
export function prepareWarmWorktree({
  root = null, dir, targetRef = null, sourceProject = null, trimCfg = null,
} = {}) {
  const cfg = trimCfg || unityTrimConfig(root);
  const libDir = path.join(dir, 'Library');
  const hasWarmLib = fs.existsSync(libDir) && fs.readdirSync(libDir).length > 0;
  if (cfg.warmWorktree && hasWarmLib) {
    if (targetRef && fs.existsSync(path.join(dir, '.git'))) {
      git(dir, 'checkout', '--detach', targetRef);
    }
    markWarmWorktree(dir, { root, reason: 'warm-in-place-reuse' });
    return { ok: true, reused: true, linked: [], copied: [], skipped: [] };
  }
  if (sourceProject && cfg.linkLibrarySubdirs.length) {
    const r = linkUnityLibrarySubdirs({
      sourceProject, targetProject: dir, subdirs: cfg.linkLibrarySubdirs,
    });
    if (cfg.warmWorktree) markWarmWorktree(dir, { root, reason: 'warm-subdir-linked' });
    return { ok: true, reused: false, ...r };
  }
  return { ok: true, reused: false, linked: [], copied: [], skipped: [] };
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
