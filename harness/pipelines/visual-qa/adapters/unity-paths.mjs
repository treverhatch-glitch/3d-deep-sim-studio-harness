/**
 * harness/pipelines/visual-qa/adapters/unity-paths.mjs — what a landing changed in a Unity project, by path alone.
 *   graphicsOf(paths, engineCfg)   the changed files that can change the picture (engines.<x>.play.tiers.full, else the
 *                                  shader, material, mesh and light types of harness/play-tiers.mjs, plus the types below)
 *   projectOf(repo, commit, paths) the folder of the project they are in ('' is the repo itself), or null: none
 *   hooksOf(repo, commit, project) which command-line hooks its code knows: { tour, bridge }
 * It starts no player and imports nothing heavy: the train asks it at every landing.
 */
import { spawnSync } from 'node:child_process';
import { DEFAULT_FULL, tiersConfig } from '../../../play-tiers.mjs';

const VERSION = 'ProjectSettings/ProjectVersion.txt';
const IN_PROJECT = /^(.*?\/)?(?:Assets|Packages|ProjectSettings)\//;
/** Never in a player: editor code and tests. */
const NOT_SHIPPED = /(^|\/)(Editor|Tests?)\//;
const PICTURE = [
  /\.(png|jpe?g|tga|psd|exr|hdr|tiff?|bmp|gif|ttf|otf)$/i,
  /\.(unity|prefab|anim|controller|playable|spriteatlas(v2)?|cubemap|rendertexture|terrainlayer|uxml|uss|tss|fontsettings)$/i,
  /(^|\/)ProjectSettings\/(Graphics|Quality|URPProject|HDRPProject)Settings\.asset$/,
  /(^|\/)[^/]*(render|graphics|light|vfx|volume|urp|hdrp|shader|material|terrain|sprite|tile|camera|hud|ui)[^/]*\/.*\.(asset|cs)$/i,
];

export function graphicsOf(paths, engineCfg = {}) {
  const types = tiersConfig(engineCfg)?.full || DEFAULT_FULL.map((s) => new RegExp(s, 'i'));
  const files = [...new Set(paths.map((p) => p.replace(/\.meta$/, '')))];
  return files.filter((p) => IN_PROJECT.test(p) && !NOT_SHIPPED.test(p) && [...types, ...PICTURE].some((re) => re.test(p)));
}

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 2 ** 24 });

export function projectOf(repo, commit, paths) {
  const folders = [...new Set(paths.map((p) => IN_PROJECT.exec(p)).filter(Boolean).map((m) => m[1] || ''))];
  const found = folders.find((f) => git(repo, ['cat-file', '-e', `${commit}:${f}${VERSION}`]).status === 0);
  return found === undefined ? null : found;
}

export function hooksOf(repo, commit, project) {
  const knows = (flag) => {
    const r = git(repo, ['grep', '-l', '-F', '-e', flag, commit, '--', `:(top)${project}Assets`]);
    if (r.error || r.status > 1) throw new Error(`git grep could not read ${commit}: ${r.error?.message || r.stderr.trim()}`);
    return r.status === 0;
  };
  return { tour: knows('-sliceShotTour'), bridge: knows('-studioBridge') };
}
