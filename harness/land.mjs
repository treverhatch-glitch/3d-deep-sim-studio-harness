#!/usr/bin/env node
/**
 * harness/land.mjs — the land script every game gets: it merges the lanes in a worktree of its own, proves the merged
 * commit, and only then moves the target branch. A game writes none of its own; engines.<engine>.land names this file.
 *   node harness/land.mjs <engine> <branch> [<branch> ...]     cwd: the studio
 * Stages, in order, each on the merged commit: merge, static (text checks), sim (the rules), validators (the code compiles),
 * edit (quick tests), play (tests in the running game), build (engines.<engine>.landBuild; unset: none), land.
 * A lane may not take a judge away (harness/land-kept.mjs), and a changed golden.json is listed under "review" for a person.
 * Exit: 0 landed (or a probe is green), 1 red, 2 a merge conflict, 3 the machine is busy, 4 it could not run.
 * The worktree, .studio/land/<engine>, is kept with the engine's caches: the next land starts warm.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { readJson } from './fsafe.mjs';
import { git, slash } from './helpers.mjs';
import { takeLock } from './holder-lock.mjs';
import { recordCounts } from './land-kept.mjs';
import { STAGES } from './land-stages.mjs';
import { plan, settle } from './land-warm.mjs';
import { mainRoot } from './main-root.mjs';
import { gameEngine } from './engines/contract.mjs';
import { editorOf } from './engines/editor.mjs';
import { projectEngines, projectOf } from './engines/project.mjs';

const WHO = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local', '-c', 'merge.ff=true', '-c', 'core.longpaths=true'];
const EXIT = Object.freeze({ landed: 0, red: 1, conflict: 2, refused: 3, error: 4 });
const SAID = Object.freeze({ red: 'RED', conflict: 'CONFLICT', refused: 'REFUSED', error: 'ERROR' });
class Stop extends Error {
  constructor(kind, why) {
    super(why);
    this.kind = kind;
  }
}

const out = (r) => String(r.stdout || '').trim();
const saidBy = (r, lines = 1) =>
  String(r.stderr || r.stdout || '')
    .trim()
    .split('\n')
    .slice(0, lines)
    .join(' ');
const must = (dir, ...args) => {
  const r = git(dir, ...args);
  if (r.status !== 0) throw new Stop('error', `git ${args.filter((a) => !/^-c$|=/.test(a))[0]}: ${saidBy(r)}`);
  return out(r);
};

/** Where the project is: { repo, project } (project relative to the repo's top, '' when it is the top). */
export function projectAt(root, engine, cfg) {
  const named = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
  const game = named.game || named.cartridge || '';
  const folder = [cfg.folder, cfg.cwd, game && `engine/${game}`]
    .filter((d) => typeof d === 'string' && d.trim())
    .map((d) => path.resolve(root, d))
    .find((d) => projectOf(engine).is(d));
  if (!folder)
    throw new Stop(
      'error',
      `no ${projectOf(engine).label} project: set engines.${engine}.folder in studio/game.json (looked in engine/${game || '<game>'})`,
    );
  const repo = must(folder, 'rev-parse', '--show-toplevel');
  // git's own answer: on Windows git spells a folder out that the caller may have by its short name (RUNNER~1).
  return { repo, project: must(folder, 'rev-parse', '--show-prefix').replace(/\/$/, '') };
}

/** The land's own worktree, at `commit`, with nothing left of an earlier run but the folders the engine keeps for speed. */
function gateTree(root, engine, repo, commit) {
  const dir = path.join(root, '.studio', 'land', engine);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    git(repo, 'worktree', 'prune');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    must(repo, '-c', 'core.longpaths=true', 'worktree', 'add', '--detach', '--force', dir, commit);
  }
  git(dir, 'merge', '--abort');
  must(dir, 'checkout', '-q', '-f', '--detach', commit);
  must(dir, 'reset', '-q', '--hard', commit);
  must(dir, 'clean', '-fdq', ...projectOf(engine).kept.flatMap((d) => ['-e', d]));
  return dir;
}

function mergeAll(dir, branches) {
  for (const b of branches) {
    const r = git(dir, ...WHO, 'merge', '--no-ff', '--no-edit', '-m', `land ${b}`, /^[0-9a-f]{40}$/.test(b) ? b : `refs/heads/${b}`);
    if (r.status === 0) continue;
    const files = out(git(dir, 'diff', '--name-only', '--diff-filter=U'))
      .split('\n')
      .filter(Boolean);
    git(dir, 'merge', '--abort');
    if (files.length) throw new Stop('conflict', `${b} conflicts in ${files.slice(0, 8).join(', ')}`);
    throw new Stop('error', `${b} could not be merged: ${saidBy(r)}`);
  }
}

