/**
 * harness/pipelines/unity-validation/adapters/unity.mjs — the Unity side of the lane check (../core.mjs).
 *   projectsOf(lane)    the Unity projects in the lane's commit whose files it changed: { projects, why } or { error }
 *   staticStage(c, p)   unityStaticStage (harness/unity-craft.mjs: render pipeline and colour space, package drift,
 *                       dimension, build scenes, audio, assembly ownership and sim purity) on the project's text
 *   playStatics(c, p)   enterPlayModeGate (scripts/ut1-baseline.mjs): statics that survive Play with domain reload off
 *   textAssets(c, p)    unityPreLint (harness/unity-yaml-lint.mjs) on the lane as it merges with the target
 * The first two read a folder, so the text they need is written from git into c.scratch: a full checkout of a big project
 * for each lane would cost minutes, and its textures and sounds are not read (its fonts are). The lane's merge base is written too: a
 * problem it already has is not the lane's.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { craftConfig, unityStaticStage } from '../../../unity-craft.mjs';
import { laneOwnership } from '../../lane-hardware/lifecycle.mjs';
import { laneCatalog } from '../../asset/catalog.mjs';
import { laneSounds } from '../../audio/lane.mjs';
import { csharpSyntax } from './unity-csharp-syntax.mjs';
import { commitRefs } from './unity-level.mjs';
import { unityPreLint } from '../../../unity-yaml-lint.mjs';
import { readJson } from '../../../fsafe.mjs';
import { onPath } from '../../../helpers.mjs';
import { landsHere, validateMerged } from '../../../land.mjs';
import { unityBin } from '../../../unity.mjs';
import { declaredValidators, runValidatorBatchSync } from '../../../unity-validator-batch.mjs';
import { enterPlayModeGate } from '../../../../scripts/ut1-baseline.mjs';
import { manifestRules } from '../../../unity-mcp-guard.mjs';
import { l10nRules } from './unity-l10n.mjs';
import { releaseRules } from './unity-release.mjs';
import { saveRules } from './unity-saves.mjs';

const VERSION = 'ProjectSettings/ProjectVersion.txt';
const PROJECT_FILE = /^(.*?\/)?(?:Assets|Packages|ProjectSettings)\//;
/** The files the folder checks open or look for. An .asset over the size is terrain or light data, never settings. */
const TEXT = new RegExp(String.raw`\.(?:cs|asmdef|asmref|mixer|unity|asset|prefab|mat|shader|vfx)(?:\.meta)?$`
  + String.raw`|\.(?:anim|controller|spriteatlas|spriteatlasv2)(?:\.meta)?$`
  + String.raw`|\.(?:png|jpg|tga|psd|fbx|blend|dae)\.meta$|(?:^|/)(?:Localization|Saves)/[^/]+\.json$`
  + String.raw`|\.(?:ttf|otf|ttc)(?:\.meta)?$|^Packages/(?:manifest|packages-lock)\.json$|^ProjectSettings/|(?:^|/)link\.xml$`);
const ASSET_MAX = 4 * 1024 * 1024;
const CRASHED = /^unity-yaml-lint crashed/;
/** Validators that read every scene and controller: what they find in a file the lane did not change is a warning. */
const WHOLE_PROJECT = new Set(['animation', 'level-sanity']);

function git(cwd, args, { env = {}, input } = {}) {
  const r = spawnSync('git', ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', ...args], { cwd, input, encoding: 'utf8',
    windowsHide: true, timeout: 120000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error) throw new Error(`git ${args[0]} could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed (${r.status}): ${String(r.stderr).trim().slice(0, 200)}`);
  return r.stdout;
}

const has = (repo, commit, file) => git(repo, ['ls-tree', '--full-tree', '--name-only', commit, '--', file]).trim() !== '';
/** Is this folder of the commit a Unity project? A lane that deletes the version file of a project it keeps is checked too. */
const isProject = ({ repo, head, base }, p) => has(repo, head, p + VERSION)
  || (has(repo, base, p + VERSION) && has(repo, head, `${p}Assets`));

function projectsOf(lane) {
  const { repo, head, base, paths } = lane;
  try {
    if (!paths || !base) {
      if (!has(repo, head, VERSION)) return { projects: [], why: `no ${VERSION} in the lane's commit` };
      return { error: 'the built-in lane check could not run: git does not say what the lane changed against the target' };
    }
    const touched = [...new Set(paths.map((x) => PROJECT_FILE.exec(x)).filter(Boolean).map((m) => m[1] || ''))];
    const why = touched.length ? `no ${VERSION} beside the files the lane changed` : 'the lane changes no file of a Unity project';
    return { projects: touched.filter((p) => isProject(lane, p)), why };
  } catch (err) {
    return { error: `the built-in lane check could not run: ${err.message}` };
  }
}

