#!/usr/bin/env node
/**
 * harness/lane-checks.mjs — the per-lane checks that run before the land run: first the built-in ones, for every lane and
 * with no setting (harness/pipelines/unity-validation/core.mjs), then the engine's own from studio/game.json.
 *   npm run engine -- lane-check [--engine <x>] --task <ID>   run them by hand on the lane's committed work
 * engines.<x>.preLand is one command for every lane. engines.<x>.laneChecks is a list of
 * { name, when: [regex], run, timeoutMin, required }: a check runs when a path the lane changed against the target
 * matches a "when" (no "when": every lane). Both run in one throwaway checkout of the lane's commit.
 * A required red refuses the lane (cause precheck); required:false is only reported; a command that cannot start or
 * times out defers the lane. A named check's result is kept per (check, command, lane commit).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runLimitedSync } from './run-limited.mjs';
import { mainRoot } from './worktree.mjs';
import { readJson, writeAtomic } from './fsafe.mjs';
import { engineTask } from './engine-tracks.mjs';
import { unityTrainSettings } from './unity-train.mjs';
import { taskBranch } from './unity-gate.mjs';
import { validateLane } from './pipelines/unity-validation/core.mjs';
import { flagOf, git, num, short8 as short, stdoutOf as out, sha1Hex } from './helpers.mjs';

const safe = (x) => String(x).replace(/[^A-Za-z0-9._-]/g, '_');
const KEEP_MAX = 300;
const told = new Set();

/** engines.<x>.laneChecks, checked: { checks, bad }. A bad regex or a check without "run" is named in bad and left out. */
export function laneChecksOf(cfg = {}) {
  const bad = [];
  const checks = [];
  (Array.isArray(cfg?.laneChecks) ? cfg.laneChecks : []).forEach((e, i) => {
    const name = typeof e?.name === 'string' && e.name.trim() ? e.name.trim() : `#${i + 1}`;
    const run = typeof e?.run === 'string' ? e.run.trim() : '';
    if (!run) { bad.push(`"${name}" has no "run" command`); return; }
    const when = [];
    for (const w of Array.isArray(e.when) ? e.when : e.when == null ? [] : [e.when]) {
      try { when.push(new RegExp(String(w))); } catch { bad.push(`"${name}" has "${w}" in "when", not a valid regular expression`); return; }
    }
    checks.push({ name, when, run, timeoutMin: Math.max(0.05, num(e.timeoutMin, 10)), required: e.required !== false });
  });
  return { checks, bad };
}

const keptFile = (root) => path.join(root, '.studio', 'engine', 'lane-checks.json');
const keyOf = (c, head) => `${c.name}|${sha1Hex(c.run, 8)}|${head}`;

