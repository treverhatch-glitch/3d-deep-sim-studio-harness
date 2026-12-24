/**
 * harness/stop-checks.mjs — what an agent's changed files must pass before it may end its turn (.claude/hooks/stop-gate.mjs).
 * Only checks that read text, give the same answer every time and end in a second or so on a busy Windows PC, so the hook
 * blocks there too: Unity YAML, guids and .meta files, C# syntax, purity of the C# sim, JavaScript syntax.
 * They look at the changed files alone. Gates that play the game or start an editor run when the task is handed over.
 *   stopChecks({ root, lane })         root: the session's checkout; lane: its engine worktree (STUDIO_ENGINE_LANE_DIR), or ''
 *                                      { problems, checked, ms }: one line a problem, "file: what"
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, slash } from './helpers.mjs';

const OWN = /^(studio|\.studio|\.lanes|node_modules)\//;
const UNITY = /(^|\/)(Assets|Packages|ProjectSettings)(\/|$)/;
const CS_SIM = /(^|\/)Assets\/(Sim|Core|Systems)\/.*\.cs$/;
/** Node starts in 40 ms here and in 200 on a busy PC: a change with more files than this is checked at hand-off. */
const MOST_JS = 8;
const STEP_MS = 3000;
/** All child processes of one run together: the hook's own budget cannot end a check that is being waited for. */
const CHILDREN_MS = 7000;

/** The files the checkout has changed or added, both sides of a rename; throws when git gives no answer. */
export function changedFiles(dir) {
  const r = git(dir, '-c', 'core.quotepath=off', 'status', '--porcelain', '--untracked-files=all');
  const why = String(r.stderr || r.error?.message || '').trim().split('\n')[0];
  if (r.status !== 0) throw new Error(`git status failed in ${slash(dir)}: ${why}`);
  return String(r.stdout).split(/\r?\n/).filter(Boolean)
    .flatMap((l) => l.slice(3).split(' -> ').map((p) => p.replace(/^"|"$/g, ''))).filter((f) => f && !OWN.test(f));
}

/** The changed files by Unity project: Map(project folder relative to dir -> files relative to the project). */
function projectsOf(files) {
  const out = new Map();
  for (const f of files.filter((x) => UNITY.test(x))) {
    const at = f.search(/(^|\/)(Assets|Packages|ProjectSettings)(\/|$)/);
    const project = f.slice(0, at);
    out.set(project, [...(out.get(project) || []), f.slice(project ? at + 1 : at)]);
  }
  return out;
}

async function unityChecks(dir, files) {
  const lintUnityFiles = (await import('./engines/project.mjs')).projectOf('unity').lint;
  const problems = [...lintUnityFiles(dir, files).problems];
  for (const [project, own] of projectsOf(files)) {
    const at = path.join(dir, project);
    const say = (x) => problems.push(`${project ? `${project}/` : ''}${x}`);
    const cs = own.filter((f) => f.endsWith('.cs') && fs.existsSync(path.join(at, f)));
    if (cs.length) {
      const csharpSyntax = (await import('./engines/project.mjs')).projectOf('unity').syntax;
      csharpSyntax(at, { files: cs, only: true }).problems.forEach((p) => say(`${p.file}:${p.line}: ${p.what}`));
    }
    if (own.some((f) => CS_SIM.test(f))) {
      const simPurity = (await import('./engines/editor.mjs')).editorOf('unity').statics.purity;
      simPurity(at, 'Assets/Sim', { relFn: (f) => slash(path.relative(at, f)) }).problems.forEach(say);
    }
  }
  return problems;
}

/** The changed TypeScript of Three.js games: it parses, and rules stay rules. */
async function threeChecks(dir, files) {
  const { projectOf } = await import('./engines/project.mjs');
  const three = projectOf('threejs');
  const problems = [];
  const tops = files.filter((f) => f.endsWith('.ts')).map((f) => /^(.*?)(?:src|tests)\//.exec(f)?.[1]);
  for (const top of new Set(tops.filter((p) => p !== undefined))) {
    if (!three.is(path.join(dir, top))) continue;
    const own = files.filter((f) => f.startsWith(top)).map((f) => f.slice(top.length));
    problems.push(...three.lint(path.join(dir, top), own).problems.map((p) => `${top}${p}`));
  }
  return problems;
}

function scriptChecks(dir, files, until) {
  const run = (args) => {
    const left = Math.min(STEP_MS, until - Date.now());
    const r = left > 0 ? spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: left })
      : { status: null };
    if (r.status === null) throw new Error(`node ${args.join(' ')} did not finish in time`);
    return r;
  };
  const said = (r) => `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).filter(Boolean);
  const problems = [];
  const js = files.filter((f) => /\.[cm]?js$/.test(f) && fs.existsSync(path.join(dir, f)));
  for (const f of js.length > MOST_JS ? [] : js) {
    const r = run(['--check', f]);
    const what = said(r).find((l) => /Error:/.test(l)) || 'it does not parse';
    if (r.status > 0) problems.push(`${f}: ${what} (${(said(r)[0] || '').split(/[\\/]/).pop()})`);
  }
  return problems;
}

export async function stopChecks({ root, lane = '' }) {
  const t0 = Date.now();
  const problems = [];
  let checked = 0;
  for (const dir of [...new Set([root, lane].filter(Boolean).map((d) => path.resolve(d)))].filter((d) => fs.existsSync(d))) {
    const files = changedFiles(dir);
    checked += files.length;
    if (files.some((f) => UNITY.test(f))) problems.push(...await unityChecks(dir, files));
    if (files.some((f) => f.endsWith('.ts'))) problems.push(...await threeChecks(dir, files));
    problems.push(...scriptChecks(dir, files, t0 + CHILDREN_MS));
  }
  return { problems, checked, ms: Date.now() - t0 };
}