/** Moves the target from `from` to `to`, also in a checkout that has it open. Someone else's move in between is refused. */
function advance(repo, target, from, to) {
  if (must(repo, 'rev-parse', `refs/heads/${target}`) !== from) throw new Stop('error', `${target} moved while this land ran: land again`);
  const trees = out(git(repo, 'worktree', 'list', '--porcelain')).split('\n\n');
  const open = trees.find((t) => t.split('\n').includes(`branch refs/heads/${target}`));
  if (!open) {
    must(repo, 'update-ref', `refs/heads/${target}`, to, from);
    return;
  }
  const dir = open.split('\n')[0].replace(/^worktree /, '');
  const r = git(dir, ...WHO, 'merge', '--ff-only', '-q', to);
  if (r.status !== 0) {
    throw new Stop('error', `${target} is checked out in ${dir} and could not move there: ${saidBy(r, 3)}`);
  }
}

/** Does this studio's land command run this file? Then the land runs the C# validators, on the commit that lands. */
export const landsHere = (cfg) => /harness[/\\]land\.mjs/.test(`${cfg?.land || ''} ${cfg?.landMany || ''}`);

/** One land at a time a studio: two would share the worktree and its editor lock. */
function locked(root, engine, fn) {
  const file = path.join(root, '.studio', 'land', `${engine}.lock`);
  const lock = takeLock(file, { what: 'land' });
  if (lock.busy) throw new Stop('refused', `another land runs (pid ${lock.busy.pid || '?'})`);
  try {
    return fn();
  } finally {
    lock.release();
  }
}

/** The stages of a run. A probe asks whether the target itself is green: it builds nothing. */
export const stagesFor = ({ probe = false, build = '' } = {}) => [
  'static',
  'sim',
  'holdout',
  'validators',
  'edit',
  'play',
  ...(build && !probe ? ['build'] : []),
];

function settingsOf(root, engine) {
  const cfg = readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.[engine] || {};
  if (!cfg.target) throw new Stop('error', `engines.${engine}.target is not set in studio/game.json: the branch to land on`);
  return cfg;
}

/** Is an editor open for this land's stages? Off, or the day's cold control: then none may be. */
function openEditor(at, probe) {
  const { root, engine, cfg, env, log, dir } = at;
  if (cfg.landWarm !== true || !editorOf(engine).warm) return false;
  const p = probe ? { warm: false, why: 'cold: a look at the target alone' } : plan(root, engine, cfg);
  if (!p.warm) {
    log(`[land] ${p.why}`);
    editorOf(engine).warm.close({ root, env });
    at.cold = !probe;
    return false;
  }
  const r = editorOf(engine).warm.open({ dir, root, env });
  log(r.ok ? `[land] ${p.why}` : `[land] the editor did not open (${r.why}): this land is cold`);
  at.cold = !r.ok;
  return r.ok;
}