/** The paths the lane changed against the target since the two diverged at base: { base, paths }; paths null when git cannot say. */
function laneDiff(repo, target, head) {
  const base = out(git(repo, 'merge-base', `refs/heads/${target}`, head));
  if (!base) return { base: '', paths: null };
  const r = git(repo, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', base, head, '--');
  return { base, paths: r.status === 0 ? String(r.stdout || '').split('\0').filter(Boolean) : null };
}

const tail8 = (r) => `${r.stdout || ''}${r.stderr || ''}`.replace(/\r\n?/g, '\n').trimEnd().split('\n').slice(-8).join('\n');
const indent = (t) => (t ? `:\n${t.split('\n').map((x) => `  ${x}`).join('\n')}` : '');

/**
 * Run the built-in checks (validateLane), then the engine's preLand and laneChecks, for one lane. s: { cfg, repo, target,
 * engine }; checkOnly: by hand, so the built-in checks leave no record.
 * { ok: true } | { ok: false, why, check, rerun } (a required red) | { error } (could not run: nobody is blamed).
 * report(message, meta) is told of a red that is not required.
 */
export function runLaneChecks(s, lane, o = {}) {
  const { root, id, env = process.env, log = () => {}, report = () => {}, rerun = null, checkOnly = false } = o;
  const pre = typeof s.cfg?.preLand === 'string' ? s.cfg.preLand.trim() : '';
  const { checks, bad } = laneChecksOf(s.cfg);
  for (const b of bad) if (!told.has(`${id}|${b}`)) { told.add(`${id}|${b}`); log(`[unity-train] ${id}: left out of engines.${s.engine || 'unity'}.laneChecks: ${b}`); }
  const { base, paths } = laneDiff(s.repo, s.target, lane.head);
  const scratch = path.join(root, '.studio', 'tmp', `lane-text-${safe(id)}-${safe(lane.task)}`);
  const v = validateLane({ repo: s.repo, target: s.target, head: lane.head, base, paths, task: lane.task, root, scratch },
    { by: `${s.engine || 'unity'}-train`, checkOnly });
  if (v.error) return { error: v.error };
  for (const w of v.warnings || []) log(`[unity-train] ${id}: built-in lane check of ${lane.task}: warning: ${w}`);
  if (!v.ok) return { ok: false, why: `the built-in lane check: ${v.why}`, check: 'built-in', rerun };
  if (!pre && !checks.length) return { ok: true, skipped: Boolean(v.skipped), ...(v.skipped ? { why: v.skipped } : {}) };
  const todo = checks.map((c) => ({ c, hit: c.when.length && paths ? paths.filter((p) => c.when.some((w) => w.test(p))) : paths || [] })).filter((x) => !x.c.when.length || !paths || x.hit.length);
  const list = [...(pre ? [{ c: { name: '', run: pre, timeoutMin: num(s.cfg.preLandTimeoutMin, 10), required: true }, hit: null }] : []), ...todo];
  if (!list.length) return { ok: true };
  const kept = readJson(keptFile(root)) || {};
  const tmp = path.join(root, '.studio', 'tmp');
  const dir = path.join(tmp, `preland-${safe(id)}-${safe(lane.task)}`);
  const cleanup = () => { git(s.repo, 'worktree', 'remove', '--force', dir); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} git(s.repo, 'worktree', 'prune'); };
  let made = false;
  const label = (c) => (c.name ? `lane check "${c.name}" (engines.${s.engine || 'unity'}.laneChecks)` : `pre-land check (engines.${s.engine || 'unity'}.preLand)`);
  try {
    for (const { c, hit } of list) {
      const key = c.name ? keyOf(c, lane.head) : null;
      let res = key ? kept[key] : null;
      if (res) log(`[unity-train] ${id}: ${label(c)} for ${lane.task} at ${short(lane.head)}: kept result (${res.status === 0 ? 'passed' : 'red'})`);
      else {
        if (!made) {
          fs.mkdirSync(tmp, { recursive: true });
          cleanup();
          const add = git(s.repo, 'worktree', 'add', '--detach', dir, lane.head);
          if (add.status !== 0) return { error: `could not check ${short(lane.head)} out for the pre-land check: ${String(add.stderr || '').trim().split('\n').pop()}` };
          made = true;
        }
        const pf = hit ? path.join(tmp, `lane-paths-${safe(id)}-${safe(lane.task)}-${safe(c.name)}.txt`) : null;
        if (pf) fs.writeFileSync(pf, `${hit.join('\n')}\n`);
        log(`[unity-train] ${id}: ${label(c)} for ${lane.task} (${lane.branch} at ${short(lane.head)}): ${c.run}`);
        const r = runLimitedSync(c.run, { cwd: dir, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeoutMs: c.timeoutMin * 60000, env: { ...env, STUDIO_LANE_COMMIT: lane.head, STUDIO_LANE_DIR: dir, STUDIO_ENGINE_REPO: s.repo, ...(pf ? { STUDIO_LANE_PATHS: pf } : {}) } });
        if (pf) try { fs.rmSync(pf, { force: true }); } catch {}
        if (r.error) return { error: `the ${c.name ? `lane check "${c.name}"` : 'pre-land command'} could not run: ${r.error.code || r.error.message}` };
        res = { status: r.status ?? 1, signal: r.signal || null, tail: tail8(r) };
        if (key) { kept[key] = { ...res, at: Date.now() }; }
      }
      if (res.status === 0) continue;
      const why = `the ${label(c)} exited ${res.status ?? res.signal ?? '?'}${indent(res.tail)}`;
      if (!c.required) { report(`${lane.task}: ${why.split('\n')[0]}; not required, so it lands`, { check: c.name, task: lane.task }); continue; }
      return { ok: false, why, check: c.name || null, ...(c.name && rerun ? { rerun } : {}) };
    }
    return { ok: true };
  } finally {
    if (made) cleanup();
    if (list.some((x) => x.c.name)) {
      const ents = Object.entries(kept).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, KEEP_MAX);
      try { writeAtomic(keptFile(root), `${JSON.stringify(Object.fromEntries(ents))}\n`); } catch { /* kept results only save time */ }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const flag = flagOf(process.argv.slice(2));
  const root = mainRoot();
  const task = flag('task');
  if (!task) { console.error('Say which task: npm run engine -- lane-check [--engine <x>] --task <ID>'); process.exit(2); }
  let engine = flag('engine');
  if (!engine) { try { engine = engineTask(task, { root })?.engine || null; } catch {} }
  engine = engine || 'unity';
  const s = unityTrainSettings(root, engine);
  if (!s || s.error) { console.error(`[lane-check] ${s?.message || `no ${engine} repo`}`); process.exit(2); }
  const laneDir = path.join(root, '.lanes', 'engine', String(task));
  let branch = fs.existsSync(laneDir) ? out(git(laneDir, 'rev-parse', '--abbrev-ref', 'HEAD')) : '';
  let head = branch ? out(git(laneDir, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')) : '';
  if (!head) { try { branch = taskBranch(task) || ''; } catch {} head = branch ? out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)) : ''; }
  if (!head) { console.error(`[lane-check] ${task} has no committed ${engine} work to check (no lane folder and no recorded branch).`); process.exit(2); }
  const notes = [];
  const r = runLaneChecks(s, { task, branch: branch || head, head }, { root, id: `by-hand-${task}`, checkOnly: true, log: (m) => console.log(m.replace(/^\[unity-train\] [^:]*: /, '[lane-check] ')), report: (m) => notes.push(m) });
  for (const n of notes) console.log(`[lane-check] RED (not required) ${n}`);
  if (r.error) { console.log(`[lane-check] DEFER ${r.error}`); process.exit(1); }
  if (r.skipped) { console.log(`[lane-check] SKIP ${engine}: ${r.why}; no laneChecks or preLand in studio/game.json engines.${engine}.`); process.exit(0); }
  console.log(r.ok ? `[lane-check] PASS ${task} at ${short(head)}` : `[lane-check] RED ${task}: ${r.why}`);
  process.exit(r.ok ? 0 : 1);
}