/** Writes one commit's project text under the scratch folder, by an index of its own (no worktree). The project's folder. */
function writeText({ repo, scratch }, project, commit, name) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  const listed = git(repo, ['ls-tree', '-r', '-l', '-z', '--full-tree', commit, '--',
    `${project}Assets`, `${project}Packages`, `${project}ProjectSettings`]);
  const wanted = listed.split('\0').filter(Boolean).filter((row) => {
    const [head, full] = row.split('\t');
    const [mode, , , size] = head.split(/ +/);
    return mode.startsWith('100') && TEXT.test(full.slice(project.length)) && !(/\.(?:asset|anim)$/.test(full) && Number(size) > ASSET_MAX);
  }).map((row) => row.split('\t')[1]);
  const env = { GIT_INDEX_FILE: path.join(scratch, `${name}.index`), GIT_WORK_TREE: dir,
    GIT_DIR: git(repo, ['rev-parse', '--absolute-git-dir']).trim() };
  git(dir, ['read-tree', commit], { env });
  if (wanted.length) git(dir, ['checkout-index', '-f', '-z', '--stdin'], { env, input: `${wanted.join('\0')}\0` });
  return path.join(dir, project);
}

/** Does a problem's text name this changed file (by its path, its name, or a settings file's bare name)? */
function names(problem, rel) {
  const base = path.posix.basename(rel);
  const bare = rel.startsWith('ProjectSettings/') ? [base.replace(/\.\w+$/, '')] : [];
  return [rel, base, ...bare].some((n) => {
    const i = problem.indexOf(n);
    return i >= 0 && !/[\w./-]/.test(problem[i - 1] || ' ') && !/^(?:[\w/-]|\.\w)/.test(problem.slice(i + n.length));
  });
}

/** The folder with one side's text ('head' or 'base'), written once per check of a lane. */
function textDir(c, project, side) {
  c.dirs = c.dirs || new Map();
  const key = `${side}-${c.projects.indexOf(project)}`;
  if (!c.dirs.has(key)) c.dirs.set(key, writeText(c, project, c[side], key));
  return c.dirs.get(key);
}

/** A folder check of the lane: what is in a file it changed, or not in its merge base, is a problem; the rest a warning. */
function againstBase(c, project, check) {
  const now = check(textDir(c, project, 'head'), 'head');
  const changed = c.paths.filter((x) => x.startsWith(project)).map((x) => x.slice(project.length));
  const mine = (text) => changed.some((rel) => names(text, rel));
  const was = now.problems.length ? check(textDir(c, project, 'base'), 'base').problems : [];
  const blocks = (x) => mine(x) || !was.includes(x);
  return { now, problems: now.problems.filter(blocks),
    warnings: [...now.problems.filter((x) => !blocks(x)).map((x) => `older than this lane: ${x}`), ...(now.warnings || []).filter(mine)] };
}

const staticStage = (c, project) => againstBase(c, project,
  (dir, side) => unityStaticStage(dir, { root: c.root, refs: commitRefs(c, project, side) }));

/** Old saves still load; every language has its texts and fonts; no dev door in a store build; no agent bridge or idle package. */
const saves = (c, project) => againstBase(c, project, (dir) => saveRules(dir, { root: c.root }));
const l10n = (c, project) => againstBase(c, project, (dir) => l10nRules(dir, craftConfig(c.root).game));
const releaseText = (c, project) => againstBase(c, project, (dir) => releaseRules(dir));
const packages = (c, project) => againstBase(c, project, (dir) => manifestRules(dir));

/** Test classes no system lane would run (harness/pipelines/lane-hardware). */
const systemLanes = (c, project) => againstBase(c, project, (dir) => laneOwnership({ root: c.root, dir }));

/** Is the C# the lane changed well-formed? Decided from its text, so a slip is found before Unity starts. */
function csharpText(c, project) {
  const files = c.paths.filter((x) => x.startsWith(project) && /\.cs$/i.test(x)).map((x) => x.slice(project.length));
  if (!files.length) return { problems: [], warnings: [] };
  const r = csharpSyntax(textDir(c, project, 'head'), { files, before: () => textDir(c, project, 'base') });
  const say = (x) => (x.file ? `${x.file}:${x.line} ${x.what}` : x.what);
  return { problems: r.problems.map(say), warnings: r.warnings.map(say), judgedBy: r.judgedBy };
}

