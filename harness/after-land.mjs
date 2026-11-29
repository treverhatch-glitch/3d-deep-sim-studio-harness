#!/usr/bin/env node
/**
 * harness/after-land.mjs — pictures after an engine landing, and a preview without a train.
 * engines.<x>.afterLand: [{ name, when: [regex over landed paths], run: "<command: {build} {out} {train}>",
 * timeoutMin: 5, files: "<glob under {out}>", first: [file names to post first], compare: false }]. After a train lands,
 * a step whose `when` matches a landed path runs in a detached child (the train never waits), one run per engine at a
 * time, a newer landing replaces a waiting one. Output: .studio/engine/<x>-after-land/<name>/<train>/ (last 5 kept).
 * Then one post (the webhook landing posts use) with the task ids, titles and files. No editor slot is taken.
 * `task preview <ID> --files "<glob>"` posts files from the task's own lane copy. Nothing configured: nothing runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, pidAlive } from './fsafe.mjs';
import { globRe } from './merge-lane.mjs';
import { runLimitedSync } from './run-limited.mjs';
import { retryHung } from './hang.mjs';
import { runSample } from './run-cost.mjs';

const KEEP_RUNS = 5;
const SECRETS = ['STUDIO_REPORT_WEBHOOK', 'STUDIO_COMM_WEBHOOK'];
const dirOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-after-land`);
const fwd = (p) => String(p).split(path.sep).join('/');
const ev = (engine, type, status, msg, meta = {}) => { try { emitEvent({ type: `engine.afterland.${type}`, agent: `${engine}-after-land`, to: status === 'ok' ? undefined : 'producer', status, track: `engine:${engine}`, msg: msg.slice(0, 500), meta: { engine, ...meta } }); } catch { /* the step stands without its record */ } };
/** The run folders under base, newest first: [{ name, p, t }]. */
const runDirs = (base) => { try { return fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, p: path.join(base, e.name), t: fs.statSync(path.join(base, e.name)).mtimeMs })).sort((a, b) => b.t - a.t); } catch { return []; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify(v)}\n`); };

/** 3.00: the one line for a studio that still sets engines.<x>.shots (removed; an afterLand step does it), or ''. */
export const oldShotsLine = (cfg, engine) => (cfg?.shots !== undefined ? `engines.${engine}.shots is no longer read: write it as an afterLand step (docs/ENGINE-TRACKS.md, "Moving from shots"), then remove it from studio/game.json` : '');

/** The valid steps of engines.<x>.afterLand: [{ name, when: RegExp[], run, timeoutMin, files, first, compare }]. */
export function stepsOf(root, engine) {
  const list = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.afterLand;
  const re = (x) => { try { return new RegExp(x, 'i'); } catch { return null; } };
  return (Array.isArray(list) ? list : []).filter((s) => s && /^[A-Za-z0-9._-]+$/.test(String(s.name || '')) && typeof s.run === 'string' && s.run.trim()).map((s) => ({
    name: s.name, run: s.run, when: (Array.isArray(s.when) ? s.when : []).map(re).filter(Boolean),
    timeoutMin: Number(s.timeoutMin) > 0 ? Number(s.timeoutMin) : 5, files: typeof s.files === 'string' && s.files ? s.files : '*.png',
    first: (Array.isArray(s.first) ? s.first : []).map(String), compare: s.compare === true,
  }));
}

/** The newest build folder under engines.<x>.builds.dir (named by builds.pattern, default gate-*), or null. */
export function latestBuild(root, engine) {
  const b = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.builds;
  if (!b || typeof b.dir !== 'string' || !b.dir.trim()) return null;
  const dir = path.resolve(root, b.dir);
  const re = globRe(typeof b.pattern === 'string' && b.pattern ? b.pattern : 'gate-*');
  let best = null;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !re.test(e.name)) continue;
      const t = fs.statSync(path.join(dir, e.name)).mtimeMs;
      if (!best || t > best.t || (t === best.t && e.name > best.name)) best = { name: e.name, t };
    }
  } catch { return null; }
  return best ? path.join(dir, best.name) : null;
}

/** Files under dir whose path (forward slashes, relative to dir) matches the glob: [{ rel, abs }], sorted. */
export function globFiles(dir, glob, { limit = 20000 } = {}) {
  const re = globRe(fwd(glob).replace(/^\.\//, ''));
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
  const all = globFiles(out, step.files).map((f) => ({ name: path.basename(f.rel), path: f.abs }));
  const firsts = step.first.flatMap((n) => all.filter((f) => f.name === n));
  const rest = all.filter((f) => !firsts.includes(f));
  const withBefore = firsts.flatMap((f) => {
    const old = step.compare && prev ? path.join(prev, f.name) : null;
    return old && fs.existsSync(old) ? [f, { name: `before-${f.name}`, path: old }] : [f];
  });
  return [...withBefore, ...rest];
}

/** One step: build, command with its time limit, files, one post. Never throws. { status: done|failed|skipped, why }. */
export async function runStep({ root, engine, step, train, tasks = [], env = process.env, deps = {} }) {
  const meta = { step: step.name, train };
  try {
    const build = latestBuild(root, engine);
    if (!build) { ev(engine, 'skipped', 'warn', `After-land step ${step.name} (train ${train}) skipped: no build folder under engines.${engine}.builds.dir`, meta); return { status: 'skipped', why: 'no build' }; }
    const base = path.join(dirOf(root, engine), step.name);
    const out = path.join(base, train);
    const prev = runDirs(base).find((d) => d.name !== train)?.p || null;
    fs.mkdirSync(out, { recursive: true });
    const cmd = step.run.split('{build}').join(build).split('{out}').join(out).split('{train}').join(train);
    ev(engine, 'start', 'ok', `After-land step ${step.name} (train ${train}) started; its pictures go to ${fwd(out)}`, { ...meta, out: fwd(out) });
    const clean = { ...env };
    for (const k of SECRETS) delete clean[k];
    const fd = fs.openSync(path.join(out, 'after-land.log'), 'w');
    let r;
    // 3.10 (k): sampled, so a hung step is ended and run once more (harness/hang.mjs).
    try { r = retryHung(() => runLimitedSync(cmd, { sample: runSample(root, engine, 'after-land', { label: `${engine} afterLand ${step.name}` }), timeoutMs: Math.round(step.timeoutMin * 60000), cwd: root, env: clean, stdio: ['ignore', fd, fd] }), { root, engine, step: `afterLand ${step.name}`, train }); } finally { fs.closeSync(fd); }
    if (r.hungOut) { ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}) not run: the ${r.hungOut}. Its log: ${fwd(path.join(out, 'after-land.log'))}`, { ...meta, hung: true }); return { status: 'not-run', why: r.hungOut }; }
    const timedOut = r.error?.code === 'ETIMEDOUT';
    if (timedOut || r.status !== 0) {
      const why = timedOut ? `it ran over its ${step.timeoutMin} min limit and was ended` : r.error ? `it could not run: ${r.error.message}` : `it exited with ${r.status}`;
      ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}) failed: ${why}. Its log: ${fwd(path.join(out, 'after-land.log'))}`, { ...meta, timedOut });
      return { status: 'failed', why };
    }
    const files = pickFiles({ out, step, prev });
    for (const e of runDirs(base).slice(KEEP_RUNS)) fs.rmSync(e.p, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
    if (!files.length) { ev(engine, 'done', 'warn', `After-land step ${step.name} (train ${train}) ran but wrote no file matching ${step.files} in ${fwd(out)}`, { ...meta, files: 0 }); return { status: 'done', files: 0 }; }
    const hook = deps.hook !== undefined ? deps.hook : (await import('./communicator.mjs')).commWebhook(env, root);
    if (!hook?.url) { ev(engine, 'done', 'warn', `After-land step ${step.name} (train ${train}) made ${files.length} file(s) in ${fwd(out)}; nothing was posted: no webhook is set`, { ...meta, files: files.length, posted: false }); return { status: 'done', files: files.length, posted: false }; }
    const { postFiles } = await import('./report-post.mjs');
    const post = await postFiles(hook.url, { content: `${step.name}: landed in train ${train}\n${await titleLines(tasks, deps)}${step.compare && files.some((f) => f.name.startsWith('before-')) ? '\n(before-<name> is the same shot from the previous run)' : ''}`, files }, { root, deps: deps.post || {} });
    if (!post.ok) { ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}): the pictures were made (${fwd(out)}) but the post failed: ${post.why}`, { ...meta, files: files.length }); return { status: 'failed', why: post.why }; }
    ev(engine, 'done', 'ok', `After-land step ${step.name} (train ${train}) done: ${post.sent} file(s) posted${post.left ? `, ${post.left} left out` : ''}`, { ...meta, files: post.sent, left: post.left });
    return { status: 'done', files: post.sent, left: post.left, posted: true };
  } catch (e) {
    ev(engine, 'failed', 'warn', `After-land step ${step.name} (train ${train}) failed: ${e?.message || e}`, meta);
    return { status: 'failed', why: String(e?.message || e) };
  }
}

