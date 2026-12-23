/**
 * harness/base-judge.mjs — the checks that judge a change run from the base branch's copy of them, not from the copy the change
 * carries (as CI's first step does): a lane that edits qa/protected-check.mjs or what it imports is not judged by its edit.
 *   judgesFor(dir, { main, base })    { dir, own, release }: a folder with the checks as `base` has them. The checkout's own
 *                                     copy when it is the same; else one written under <main>/.studio/judges, until release()
 *   protectedAtLand({ code, dir, main, base })   the protected-files check of `code`, run on `dir`; '' or why it refuses
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { gateEnv, gitEnv } from './gate-env.mjs';

const CHECK = 'qa/protected-check.mjs';
/** What the four checks of task done are made of. */
const JUDGES = ['harness', 'scripts', CHECK];
/** What they read beside it: the owner's key, the approvals' rules, the type of the modules. */
const WITH = [...JUDGES, 'studio', 'package.json'];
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
