/**
 * harness/base-judge.mjs — the checks that judge a change run from the base branch's copy of them, not from the copy the change
 * carries (as CI's first step does): a lane that edits qa/protected-check.mjs or what it imports is not judged by its edit.
 *   judgesFor(dir, { main, base })    { dir, own, release }: a folder with the checks as `base` has them. The checkout's own
 *                                     copy when it is the same; else one written under <main>/.studio/judges, until release()
 *   safetyChecks(dir, …)              what task done runs again itself: [{ id, rel, why, out, … }] of the ones that fail
 *   refuseFirst(sc, …)                puts the merge train's red for a tree that brings refused checks of its own into `seen`
 *   protectedAtLand({ code, dir, main, base })   the protected-files check of `code`, run on `dir`; '' or why it refuses
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { gateEnv, gitEnv } from './gate-env.mjs';
import { gitOut } from './helpers.mjs';

const CHECK = 'qa/protected-check.mjs';
/** What the four checks of task done are made of. */
const JUDGES = ['harness', 'scripts', CHECK];
/** What they read beside it: the owner's key, the approvals' rules, the type of the modules. */
const WITH = [...JUDGES, 'studio', 'package.json'];
/** On the shipped protected list (approve.mjs): what judges a Unity land, the agents' own rules, this repository's recorded games. */
export const LAND_JUDGES = Object.freeze([...['land', 'land-stages', 'land-kept', 'land-direct', 'base-judge', 'engine-weakening',
  'sim-gates', 'nunit', 'unity-run', 'holdout*', 'lane-judges', 'shell-reads'].map((n) => `harness/${n}.mjs`),
  '.claude/**', 'engine/*/golden.json']);
export const isJudge = (file) => /^(harness|scripts)\//.test(file) || file === CHECK;

const git = (cwd, args, more = {}) => spawnSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  ...more, env: { ...gitEnv(), ...more.env } });

export function judgesFor(dir, { main, base }) {
  const own = { dir, own: true, release() {} };
  if (!/^[0-9a-f]{40,64}$/.test(base || '')) return own;
  const same = git(dir, ['diff', '--quiet', base, '--', ...JUDGES]).status === 0;
  if (same || git(dir, ['cat-file', '-e', `${base}:${CHECK}`]).status !== 0) return own;
  const at = path.join(main, '.studio', 'judges', crypto.randomBytes(6).toString('hex'));
  const release = () => fs.rmSync(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.mkdirSync(at, { recursive: true });
  const env = { GIT_INDEX_FILE: path.join(at, '.index') };
  const names = git(dir, ['ls-tree', '-r', '--name-only', '-z', base, '--', ...WITH]);
  const wrote = names.status === 0 && git(dir, ['read-tree', base], { env }).status === 0
    && git(dir, ['checkout-index', '-z', '--stdin', `--prefix=${at}/`], { env, input: names.stdout }).status === 0;
  if (!wrote) { release(); throw new Error(`the checks of ${base.slice(0, 8)} could not be written to ${at}`); }
  return { dir: at, own: false, release };
}

/** The environment of a check that runs outside the checkout it judges: nothing in ours says what to compare with. */
export function judgeEnv(dir, { main, base = '' }) {
  const env = gateEnv({ ...process.env, STUDIO_PROTECT_ROOT: dir, STUDIO_MAIN_ROOT: main });
  delete env.GITHUB_BASE_REF;
  if (base) env.STUDIO_PROTECT_BASE = base; else delete env.STUDIO_PROTECT_BASE;
  return env;
}

export function protectedAtLand({ code, dir, main, base = '' }) {
  const file = path.join(code, CHECK);
  if (!fs.existsSync(file) || !fs.existsSync(path.join(dir, 'studio', 'protected.json'))) return '';
  const r = spawnSync(process.execPath, [file], { cwd: dir, windowsHide: true, encoding: 'utf8', env: judgeEnv(dir, { main, base }) });
  if (r.status === 0) return '';
  return `${r.stderr || ''}${r.stdout || ''}`.trim().split('\n').slice(0, 12).join('\n') || `${CHECK} ended with ${r.status}`;
}

const SAFETY = [
  { id: 'protected', rel: CHECK, args: [], fix: 'only the owner approves it; hand the task back with a note saying which file and why' },
  { id: 'secrets', rel: 'scripts/secret-scan.mjs', args: [], fix: 'take it out of the files (and rotate it)' },
  { id: 'hooks', rel: 'harness/hook-stamp.mjs', args: ['check'],
    fix: 're-commit those commits with the hooks (the output says how); never --no-verify' },
  { id: 'weakened-tests', rel: 'harness/test-weakening.mjs', args: [],
    fix: 'put the test back, or hand the task back with a note saying which test and why; only the owner approves weakening a test' },
];

/** branch: the main checkout's, for a lane copy; elsewhere the base is `start`, the commit the task began at. */
export function safetyChecks(dir, { main, branch, start }) {
  const judges = judgesFor(dir, { main, base: branch ? gitOut(dir, 'merge-base', 'HEAD', branch) : start });
  const env = { ...(judges.own ? gateEnv(process.env) : judgeEnv(dir, { main })), ...(start ? { STUDIO_TASK_BASE: start } : {}) };
  const failed = [];
  for (const { id, rel, args, fix } of SAFETY) {
    const file = path.join(judges.dir, rel);
    if (!fs.existsSync(file)) { failed.push({ id, rel, fix, why: `${rel} is missing` }); continue; }
    const r = spawnSync(process.execPath, [file, ...args], { cwd: dir, windowsHide: true, encoding: 'utf8', env, maxBuffer: 1 << 25 });
    const out = `${r.stderr || ''}${r.stdout || ''}`;
    if (r.status !== 0) failed.push({ id, rel, fix, out, why: out.trim().split('\n').slice(-12).join('\n') || `exit ${r.status}` });
  }
  judges.release();
  return failed;
}

/** The train's gates run from the merged tree. When that brings its own checks, the main checkout's copy judges it first. */
export function refuseFirst(sc, { id, tree, changed, log, seen }) {
  const refused = changed.some(isJudge) ? protectedAtLand({ code: sc.root, dir: sc.dir, main: sc.root }) : '';
  if (!refused) return;
  log(`[train] ${id}: this checkout's own protected-files check refuses tree ${tree.slice(0, 8)}`);
  seen.set(tree, { ok: false, rec: null, gates: ['protected'], detail: refused.split('\n').slice(0, 8), log: null,
    why: 'failed: protected (judged by the main checkout\'s copy of the check)' });
}