/** The runner: takes the waiting request, runs its steps, again while a newer one waits. */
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
    try { fs.rmSync(run, { force: true }); } catch { /* the next look finds a dead pid */ }
  }
}

/** One line for `train status`: the step running now, or ''. */
export function afterLandLine(root, engine) {
  const r = readJson(path.join(dirOf(root, engine), 'running.json'), null);
  return r?.pid && pidAlive(r.pid) ? `After-land step running: ${r.step} (train ${r.train}, since ${String(r.at).slice(11, 16)} UTC)` : '';
}

const changedPaths = (repo, from, to) => {
  const r = spawnSync('git', ['diff', '--name-only', '-z', from || `${to}^`, to], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return r.status === 0 ? String(r.stdout || '').split('\0').filter(Boolean) : [];
};

/**
 * Called by the train after a landing. Writes the request (a waiting one is replaced) and starts the runner detached
 * unless one is alive. Never throws. { started, queued, why }. deps (tests): { paths, spawn }.
 */
export function afterLandStart({ root, engine, train, tasks = [], from = null, to, repo, env = process.env, deps = {} }) {
  try {
    const steps = stepsOf(root, engine);
    if (!steps.length) return { why: 'none configured' };
    const paths = deps.paths || changedPaths(repo, from, to);
    const hit = steps.filter((s) => s.when.some((re) => paths.some((p) => re.test(p))));
    if (!hit.length) return { why: 'no landed path matches' };
    const dir = dirOf(root, engine);
    write(path.join(dir, 'pending.json'), { train, tasks, steps: hit.map((s) => s.name), at: new Date().toISOString() });
    const run = readJson(path.join(dir, 'running.json'), null);
    if (run?.pid && pidAlive(run.pid)) return { queued: true, why: `${run.step} is running; this waits` };
    const child = (deps.spawn || spawn)(process.execPath, [fileURLToPath(import.meta.url), 'run', '--engine', engine, '--root', root], { cwd: root, env: { ...env }, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref?.();
    write(path.join(dir, 'running.json'), { pid: child.pid, step: hit[0].name, train, at: new Date().toISOString() });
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
  const g = fwd(glob.trim());
  if (path.isAbsolute(glob) || /^[A-Za-z]:/.test(g) || g.split('/').includes('..')) return { ok: false, why: `${glob} is outside the lane copy (${fwd(laneDir)}): give a path under it` };
  const real = fs.realpathSync(laneDir);
  const files = globFiles(laneDir, g).filter((f) => { try { const r = fs.realpathSync(f.abs); return r === real || r.startsWith(real + path.sep); } catch { return false; } });
  if (!files.length) return { ok: false, why: `no file in ${fwd(laneDir)} matches ${glob}` };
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
