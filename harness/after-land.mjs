#!/usr/bin/env node
/**
 * harness/after-land.mjs — pictures after an engine landing, and a preview without a train.
 * engines.<x>.afterLand: [{ name, when: [regex over landed paths], run: "<command: {build} {out} {train}>",
 * timeoutMin: 5, files: "<glob under {out}>", first: [file names to post first], compare: false }]. After a train lands,
 * a step whose `when` matches a landed path runs in a detached child (the train never waits), one run per engine at a
 * time, a newer landing replaces a waiting one. Output: .studio/engine/<x>-after-land/<name>/<train>/ (last 5 kept).
 * Then one post (the webhook landing posts use) with the task ids, titles and files. No editor slot is taken.
 * 3.10: also results (a file the step writes), judge (a second command), alert, budgets, historyKeep: harness/land-results.mjs.
 * 3.20: judge may instead be { tool, rubric, ... }: the built-in picture judge (harness/land-judge.mjs).
 * `task preview <ID> --files "<glob>"` posts files from the task's own lane copy.
 * After the steps, with no setting, the child runs harness/pipelines/visual-qa when a landing changed a picture or a sound.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, pidAlive } from './fsafe.mjs';
import { slash, engineFileOf } from './helpers.mjs';
import { globRe } from './merge-lane.mjs';
import { runLimitedSync } from './run-limited.mjs';
import { SECRETS, fill } from './studio-cmd.mjs';
import { appendHistory, findDrops, postLines, readHistory, readResults, resultLine } from './land-results.mjs';
import { judgePictures, judgeSpec } from './land-judge.mjs';
import { retryHung } from './hang.mjs';
import { runSample } from './run-cost.mjs';
import { outcomeOf } from './build-marks.mjs';
import { visualRequest } from './pipelines/visual-qa/request.mjs';

const KEEP_RUNS = 5;
/** The visual pipeline's folder beside the steps' own; a configured step cannot have this name. */
const VISUAL_DIR = '+visual-qa';
const dirOf = engineFileOf('after-land');
const ev = (engine, type, status, msg, meta = {}) => { try { emitEvent({ type: `engine.afterland.${type}`, agent: `${engine}-after-land`, to: status === 'ok' ? undefined : 'producer', status, track: `engine:${engine}`, msg: msg.slice(0, 500), meta: { engine, ...meta } }); } catch { /* the step stands without its record */ } };
/** The run folders under base, newest first: [{ name, p, t }]. */
const runDirs = (base) => { try { return fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, p: path.join(base, e.name), t: fs.statSync(path.join(base, e.name)).mtimeMs })).sort((a, b) => b.t - a.t); } catch { return []; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify(v)}\n`); };

/** 3.00: the one line for a studio that still sets engines.<x>.shots (removed; an afterLand step does it), or ''. */
export const oldShotsLine = (cfg, engine) => (cfg?.shots !== undefined ? `engines.${engine}.shots is no longer read: write it as an afterLand step (docs/ENGINE-TRACKS.md, "Moving from shots"), then remove it from studio/game.json` : '');

/** `files`: a glob or a list of globs under {out}; default the pictures. */
const globsOf = (v) => { const l = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x); return l.length ? l : ['*.png']; };
/** The results file name under {out}: `results`, else results.json when a judge is set, else '' (none). Never outside {out}. */
const resultsName = (s) => { const n = typeof s.results === 'string' && s.results.trim() ? s.results.trim() : ((typeof s.judge === 'string' && s.judge.trim()) || judgeSpec(s.judge) ? 'results.json' : ''); return n && !path.isAbsolute(n) && !/^[A-Za-z]:/.test(n) && !slash(n).split('/').includes('..') ? n : ''; };

/** The valid steps of engines.<x>.afterLand: [{ name, when, run, timeoutMin, files: [glob], first, compare, results, judge, ... }]. */
export function stepsOf(root, engine) {
  const list = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.afterLand;
  const re = (x) => { try { return new RegExp(x, 'i'); } catch { return null; } };
  return (Array.isArray(list) ? list : []).filter((s) => s && /^[A-Za-z0-9._-]+$/.test(String(s.name || '')) && typeof s.run === 'string' && s.run.trim()).map((s) => ({
    name: s.name, run: s.run, when: (Array.isArray(s.when) ? s.when : []).map(re).filter(Boolean),
    timeoutMin: Number(s.timeoutMin) > 0 ? Number(s.timeoutMin) : 5, files: globsOf(s.files),
    first: (Array.isArray(s.first) ? s.first : []).map(String), compare: s.compare === true,
    judge: typeof s.judge === 'string' && s.judge.trim() ? s.judge : judgeSpec(s.judge) || '', judgeTimeoutMin: Number(s.judgeTimeoutMin) > 0 ? Number(s.judgeTimeoutMin) : 5,
    results: resultsName(s), historyKeep: Number(s.historyKeep) >= 1 ? Math.floor(Number(s.historyKeep)) : 200,
    // 3.20 (j): the built-in judge with no alert set alerts on a fall of more than 2 (of 10) or a newly named regression.
    alert: !s.alert && judgeSpec(s.judge) ? { scoreDrop: 2, newArtefacts: true, assertFail: false }
      : { scoreDrop: Number(s.alert?.scoreDrop) > 0 ? Number(s.alert.scoreDrop) : 0, newArtefacts: s.alert?.newArtefacts === true, assertFail: s.alert?.assertFail === true },
    budgets: s.budgets && typeof s.budgets === 'object' && !Array.isArray(s.budgets) ? s.budgets : {},
  }));
}

/** The newest passing (or unmarked) build folder under engines.<x>.builds.dir; skips outcome !== 'pass'. */
export function latestBuild(root, engine) {
  const b = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.builds;
  if (!b || typeof b.dir !== 'string' || !b.dir.trim()) return null;
  const dir = path.resolve(root, b.dir);
  const re = globRe(typeof b.pattern === 'string' && b.pattern ? b.pattern : 'gate-*');
  let best = null;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !re.test(e.name)) continue;
      const full = path.join(dir, e.name);
      const mark = outcomeOf(full);
      if (mark && mark !== 'pass') continue;
      const t = fs.statSync(full).mtimeMs;
      if (!best || t > best.t || (t === best.t && e.name > best.name)) best = { name: e.name, t };
    }
  } catch { return null; }
  return best ? path.join(dir, best.name) : null;
}

/** Diagnostic reason why latestBuild() returned null (missing builds.dir, nonexistent folder, or only failed/crashed builds). */
export function latestBuildReason(root, engine) {
  const b = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.builds;
  if (!b || typeof b.dir !== 'string' || !b.dir.trim()) {
    return { code: 'builds_dir_unset', detail: `no build folder: engines.${engine}.builds.dir is not set in studio/game.json` };
  }
  const dir = path.resolve(root, b.dir);
  if (!fs.existsSync(dir)) {
    return { code: 'builds_dir_missing', detail: `no build folder under engines.${engine}.builds.dir (${slash(b.dir)} does not exist)` };
  }
  const re = globRe(typeof b.pattern === 'string' && b.pattern ? b.pattern : 'gate-*');
  let failed = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !re.test(e.name)) continue;
      const mark = outcomeOf(path.join(dir, e.name));
      if (mark && mark !== 'pass') failed += 1;
    }
  } catch { /* reported below */ }
  if (failed > 0) {
    return { code: 'no_passing_build', detail: `no build folder under engines.${engine}.builds.dir (${failed} failed/crashed build(s) skipped)` };
  }
  return { code: 'no_matching_build', detail: `no build folder under engines.${engine}.builds.dir` };
}

/** Files under dir whose path (forward slashes, relative to dir) matches the glob: [{ rel, abs }], sorted. */
export function globFiles(dir, glob, { limit = 20000 } = {}) {
  const re = globRe(slash(glob).replace(/^\.\//, ''));
  const out = [];
  const walk = (d, pre) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= limit || e.name === '.git' || e.name === 'node_modules') continue;
      if (e.isDirectory()) walk(path.join(d, e.name), `${pre}${e.name}/`);
      else if (e.isFile() && re.test(`${pre}${e.name}`)) out.push({ rel: `${pre}${e.name}`, abs: path.join(d, e.name) });
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

const titleLines = async (tasks, deps) => {
  let titles = deps.titles;
  if (!titles) {
    titles = {};
    try { const q = (await import('./task.mjs')).parseNextQueue(); for (const t of [...q.inProgress, ...q.backlog, ...q.done]) titles[t.id] = t.title; } catch { /* ids alone */ }
  }
  const line = (t) => `- ${t}${titles[t] ? ` ${String(titles[t]).replace(/\[ref:[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90)}` : ''}`;
  return [...tasks.slice(0, 8).map(line), ...(tasks.length > 8 ? [`and ${tasks.length - 8} more`] : [])].join('\n');
};

/** Files to post, `first` names first; with compare, the previous run's same-named first file follows each as "before-<name>". */
function pickFiles({ out, step, prev }) {
  const seen = new Set();
  const all = step.files.flatMap((g) => globFiles(out, g)).filter((f) => !seen.has(f.abs) && seen.add(f.abs)).map((f) => ({ name: path.basename(f.rel), path: f.abs }));
  const firsts = step.first.flatMap((n) => all.filter((f) => f.name === n));
  const rest = all.filter((f) => !firsts.includes(f));
  const withBefore = firsts.flatMap((f) => {
    const old = step.compare && prev ? path.join(prev, f.name) : null;
    return old && fs.existsSync(old) ? [f, { name: `before-${f.name}`, path: old }] : [f];
  });
  return [...withBefore, ...rest];
}

/** Run a studio command with a time limit, its output in out/<logName>. '' when it succeeded, else why not. */
function execLogged({ cmd, min, out, logName, root, env, hang = null }) {
  const clean = { ...env };
  for (const k of SECRETS) delete clean[k];
  const fd = fs.openSync(path.join(out, logName), 'w');
  let r;
  const once = (sample) => runLimitedSync(cmd, { ...(sample ? { sample } : {}), timeoutMs: Math.round(min * 60000), cwd: root, env: clean, stdio: ['ignore', fd, fd] });
  // 3.10 (k): the step's own command is sampled, so a hung one is ended and run once more (harness/hang.mjs).
  try { r = hang ? retryHung(() => once(runSample(root, hang.engine, 'after-land', { label: `${hang.engine} ${hang.step}` })), { root, ...hang }) : once(null); } finally { fs.closeSync(fd); }
  if (r.hungOut) return `hung: ${r.hungOut}`;
  if (r.error?.code === 'ETIMEDOUT') return `it ran over its ${min} min limit and was ended`;
  return r.error ? `it could not run: ${r.error.message}` : r.status !== 0 ? `it exited with ${r.status}` : '';
}

/** One alert for a landing that dropped: the notice road and an engine.afterland.drop event. Never throws. */
async function raiseDrop({ root, engine, step, train, tasks, drops, deps, files }) {
  try {
    const at = files.findIndex((f) => f.name.startsWith('before-'));
    const pair = step.compare && at > 0 ? ` Before: ${slash(files[at].path)} After: ${slash(files[at - 1].path)}.` : '';
    const text = `After-land step ${step.name} (train ${train}, landed ${tasks.length ? tasks.join(', ') : 'no task named'}): ${drops.join('; ')}.${pair} The landing stands; nothing was rolled back.`;
    (deps.queueNotice || (await import('./comm-notice.mjs')).queueNotice)({ key: `afterland:${engine}:${step.name}:${train}`, kind: 'afterland', text, root });
    ev(engine, 'drop', 'warn', text, { step: step.name, train, tasks, drops });
  } catch { /* the step stands without its alert */ }
}

/** One step: build, command with its time limit, judge, results, files, one post. Never throws. { status: done|failed|skipped, why }. */
export async function runStep({ root, engine, step, train, tasks = [], env = process.env, deps = {} }) {
  const meta = { step: step.name, train };
  try {
    const build = latestBuild(root, engine);
    if (!build) {
      const why = latestBuildReason(root, engine);
      ev(engine, 'skipped', 'warn', `After-land step ${step.name} (train ${train}) skipped: ${why.detail}`, { ...meta, reason: why.code });
      return { status: 'skipped', why: why.detail, reason: why.code };
    }
    const base = path.join(dirOf(root, engine), step.name);
    const out = path.join(base, train);
    const prev = runDirs(base).find((d) => d.name !== train)?.p || null;
    fs.mkdirSync(out, { recursive: true });
    const resFile = step.results ? path.join(out, step.results) : '';
    const vars = { build, out, train, prev: prev || '', results: resFile };
    ev(engine, 'start', 'ok', `After-land step ${step.name} (train ${train}) started; its pictures go to ${slash(out)}`, { ...meta, out: slash(out) });
    const why = execLogged({ cmd: fill(step.run, vars), min: step.timeoutMin, out, logName: 'after-land.log', root, env, hang: { engine, step: `afterLand ${step.name}`, train } });
    if (why.startsWith('hung: ')) { ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}) not run: the ${why.slice(6)}. Its log: ${slash(path.join(out, 'after-land.log'))}`, { ...meta, hung: true }); return { status: 'not-run', why: why.slice(6) }; }
    if (why) {
      ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}) failed: ${why}. Its log: ${slash(path.join(out, 'after-land.log'))}`, { ...meta, timedOut: /ran over/.test(why) });
      return { status: 'failed', why };
    }
    const notes = [];
    if (step.judge && typeof step.judge === 'object') {
      const j = await judgePictures({ root, engine, step, out, prev, resFile, globFiles, env, deps: deps.judge || {} });
      if (j.notJudged.length) {
        const list = j.notJudged.slice(0, 6).map((x) => `${x.view} (${x.why})`).join('; ');
        notes.push(`Not judged: ${list}${j.notJudged.length > 6 ? ` and ${j.notJudged.length - 6} more` : ''}.`);
        ev(engine, 'judge', 'warn', `After-land step ${step.name} (train ${train}): ${j.notJudged.length} view(s) not judged: ${list}. No score is recorded for them`, { ...meta, judge: true, judged: j.judged, calls: j.calls, notJudged: j.notJudged.length });
      }
    } else if (step.judge) {
      const jw = execLogged({ cmd: fill(step.judge, vars), min: step.judgeTimeoutMin, out, logName: 'judge.log', root, env });
      if (jw) { notes.push(`The judge did not answer: ${jw}.`); ev(engine, 'judge', 'warn', `After-land step ${step.name} (train ${train}): the judge did not answer: ${jw}. Its log: ${slash(path.join(out, 'judge.log'))}. The pictures are still posted`, { ...meta, judge: true }); }
    }
    const res = resFile ? readResults(resFile) : { none: true };
    let lines = [];
    let drops = [];
    if (res.bad) { notes.push(`The results file ${step.results} could not be read: ${res.bad}.`); ev(engine, 'results', 'warn', `After-land step ${step.name} (train ${train}): results unreadable: ${res.bad} (${slash(resFile)})`, { ...meta, results: false }); }
    if (res.ok) {
      const old = readHistory(root, engine, step.name).at(-1) || null;
      const cur = { train, tasks, at: new Date().toISOString(), ...res.data };
      lines = postLines(cur, old);
      drops = findDrops({ prev: old, cur, alert: step.alert, budgets: step.budgets });
      appendHistory(root, engine, step.name, cur, step.historyKeep);
      ev(engine, 'results', 'ok', `After-land step ${step.name} (train ${train}) results: ${resultLine(cur, old) || 'none'}`, { ...meta, drops: drops.length });
    }
    const files = pickFiles({ out, step, prev });
    for (const e of runDirs(base).slice(KEEP_RUNS)) fs.rmSync(e.p, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
    if (drops.length) await raiseDrop({ root, engine, step, train, tasks, drops, deps, files });
    const extra = [...lines, ...notes];
    if (!files.length && !extra.length) { ev(engine, 'done', 'warn', `After-land step ${step.name} (train ${train}) ran but wrote no file matching ${step.files.join(', ')} in ${slash(out)}`, { ...meta, files: 0 }); return { status: 'done', files: 0 }; }
    const hook = deps.hook !== undefined ? deps.hook : (await import('./communicator.mjs')).commWebhook(env, root);
    if (!hook?.url) { ev(engine, 'done', 'warn', `After-land step ${step.name} (train ${train}) made ${files.length} file(s) in ${slash(out)}; nothing was posted: no webhook is set`, { ...meta, files: files.length, posted: false }); return { status: 'done', files: files.length, posted: false, results: res.ok ? true : res.bad ? false : undefined }; }
    const { postFiles } = await import('./report-post.mjs');
    const head = `${step.name}: landed in train ${train}\n${await titleLines(tasks, deps)}${step.compare && files.some((f) => f.name.startsWith('before-')) ? '\n(before-<name> is the same shot from the previous run)' : ''}`;
    const post = await postFiles(hook.url, { content: `${head}${extra.length ? `\n${extra.join('\n')}` : ''}`, files }, { root, deps: deps.post || {} });
    if (!post.ok) { ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}): the pictures were made (${slash(out)}) but the post failed: ${post.why}`, { ...meta, files: files.length }); return { status: 'failed', why: post.why }; }
    ev(engine, 'done', 'ok', `After-land step ${step.name} (train ${train}) done: ${post.sent} file(s) posted${post.left ? `, ${post.left} left out` : ''}`, { ...meta, files: post.sent, left: post.left });
    return { status: 'done', files: post.sent, left: post.left, posted: true, results: res.ok ? true : res.bad ? false : undefined };
  } catch (e) {
    ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}) failed: ${e?.message || e}`, meta);
    return { status: 'failed', why: String(e?.message || e) };
  }
}

/** The results file the picture judge of a step wrote for this train, or null: the visual pipeline reads its verdict. */
function judgedIn({ root, engine, steps, train }) {
  const files = steps.filter((s) => s.judge && s.results).map((s) => path.join(dirOf(root, engine), s.name, train, s.results));
  return files.find((f) => fs.existsSync(f)) || null;
}

/** The runner: takes the waiting request, runs its steps, then the visual pipeline, again while a newer one waits. */
export async function runPending({ root, engine, env = process.env, deps = {} }) {
  const dir = dirOf(root, engine);
  const pend = path.join(dir, 'pending.json');
  const run = path.join(dir, 'running.json');
  const take = () => { const p = readJson(pend, null); try { fs.rmSync(pend, { force: true }); } catch { /* read once */ } return p; };
  for (let p = take(); p; p = take()) {
    const all = stepsOf(root, engine);
    for (const name of p.steps || []) {
      const step = all.find((s) => s.name === name);
      if (!step) continue;
      write(run, { pid: process.pid, step: name, train: p.train, at: new Date().toISOString() });
      await runStep({ root, engine, step, train: p.train, tasks: p.tasks || [], env, deps });
    }
    if (p.visual) {
      write(run, { pid: process.pid, step: VISUAL_DIR, train: p.train, at: new Date().toISOString() });
      const base = path.join(dir, VISUAL_DIR);
      const { runVisual } = await import('./pipelines/visual-qa/core.mjs');
      const judgeResults = judgedIn({ root, engine, steps: all, train: p.train });
      await runVisual(p.visual, { root, engine, train: p.train, out: path.join(base, p.train), judgeResults, deps: deps.visual });
      for (const e of runDirs(base).slice(KEEP_RUNS)) fs.rmSync(e.p, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
    }
    try { fs.rmSync(run, { force: true }); } catch { /* the next look finds a dead pid */ }
  }
}

/** For `train status`: the step running now, then each step's last result in a few words. '' when there is neither. */
export function afterLandLine(root, engine) {
  const r = readJson(path.join(dirOf(root, engine), 'running.json'), null);
  const lines = r?.pid && pidAlive(r.pid) ? [`After-land step running: ${r.step} (train ${r.train}, since ${String(r.at).slice(11, 16)} UTC)`] : [];
  for (const st of stepsOf(root, engine)) {
    const h = readHistory(root, engine, st.name);
    const line = h.length ? resultLine(h.at(-1), h.at(-2)) : '';
    if (line) lines.push(`After-land ${st.name}, last result (train ${h.at(-1).train}): ${line}`);
  }
  return lines.join('\n');
}

const changedPaths = (repo, from, to) => {
  const r = spawnSync('git', ['diff', '--name-only', '-z', from || `${to}^`, to], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return r.status === 0 ? String(r.stdout || '').split('\0').filter(Boolean) : [];
};

/**
 * Called by the train after a landing. Writes the request (a waiting one is replaced) and starts the runner detached
 * unless one is alive. Never throws. { started, queued, why }. verdict 'red': the landing's post-land check is red; lanes:
 * its lane records, for the bless of golden frames. deps (tests): { paths, spawn }.
 */
export function afterLandStart(a) {
  const { root, engine, train, tasks = [], lanes = null, verdict = null, from = null, to, repo, env = process.env, deps = {} } = a;
  try {
    const steps = stepsOf(root, engine);
    const paths = deps.paths || changedPaths(repo, from, to);
    const hit = steps.filter((s) => s.when.some((re) => paths.some((p) => re.test(p))));
    const dir = dirOf(root, engine);
    const old = readJson(path.join(dir, 'pending.json'), null) || {};
    const visual = visualRequest({ root, engine, repo, to, paths, hit: hit.length > 0, tasks, lanes, verdict, waiting: old.visual });
    if (!hit.length && (!visual || visual === old.visual)) return { why: steps.length ? 'no landed path matches' : 'none configured' };
    // A landing that hits no step itself keeps the steps of the one it replaces.
    const due = hit.length ? hit.map((s) => s.name) : old.steps || [];
    const all = hit.length ? tasks : [...new Set([...(old.tasks || []), ...tasks])];
    const names = [...due, ...(visual ? [VISUAL_DIR] : [])];
    write(path.join(dir, 'pending.json'), { train, tasks: all, steps: due, visual: visual || undefined, at: new Date().toISOString() });
    const run = readJson(path.join(dir, 'running.json'), null);
    if (run?.pid && pidAlive(run.pid)) return { queued: true, why: `${run.step} is running; this waits` };
    const child = (deps.spawn || spawn)(process.execPath, [fileURLToPath(import.meta.url), 'run', '--engine', engine, '--root', root], { cwd: root, env: { ...env }, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref?.();
    write(path.join(dir, 'running.json'), { pid: child.pid, step: names[0], train, at: new Date().toISOString() });
    return { started: true };
  } catch (e) {
    return { why: String(e?.message || e) };
  }
}

/**
 * `task preview`: post up to 10 files matching `glob` inside `laneDir` with the task's id, title and note.
 * { ok, why, sent, left }. Never posts a path outside laneDir.
 */
export async function previewFiles({ root, id, title = '', glob, note = '', laneDir, env = process.env, deps = {} }) {
  if (!id || typeof glob !== 'string' || !glob.trim()) return { ok: false, why: 'Usage: npm run task -- preview <ID> --files "<glob>" [--note "..."]' };
  if (!laneDir || !fs.existsSync(laneDir)) return { ok: false, why: `${id} has no lane copy to preview from` };
  const g = slash(glob.trim());
  if (path.isAbsolute(glob) || /^[A-Za-z]:/.test(g) || g.split('/').includes('..')) return { ok: false, why: `${glob} is outside the lane copy (${slash(laneDir)}): give a path under it` };
  const real = fs.realpathSync(laneDir);
  const files = globFiles(laneDir, g).filter((f) => { try { const r = fs.realpathSync(f.abs); return r === real || r.startsWith(real + path.sep); } catch { return false; } });
  if (!files.length) return { ok: false, why: `no file in ${slash(laneDir)} matches ${glob}` };
  const hook = deps.hook !== undefined ? deps.hook : (await import('./communicator.mjs')).commWebhook(env, root);
  if (!hook?.url) return { ok: false, why: 'no webhook is set (STUDIO_COMM_WEBHOOK or STUDIO_REPORT_WEBHOOK, in the environment or .env)' };
  const { postFiles } = await import('./report-post.mjs');
  const post = await postFiles(hook.url, { content: `Preview of ${id}${title ? `: ${title}` : ''}${note ? `\n${note}` : ''}`, files: files.map((f) => ({ name: path.basename(f.rel), path: f.abs })) }, { root, deps: deps.post || {} });
  try { emitEvent({ type: 'task.preview', agent: process.env.STUDIO_LOCK_OWNER || 'agent', task: id, status: post.ok ? 'ok' : 'warn', msg: post.ok ? `${id}: previewed ${post.sent} file(s)${post.left ? `, ${post.left} left out` : ''}` : `${id}: the preview was not posted: ${post.why}`, meta: { files: post.sent, left: post.left, ok: post.ok } }); } catch { /* the post stands */ }
  return post.ok ? { ok: true, sent: post.sent, left: post.left } : { ok: false, why: post.why };
}

async function main(argv) {
  const engine = argv.includes('--engine') ? argv[argv.indexOf('--engine') + 1] : '';
  if (argv.includes('--help')) { console.log('Usage: node harness/after-land.mjs run --engine <name> [--root <dir>]'); return 0; }
  if (argv[0] !== 'run' || !engine) { console.error('Usage: node harness/after-land.mjs run --engine <name> [--root <dir>]   (the train starts this; it runs the waiting after-land steps)'); return 2; }
  await runPending({ root: argv.includes('--root') ? path.resolve(argv[argv.indexOf('--root') + 1]) : REPO_ROOT, engine });
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => import('./exit-drain.mjs').then((m) => m.exitWhenDrained(code)));
}
