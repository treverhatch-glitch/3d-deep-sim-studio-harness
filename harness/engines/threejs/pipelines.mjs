/**
 * harness/engines/threejs/pipelines.mjs — Three.js's side of the lane check (harness/pipelines/unity-validation/core.mjs): the text of
 * the lane's commit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson } from '../../fsafe.mjs';
import { stage } from './statics.mjs';

const git = (cwd, args, more = {}) => {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    ...more,
  });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.error?.message || String(r.stderr).trim().slice(0, 200)}`);
  return r.stdout;
};
const nothing = () => ({ problems: [], warnings: [] });

/** The folders with a modules.json beside the files the lane changed. */
function projectsOf({ repo, head, base, paths }) {
  try {
    const all = git(repo, ['ls-tree', '-r', '--full-tree', '--name-only', head])
      .split('\n')
      .filter((f) => /(^|\/)modules\.json$/.test(f))
      .map((f) => f.slice(0, -'modules.json'.length));
    if (!all.length) return { projects: [], why: "no modules.json in the lane's commit" };
    if (!paths || !base)
      return { error: 'the built-in lane check could not run: git does not say what the lane changed against the target' };
    return { projects: all.filter((p) => paths.some((f) => f.startsWith(p))), why: 'the lane changes no file of a Three.js game' };
  } catch (e) {
    return { error: `the built-in lane check could not run: ${e.message}` };
  }
}
/** One commit's game in the scratch folder. */
function textOf({ repo, scratch }, project, commit, name) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(scratch, `${name}.index`),
    GIT_WORK_TREE: dir,
    GIT_DIR: git(repo, ['rev-parse', '--absolute-git-dir']).trim(),
  };
  const list = git(repo, ['ls-tree', '-r', '-z', '--full-tree', '--name-only', commit, '--', project || '.'])
    .split('\0')
    .filter(Boolean);
  git(dir, ['read-tree', commit], { env });
  if (list.length) git(dir, ['checkout-index', '-f', '-z', '--stdin'], { env, input: `${list.join('\0')}\0` });
  return path.join(dir, project);
}
/** A problem the target has as well is not the lane's: a warning. */
function staticStage(c, project) {
  const allowed = readJson(path.join(c.root, 'studio', 'game.json'), {})?.engines?.threejs?.packages || {};
  const n = c.projects.indexOf(project);
  const now = stage(textOf(c, project, c.head, `head-${n}`), { allowed });
  if (!now.problems.length) return { problems: [], warnings: now.warnings };
  const was = new Set(stage(textOf(c, project, c.base, `base-${n}`), { allowed }).problems.map((x) => x.replace(/:\d+/, '')));
  const old = (x) => was.has(x.replace(/:\d+/, ''));
  return {
    problems: now.problems.filter((x) => !old(x)),
    warnings: [...now.warnings, ...now.problems.filter(old).map((x) => `older than this lane: ${x}`)],
  };
}

export const pipelines = Object.freeze({
  validation: {
    name: 'threejs',
    projectsOf,
    staticStage,
    ...Object.fromEntries(
      [
        'csharpText',
        'artCatalog',
        'sounds',
        'playStatics',
        'textAssets',
        'saves',
        'l10n',
        'releaseText',
        'packages',
        'editorValidators',
      ].map((k) => [k, nothing]),
    ),
    editorApplies: () => 'the land runs the compiler and the browser',
    cleanup: ({ scratch }) => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }),
  },
});