function run({ root, engine, branches, env, log, stages }) {
  const cfg = settingsOf(root, engine);
  const probe = env.STUDIO_LAND_PROBE === '1';
  const { repo, project } = projectAt(root, engine, cfg);
  const tip = must(repo, 'rev-parse', '--verify', `refs/heads/${cfg.target}^{commit}`);
  const dir = gateTree(root, engine, repo, tip);
  const report = { stages: {}, failures: [], target: cfg.target, base: tip };
  const stage = (name, fn) => {
    const t0 = Date.now();
    let r;
    try {
      r = fn();
    } catch (e) {
      if (e instanceof Stop) throw e;
      r = { ok: false, why: `${name} crashed: ${e.message}` };
    }
    const seconds = Math.round((Date.now() - t0) / 1000);
    const status = r.skipped ? 'skip' : r.ok ? 'pass' : r.kind || 'red';
    report.stages[name] = {
      status,
      seconds,
      ...(r.total ? { total: r.total } : {}),
      ...(r.output ? { output: r.output } : {}),
      ...(r.why ? { why: r.why } : {}),
    };
    log(`[land-stage] ${name} ${status} ${seconds}`);
    if (r.why) log(`[land] ${name}: ${r.why}`);
    if (!r.ok && !r.skipped) {
      report.failures.push(...(r.failures || []));
      throw new Stop(r.kind || 'red', `${name}: ${r.why || 'red'}`);
    }
  };
  try {
    if (!probe) mergeAll(dir, branches);
    const head = must(dir, 'rev-parse', 'HEAD');
    report.commit = head;
    if (!probe && head === tip)
      throw new Stop('error', `nothing to land: ${cfg.target} already has every commit of ${branches.join(', ')}`);
    const at = {
      root,
      engine,
      cfg,
      env,
      log,
      tree: dir,
      dir: path.join(dir, project),
      quarantine: env.STUDIO_UNITY_QUARANTINE_FILTER || '',
      project,
      base: tip,
      head,
      target: cfg.target,
      counts: {},
      review: [],
    };
    report.review = at.review;
    at.warm = openEditor(at, probe);
    for (const name of stagesFor({ probe, build: cfg.landBuild || '' })) stage(name, () => stages[name](at));
    for (const x of at.review) log(`[land-review] a person should look at this: ${x}`);
    if (probe) return report;
    const wrote = must(dir, 'status', '--porcelain', '--untracked-files=no');
    if (wrote) log(`[land] note: the editor changed tracked files; the commit that was tested lands as it is:\n${wrote}`);
    advance(repo, cfg.target, tip, head);
    recordCounts(at, at.counts);
    if (cfg.landWarm === true && at.cold) settle(root, engine, { cold: true });
    report.stages.land = { status: 'pass', seconds: 0 };
    log(`[land] ${cfg.target} is ${head.slice(0, 10)}: ${branches.join(', ')}`);
    return report;
  } catch (e) {
    e.report = report;
    throw e;
  }
}

/**
 * What the validators say of `commits` merged onto the target, in the land's worktree; nothing lands. For the lane checks
 * of a game with a land script of its own (unity-validation's "editor" stage), whose script nobody can ask to run them.
 * { ran, results, why, kind }: kind is "conflict", "refused" or "error" when they did not run.
 */
export function validateMerged({ root = mainRoot(), engine, commits, env = process.env, batch = editorOf(engine).validators }) {
  try {
    return locked(root, engine, () => {
      const cfg = settingsOf(root, engine);
      const { repo, project } = projectAt(root, engine, cfg);
      const dir = gateTree(root, engine, repo, must(repo, 'rev-parse', '--verify', `refs/heads/${cfg.target}^{commit}`));
      mergeAll(dir, commits);
      const r = batch({ dir: path.join(dir, project), root, engine, env });
      return r.ran ? r : { ...r, kind: /did not start|busy/.test(r.why) ? 'refused' : 'error' };
    });
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return { ran: false, results: [], why: e.message, kind: e.kind };
  }
}

export function land({
  root = mainRoot(),
  engine = gameEngine(root),
  branches = [],
  env = process.env,
  log = console.log,
  stages = STAGES,
} = {}) {
  let report = { stages: {}, failures: [] };
  let result;
  try {
    if (env.STUDIO_LAND_PROBE !== '1' && !branches.length) throw new Stop('error', 'no branch to land');
    const bad = branches.find((b) => !/^[A-Za-z0-9][\w./-]*$/.test(b) || b.includes('..'));
    if (bad) throw new Stop('error', `"${bad}" is not a branch name`);
    report = locked(root, engine, () => run({ root, engine, branches, env, log, stages }));
    result = { code: EXIT.landed, why: '' };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    report = e.report || report;
    result = { code: EXIT[e.kind], why: e.message };
    log(`[land] ${SAID[e.kind]} ${e.message}`);
  }
  if (env.STUDIO_LAND_RESULT) {
    fs.mkdirSync(path.dirname(path.resolve(env.STUDIO_LAND_RESULT)), { recursive: true });
    fs.writeFileSync(env.STUDIO_LAND_RESULT, `${JSON.stringify({ ...report, ok: result.code === 0, why: result.why }, null, 1)}\n`);
  }
  return { ...result, report };
}

if (isMain(import.meta.url)) {
  const [engine, ...branches] = process.argv.slice(2);
  if (!Object.hasOwn(projectEngines(), engine || '')) {
    console.error(`Usage: node harness/land.mjs ${Object.keys(projectEngines()).join('|')} <branch> [<branch> ...]`);
    process.exitCode = 4;
  } else process.exitCode = land({ engine, branches }).code;
}
