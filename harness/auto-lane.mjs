/**
 * harness/auto-lane.mjs — the lane a builder task gets when it is filed without one, so it never waits lane-less.
 * Sources, first that finds one wins: the paths (or, on an engine track, the file and class names) its title and text
 * name (harness/lane-infer.mjs, worked out by the caller); a test it names (Class.Method, or a test class), found with
 * `git grep` in the repository where its track's code lives (harness/lane-infer.mjs engineTree: the engine's own
 * repository at its target branch; the studio's checkout for web work); the folder of the system it names. It says
 * which source it used and warns when none does: such a task is parked from dispatch until it has a lane.
 * studio/game.json dispatch.autoLane: false keeps only the caller's own guess, worded as before.
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './event.mjs';
import { engineTree } from './lane-infer.mjs';
import { dispatchSwitches } from './dispatch-guard.mjs';
import { signal as emitSignal } from './signals.mjs';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{3,}$/;
const classLike = (s) => IDENT.test(s) && /^[A-Z_]/.test(s) && /[a-z]/.test(s);
/** A test class's usual endings; studio/game.json dispatch.testSuffixes replaces them. */
export const TEST_SUFFIXES = ['Test', 'Tests', 'Spec', 'Specs', 'Proof', 'Proofs'];

/**
 * The tests a text names: [{ cls, method }] (method null for a bare test class). A dotted name keeps its last two parts
 * (Namespace.Class.Method -> Class, Method); a bare word counts when it ends with a test suffix.
 */
