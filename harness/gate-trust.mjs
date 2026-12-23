/**
 * harness/gate-trust.mjs — what the safety gates may trust about the checkout they judge.
 * Env overrides in a lane copy: STUDIO_PROTECT_BASE, GITHUB_BASE_REF, STUDIO_PROTECT_ROOT and
 *    STUDIO_WEAKENED_TESTS=off are for the owner's checkout and CI only; a lane copy (a worktree under
 *    <main>/.lanes/<agent>, or any linked worktree once main has a .lanes/ folder) ignores them and says so. CI=true
 *    and GITHUB_ACTIONS are never read. STUDIO_MAIN_ROOT counts only when it names the main worktree `git worktree
 *    list` gives.
 * Node built-ins only: approve.mjs, hook-stamp.mjs and test-weakening.mjs import this while their own top level runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitEnv } from './gate-env.mjs';
import { foldCase as norm } from './helpers.mjs';

const git = (cwd, args) => {
  const r = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: gitEnv(),
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return r.status === 0 ? String(r.stdout) : null;
};
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

export const realPath = (p) => {
  try {
    return norm(fs.realpathSync.native(p));
  } catch {
    return norm(path.resolve(p));
  }
};

// ---- 1. which checkout is this, and which overrides it may use ----

const kinds = new Map();
/**
 * { kind: 'main' | 'lane' | 'worktree' | 'none', top, main, worktrees }. 'lane': a linked worktree at <main>/.lanes/<x>,
 * or any linked worktree of a main checkout that has a .lanes/ folder (a studio using lane copies; the train's scratch
 * copies count too). 'worktree': a linked worktree of a repository without lane copies (CI's base copy).
 */
export function checkoutKind(dir) {
  const key = realPath(dir);
  if (kinds.has(key)) return kinds.get(key);
  let res = { kind: 'none', top: null, main: null, worktrees: [] };
  const gd = (git(dir, ['rev-parse', '--absolute-git-dir']) || '').trim();
  const cd = (git(dir, ['rev-parse', '--git-common-dir']) || '').trim();
  const top = (git(dir, ['rev-parse', '--show-toplevel']) || '').trim();
  if (gd && cd && top) {
    const worktrees = (git(dir, ['worktree', 'list', '--porcelain']) || '')
      .split('\n')
      .filter((l) => l.startsWith('worktree '))
      .map((l) => path.resolve(l.slice(9).trim()));
    if (realPath(gd) === realPath(path.resolve(dir, cd)))
      res = { kind: 'main', top: path.resolve(top), main: path.resolve(top), worktrees };
    else {
      const main = worktrees[0] || null;
      const lanes = main ? path.join(main, '.lanes') : null;
      const lane = Boolean(lanes) && (under(realPath(top), realPath(lanes)) || fs.existsSync(lanes));
      res = { kind: lane ? 'lane' : 'worktree', top: path.resolve(top), main, worktrees };
    }
  }
  kinds.set(key, res);
  return res;
}

export const isLaneCheckout = (dir) => checkoutKind(dir).kind === 'lane';

/**
 * Does STUDIO_MAIN_ROOT (value) name this checkout's main worktree? { ok, why }. It must be the first worktree
 * `git worktree list` gives for this repository and not this checkout itself (G12: a lane naming itself was judged
 * against its own branch, so nothing it changed counted).
 */
export function mainRootTrust(dir, value) {
  if (!String(value || '').trim()) return { ok: false, why: 'not set' };
  const k = checkoutKind(dir);
  const v = realPath(value);
  if (v === realPath(k.top || dir))
    return { ok: false, why: `STUDIO_MAIN_ROOT names this checkout itself (${value}), not the studio's main checkout` };
  if (k.kind === 'none') return { ok: false, why: 'this folder is not a git checkout' };
  if (!k.main || v !== realPath(k.main))
    return {
      ok: false,
      why: `STUDIO_MAIN_ROOT (${value}) is not the main worktree of this repository (git worktree list: ${k.main || 'none'})`,
    };
  return { ok: true, why: 'the main worktree of this repository' };
}

const OFF = /^(off|0|false|no)$/i;
/** The overrides a lane copy can't use: name -> test of the value that weakens the gate. */
export const LANE_REFUSED = {
  STUDIO_PROTECT_BASE: () => true,
  GITHUB_BASE_REF: () => true,
  STUDIO_PROTECT_ROOT: () => true,
  STUDIO_WEAKENED_TESTS: (v) => OFF.test(String(v)),
};
const REFUSED_WHY = {
  STUDIO_PROTECT_BASE: "a lane is judged against the studio's branch, never a base it names itself",
  GITHUB_BASE_REF: "CI's base branch counts only in CI's own checkout, not in a lane copy (CI=true proves nothing)",
  STUDIO_PROTECT_ROOT: 'the checker judges this lane copy, never another folder it names',
  STUDIO_WEAKENED_TESTS:
    "the weakened-tests gate can't be switched off from a lane (studio/gates.json, a protected file, is where the owner turns a gate off)",
};

/**
 * The overrides refused in this checkout: [{ name, value, why }] (empty outside a lane copy). With `dir` a lane copy,
 * STUDIO_MAIN_ROOT that isn't the main worktree is refused too (anywhere else the callers check mainRootTrust).
 */
export function refusedOverrides(dir, env = process.env) {
  const itself = (k) => k === 'STUDIO_PROTECT_ROOT' && realPath(env[k]) === realPath(dir); // harness/base-judge.mjs: no other folder
  const set = Object.entries(LANE_REFUSED).filter(([k, weak]) => String(env[k] || '').trim() && weak(env[k]) && !itself(k));
  const mr = String(env.STUDIO_MAIN_ROOT || '').trim();
  if (!set.length && !mr) return [];
  if (!isLaneCheckout(dir)) return [];
  const out = set.map(([name]) => ({ name, value: String(env[name]).slice(0, 120), why: REFUSED_WHY[name] }));
  if (mr) {
    const t = mainRootTrust(dir, mr);
    if (!t.ok) out.push({ name: 'STUDIO_MAIN_ROOT', value: mr.slice(0, 160), why: t.why });
  }
  return out;
}

/** The env with the refused overrides taken out, and a note naming them (null when none). */
export function trustedEnv(dir, env = process.env) {
  const refused = refusedOverrides(dir, env);
  if (!refused.length) return { env, refused, note: null };
  const clean = { ...env };
  for (const r of refused) delete clean[r.name];
  return { env: clean, refused, note: `ignored in a lane copy: ${refused.map((r) => `${r.name}=${r.value} (${r.why})`).join('; ')}` };
}

/** STUDIO_PROTECT_ROOT as a checker should use it from the checkout its code is in (`codeRoot`): null when unset or refused. */
export function protectRoot(codeRoot, env = process.env) {
  const v = String(env.STUDIO_PROTECT_ROOT || '').trim();
  if (!v) return null;
  return isLaneCheckout(codeRoot) ? null : path.resolve(v);
}