/** The art files the lane changes, against the asset catalog (harness/pipelines/asset). */
const artCatalog = (c, project) => laneCatalog(c, project);
/** The sounds the lane changes, by the audio pipeline's own gate (harness/pipelines/audio). */
const sounds = (c, project) => laneSounds(c, project);

function playStatics(c, project) {
  const r = againstBase(c, project, (projectDir) => enterPlayModeGate({ root: c.root, projectDir }));
  // The rollback writes the settings of the folder it is given: here a scratch copy, so the lane's own are unchanged.
  const off = 'engines.unity.trim.enterPlayModeFast is false, but ProjectSettings/EditorSettings.asset still skips the domain reload';
  return r.now.applied ? { ...r, warnings: [...r.warnings, off] } : r;
}

function textAssets(c, project) {
  const dir = path.join(git(c.repo, ['rev-parse', '--show-toplevel']).trim(), project);
  if (!fs.existsSync(dir)) {
    return { problems: [], warnings: [`${project} is new and not in ${c.repo} yet: its metas and guids are not linted`] };
  }
  const r = unityPreLint(dir, { branches: [c.head], target: `refs/heads/${c.target}` });
  const crashed = r.problems.find((x) => CRASHED.test(x));
  if (crashed) throw new Error(crashed);
  return { problems: r.problems, warnings: (r.skipped || []).map((x) => `not linted: ${x}`) };
}

const folderOf = (c, project) => path.join(git(c.repo, ['rev-parse', '--show-toplevel']).trim(), project);
const commitOf = (c, ref) => git(c.repo, ['rev-parse', `${ref}^{commit}`]).trim();

/**
 * Do the C# validators run in this lane check? true, or why not: then the stage is a skip with that reason in the record,
 * never a pass. A studio that lands with harness/land.mjs has them run there, on the merged commit.
 */
function editorApplies(c, project) {
  const cfg = readJson(path.join(c.root, 'studio', 'game.json'), {})?.engines?.unity || {};
  if (landsHere(cfg)) return 'harness/land.mjs runs them, on the merged commit';
  if (commitOf(c, 'HEAD') === commitOf(c, c.head)) return true;
  if (!declaredValidators(folderOf(c, project)).length) return 'the project has no C# validator (engine/_unity/Assets/Editor/Validators)';
  return fs.existsSync(unityBin()) || onPath(unityBin()) || 'NOT RUN: no Unity editor here (STUDIO_UNITY)';
}

/**
 * The C# validators, on the lane's own work and never on other files: in a checkout that is at the lane's commit, else on
 * the lane merged onto the target in the land's worktree (validateMerged). An editor that gives no answer is an error.
 */
function editorValidators(c, project) {
  const head = commitOf(c, c.head);
  const r = commitOf(c, 'HEAD') === head ? runValidatorBatchSync({ dir: folderOf(c, project), root: c.root })
    : validateMerged({ root: c.root, commits: [head] });
  // A lane that conflicts with the target is the merge's to refuse, by name, right after these checks.
  if (!r.ran && r.kind === 'conflict') return { problems: [], warnings: [`editor validators NOT RUN: ${r.why}`] };
  if (!r.ran) throw new Error(`editor validators: ${r.why}`);
  const changed = c.paths.filter((x) => x.startsWith(project)).map((x) => x.slice(project.length));
  const older = (id, x) => WHOLE_PROJECT.has(id) && !changed.some((rel) => names(x, rel));
  const said = r.results.flatMap((v) => v.problems.map((x) => ({ old: older(v.id, x), text: `${v.id}: ${x}` })));
  return { problems: said.filter((x) => !x.old).map((x) => x.text),
    warnings: said.filter((x) => x.old).map((x) => `in a file this lane does not change: ${x.text}`) };
}

function cleanup({ scratch }) {
  try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); } catch (err) {
    process.stderr.write(`[lane-check] ${scratch} was left behind: ${err.message}\n`);
  }
}

export const unity = Object.freeze({ projectsOf, staticStage, csharpText, systemLanes, artCatalog, sounds,
  playStatics, textAssets,
  saves, l10n, releaseText, packages, editorApplies, editorValidators, cleanup });