export function testNamesIn(text, suffixes = TEST_SUFFIXES) {
  const out = [];
  const seen = new Set();
  const push = (cls, method) => { const k = `${cls}.${method || ''}`; if (!seen.has(k)) { seen.add(k); out.push({ cls, method }); } };
  for (const raw of String(text || '').split(/[\s"'`,;()[\]{}<>]+/)) {
    const tok = raw.replace(/[.:!?]+$/, '');
    if (!tok || tok.includes('/') || tok.includes('\\')) continue;
    const parts = tok.split('.');
    if (parts.length >= 2 && parts.every((p) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(p))) {
      const [cls, method] = parts.slice(-2);
      if (classLike(cls) && classLike(method)) push(cls, method);
      continue;
    }
    if (classLike(tok) && suffixes.some((s) => tok.endsWith(s) && tok.length > s.length)) push(tok, null);
  }
  return out;
}

const grepCache = new Map();
/** Files at `ref` in `repo` that hold every word (git grep -w, fixed strings). [] when git finds none; null on an error. */
export function grepFiles(repo, ref, words, { run = spawnSync } = {}) {
  const key = `${repo}\0${ref}\0${words.join('\0')}`;
  if (grepCache.has(key)) return grepCache.get(key);
  const args = ['-c', 'core.quotePath=false', 'grep', '-l', '-w', '-F', '--all-match', ...words.flatMap((w) => ['-e', w]), ref, '--'];
  const r = run('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  if (r.status !== 0 && r.status !== 1) {
    process.stderr.write(`[auto-lane] git grep in ${repo} failed: ${String(r.stderr || r.error?.message || '').trim().slice(0, 200)}\n`);
    return null;
  }
  const files = String(r.stdout || '').split(/\r?\n/).filter(Boolean).map((l) => (l.startsWith(`${ref}:`) ? l.slice(ref.length + 1) : l));
  grepCache.set(key, files);
  return files;
}

const stem = (f) => path.posix.basename(f).split('.')[0].toLowerCase();

/** A named test's file: { lane, from: [name], why } or { lane: null, why }. repoRef: { repo, ref }. */
export function laneFromTest(text, repoRef, { suffixes, run } = {}) {
  const names = testNamesIn(text, suffixes);
  if (!names.length) return { lane: null, why: 'it names no test' };
  if (!repoRef?.repo) return { lane: null, why: 'its track has no repository to search' };
  const misses = [];
  for (const n of names) {
    const label = n.method ? `${n.cls}.${n.method}` : n.cls;
    const hits = grepFiles(repoRef.repo, repoRef.ref, n.method ? [n.method, n.cls] : [n.cls], { run });
    if (hits === null) { misses.push(`${label}: the search failed`); continue; }
    const own = hits.filter((f) => stem(f) === n.cls.toLowerCase());
    const pick = hits.length === 1 ? hits : own.length === 1 ? own : null;
    if (pick) return { lane: pick[0], from: [label], why: `${label} is in ${pick[0]}` };
    const some = hits.slice(0, 3).join(', ');
    misses.push(hits.length ? `${label}: ${hits.length} files name it (${some})` : `${label}: no file at ${repoRef.ref} names it`);
  }
  return { lane: null, why: misses.join('; ') };
}

/** The folder of a system the text names ("the Kerb system"): { lane, from } or { lane: null, why }. dirs: () => [folder]. */
export function laneFromSystem(text, dirs = () => []) {
  const words = new Set();
  for (const m of String(text || '').matchAll(/\b([A-Za-z][\w-]{2,})\s+system\b/gi)) words.add(m[1].toLowerCase());
  for (const m of String(text || '').matchAll(/\bsystem\s+([A-Z][\w-]{2,})/g)) words.add(m[1].toLowerCase());
  for (const w of ['the', 'this', 'that', 'new', 'whole']) words.delete(w);
  if (!words.size) return { lane: null, why: 'it names no system' };
  const hits = dirs().filter((d) => words.has(path.posix.basename(d).toLowerCase()));
  if (hits.length === 1) return { lane: hits[0], from: [path.posix.basename(hits[0])] };
  const some = hits.slice(0, 3).join(', ');
  const none = `no folder is named ${[...words].join(' or ')}`;
  return { lane: null, why: hits.length ? `the system's name fits ${hits.length} folders (${some})` : none };
}

/** Where a track's code lives: { repo, ref, dirs() }. An engine's own repository (engineTree), else the studio's checkout. */
export function trackRepo(engine, root = REPO_ROOT, { tree = engineTree, run = spawnSync } = {}) {
  const t = engine ? tree(engine, { root }) : null;
  if (t) return { repo: t.repo, ref: t.ref, dirs: () => [...t.dirs.keys()].filter(Boolean) };
  const r = run('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  const repo = String(r.stdout).trim();
  const opts = { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 };
  const dirs = () => String(run('git', ['ls-tree', '-r', '-d', '--name-only', 'HEAD'], opts).stdout || '').split(/\r?\n/).filter(Boolean);
  return { repo, ref: 'HEAD', dirs };
}

/**
 * The extra sources in order (test, then system): { lane, source, why }. inf: the caller's guess ({ lane, from }), taken
 * first as source 'path'. deps: { repoOf(engine, root), cfg, suffixes, run }.
 */
export function resolveTaskLane({ text = '', engine = null, root = REPO_ROOT, inf = null, deps = {} } = {}) {
  if (inf?.lane) return { lane: inf.lane, source: 'path', why: `${(inf.from || []).join(', ')} named in its text` };
  const repo = (deps.repoOf || trackRepo)(engine, root);
  const t = laneFromTest(text, repo, { suffixes: deps.suffixes, run: deps.run });
  if (t.lane) return { lane: t.lane, source: 'test', why: t.why };
  const s = laneFromSystem(text, repo ? repo.dirs : () => []);
  if (s.lane) return { lane: s.lane, source: 'system', why: `the ${s.from[0]} system's folder` };
  return { lane: null, source: 'unresolved', why: [inf?.why, `test: ${t.why}`, `system: ${s.why}`].filter(Boolean).join('; ') };
}

let pending = null;
/**
 * For `task add` with no --lane: sets flags.lane from the sources above and says which one on stderr, or warns that the
 * task will be parked. inf/eng: lane-infer's guesses already made by the caller. Returns the resolution, or null.
 */
export function autoLaneAtAdd({ text = '', engine = null, root = REPO_ROOT, flags = {}, inf = null, eng = null, deps = {} } = {}) {
  const sw = deps.cfg || dispatchSwitches(root);
  const log = deps.log || ((m) => process.stderr.write(`${m}\n`));
  if (!sw.autoLane) {
    const out = deps.out || console.log;
    if (!inf?.lane && eng) out(`--lane not given and none guessed: ${eng.why}. Set one: npm run task -- lane <ID> <folder> --by <you>.`);
    return null;
  }
  const r = resolveTaskLane({ text, engine, root, inf: inf?.lane ? inf : eng?.why ? { lane: null, why: eng.why } : null, deps });
  if (r.lane) {
    if (r.source !== 'path') {
      flags.lane = r.lane;
      log(`lane: ${r.lane} (source: ${r.source}: ${r.why}); change it with npm run task -- lane <ID> <folder> --by <you>.`);
    }
    pending = { lane: r.lane, source: r.source, signal: deps.signal };
  } else {
    const fix = 'npm run task -- lane <ID> <folder> --by <you>';
    if (eng) (deps.out || console.log)(`--lane not given and none guessed: ${eng.why}. Set one: ${fix}.`);
    log(`WARNING: no lane for this builder task (${r.why}). It is parked from dispatch until it has one${eng ? '' : `: ${fix}`}.`);
    pending = null;
  }
  return r;
}

/** After the task is queued: one auto_lane_resolved signal for the lane autoLaneAtAdd set. created: addTask's result. */
export function reportAutoLane(created) {
  const p = pending;
  pending = null;
  if (!p || !created?.id || created.duplicate || created.error) return null;
  const meta = { task: created.id, lane: p.lane, source: p.source };
  const msg = `${created.id} works in ${p.lane} (from its ${p.source})`;
  return (p.signal || emitSignal)('auto_lane_resolved', meta, { task: created.id, msg });
}
