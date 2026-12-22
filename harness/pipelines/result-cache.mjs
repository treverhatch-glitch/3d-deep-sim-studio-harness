/**
 * harness/pipelines/result-cache.mjs — the result cache: a test group that passed is not run again while what it reads, the
 * engine version and the defines stay the same, on any train, restart or check after a landing. .studio/engine/<x>-results.json
 *   resultKey(...)            test | inputs hash | engine version | defines; a part that is not known is no key, and no hit
 *   playFromCache(o, sel)     a Play Mode selection without the filters that are green under their key now
 *   notePlayRun(o, run)       a Play Mode run's greens are kept; a red takes back the green of every filter it names
 *   postLand(a, env)          the check after a landing told only the filters that have no green, and postLanded its result
 *   engineKey(...)            the version and the defines for the rules parts' own keys (harness/engine-rules.mjs)
 * What a filter reads: selector.mjs playInputs. A green says which tests the quarantine left out of it, and answers only
 * while they are still left out. The daily full run asks nothing here. Off: studio/game.json outputs.resultCache false.
 */
import path from 'node:path';
import { readJson, withFileLock, writeJson } from '../fsafe.mjs';
import { emitEvent } from '../event.mjs';
import { engineFileOf, git, listCut, short8 } from '../helpers.mjs';
import { compileKeyNow, withVersionFile } from '../compile-reuse.mjs';
import { outputsOfConfig } from '../config-schemas/outputs.mjs';
import { activeQuarantine } from '../engine-quarantine.mjs';
import { playFocusConfig } from '../engine-rules.mjs';
import { engineRepo, engineTarget } from '../engine-tracks.mjs';
import { buildCompileKey } from '../restart-reuse.mjs';
import { laneConfig } from './lane-hardware/lifecycle.mjs';
import { filesAt, groupsAt, playInputs, playMapGap } from './selector.mjs';

export const resultsFile = engineFileOf('results.json');
const KEEP = 3000;
const settingsOf = (root) => outputsOfConfig(readJson(path.join(root, 'studio', 'game.json'), {}));

// ---------- the key and the store ----------

/** { ok, key } or { ok: false, error, missing, why }: the compile key's rule, with the inputs hash in the tree's place. */
export function resultKey({ inputsHash, test, engineVersion, defines } = {}) {
  const k = buildCompileKey({ treeSha: inputsHash, engineVersion, defines });
  const missing = [...(test ? [] : ['test']), ...(k.missing || []).map((m) => (m === 'tree' ? 'inputsHash' : m))];
  if (missing.length) return { ok: false, error: 'result_key_missing', missing, why: `the result key has no ${missing.join(', ')}` };
  return { ok: true, key: `${test}|${k.key}` };
}

/** { version, defines, missing, why } of the engine at a commit, as compile-reuse.mjs reads them for the compile key. */
const engineFacts = ({ root, engine, repo, tree, cfg = {} }) => compileKeyNow({ root, engine, repo, tree,
  cfg: withVersionFile(cfg, { engine, repo, ref: tree }) });

/** What engine-rules.mjs adds to rules.keyEnv, so a rules part's green is kept under them as well. {}: the version is not known. */
export function engineKey({ root, engine, repo, ref, cfg }) {
  if (!repo || !ref) return {};
  const f = engineFacts({ root, engine, repo, tree: ref, cfg });
  return f.missing.length ? {} : { 'engine version': f.version, 'engine defines': f.defines };
}

const readAll = (root, engine) => readJson(resultsFile(root, engine), null)?.results || {};
function change(root, engine, fn) {
  withFileLock('test-results', () => {
    const results = { ...readAll(root, engine) };
    fn(results);
    const keep = Object.entries(results).slice(-KEEP);
    writeJson(resultsFile(root, engine), { version: 1, results: Object.fromEntries(keep) });
  }, { dir: path.join(root, '.studio', 'locks') });
}

/** The green under a key, or null. leftOut: the tests the quarantine leaves out of the run now. */
export function greenAt(root, engine, key, leftOut = []) {
  const hit = readAll(root, engine)[key];
  return hit?.status === 'pass' && (hit.excluded || []).every((t) => leftOut.includes(t)) ? hit : null;
}

// ---------- Play Mode ----------

/** The tree the batch lands as: the lanes merged onto the target in their order. '' when git cannot merge them. */
export function batchTree(repo, target, lanes = []) {
  let tip = target;
  for (const l of lanes) {
    const m = git(repo, 'merge-tree', '--write-tree', '--no-messages', tip, l.head);
    const tree = m.status === 0 ? m.stdout.split('\n')[0].trim() : '';
    if (!tree) return '';
    const who = ['-c', 'user.name=studio', '-c', 'user.email=studio@localhost'];
    const c = git(repo, ...who, 'commit-tree', tree, '-p', tip, '-p', l.head, '-m', 'result cache');
    if (c.status !== 0) return '';
    tip = c.stdout.trim();
  }
  return tip;
}

const inForce = (root, engine) => activeQuarantine(root, engine).map((e) => e.test);

/**
 * The Play Mode filters of a commit and the key of each: { ok, keys: Map filter -> key, focus, gap } or { ok: false, why }.
 * gap: '' when the map holds every Play Mode test, else why a whole run must stay whole.
 */
function playKeys({ root, engine, repo, target, commit }) {
  if (!settingsOf(root).resultCache) return { ok: false, why: 'outputs.resultCache is false' };
  const files = commit ? filesAt(repo, commit) : null;
  if (!files) return { ok: false, why: 'the tree this run would test is not known' };
  const cfg = laneConfig(engineTarget(engine, { root })?.cfg || {}, { root, engine, repo, ref: target });
  const focus = playFocusConfig(cfg);
  if (!focus?.map.length) return { ok: false, why: `engines.${engine}.play.focus has no map` };
  const f = engineFacts({ root, engine, repo, tree: commit, cfg });
  const defines = f.missing.includes('defines') ? null : f.defines;
  const keys = new Map();
  for (const [filter, inputsHash] of playInputs({ root, engine, cfg, files, focus })) {
    const k = resultKey({ inputsHash, test: `play:${filter}`, engineVersion: f.version, defines });
    if (!k.ok) return { ok: false, why: `${k.why}${f.why ? ` (${f.why})` : ''}` };
    keys.set(filter, k.key);
  }
  return { ok: true, keys, focus, gap: () => playMapGap(groupsAt({ root, repo, ref: commit }), focus) };
}

/** Which of `filters` are green now: { kept: [{ filter, train }], left: [filter] }. */
function split({ root, engine, quarantine }, keys, filters) {
  const leftOut = quarantine || inForce(root, engine);
  const kept = [];
  const left = [];
  for (const filter of filters) {
    const hit = keys.has(filter) ? greenAt(root, engine, keys.get(filter), leftOut) : null;
    if (hit) kept.push({ filter, train: hit.train }); else left.push(filter);
  }
  return { kept, left };
}
const keptSay = (kept, all) => `${kept.length} of ${all} Play filter(s) not run again: nothing they read, nor the engine, changed since `
  + `their last green (${listCut(kept.map((k) => `${k.filter} by ${k.train}`), 4)})`;

/** A cache that cannot be read or written is said, and the tests run. */
function safely(o, what, fallback, fn) {
  try { return fn(); } catch (err) {
    (o.log || ((m) => process.stderr.write(`${m}\n`)))(`[result-cache] ${what}: ${err.message}: every selected test runs`);
    return fallback;
  }
}

/**
 * The selection of a land run without the filters that are green: { ...selection, filter, kept, why }, mode "skip" when all
 * are. keyed: every filter had its key, so this answer is the whole one and no older record is asked. o: { root, engine,
 * repo, target, lanes: [{ head }], quarantine, log }. Any other mode comes back as it is.
 */
export function playFromCache(o, selection) {
  if (selection?.mode !== 'focus' || !selection.filter) return selection;
  return safely(o, 'the greens could not be read', selection, () => {
    const p = playKeys({ ...o, commit: batchTree(o.repo, o.target, o.lanes) });
    if (!p.ok) { o.log?.(`[result-cache] nothing kept for Play: ${p.why}`); return selection; }
    const all = selection.filter.split(p.focus.join);
    const { kept, left } = split(o, p.keys, all);
    if (!kept.length) return { ...selection, keyed: true };
    const why = keptSay(kept, all.length);
    o.log?.(`[result-cache] ${why}`);
    emitEvent({ type: 'engine.result_cache', agent: `${o.engine}-train`, status: 'ok', msg: why.slice(0, 400),
      meta: { engine: o.engine, stage: 'play', kept, left } });
    return { ...selection, mode: left.length ? 'focus' : 'skip', filter: left.join(p.focus.join), why: `${selection.why}; ${why}`,
      keyed: true, kept: [...(selection.kept || []), ...kept.map((k) => k.filter)] };
  });
}

/** Is this failing test one of the filter's? A filter that is more than a name, and an unnamed red, takes every test. */
const names = (filter, test) => !/^[\w.]+$/.test(filter) || test === filter || test.startsWith(`${filter}.`);

/** Keeps what a Play Mode run said of `filters` (null: it ran them all). failures: the red tests by name, [] and red: not known. */
function keepRun(o, commit, { ok, filters, failures = [], seconds = 0 }) {
  const p = playKeys({ ...o, commit });
  if (!p.ok) return 0;
  const ran = filters || [...p.keys.keys()];
  const at = new Date(o.now || Date.now()).toISOString();
  const rec = { status: 'pass', at, train: String(o.train || ''), commit: short8(commit),
    excluded: o.quarantine || inForce(o.root, o.engine), seconds: Math.round(seconds / Math.max(1, ran.length)) };
  const mine = ran.filter((f) => p.keys.has(f) && (ok || !failures.length || failures.some((t) => names(f, t))));
  if (mine.length) {
    change(o.root, o.engine, (all) => {
      for (const f of mine) { delete all[p.keys.get(f)]; if (ok) all[p.keys.get(f)] = { ...rec, test: f }; }
    });
  }
  return ok ? mine.length : 0;
}

const playStage = (run) => (run?.stages || []).find((s) => /play/i.test(s?.name));
/**
 * After a land run (harness/train-restart.mjs notePlayGreen): { ok, filters } of its Play Mode stage are kept. run: { stages,
 * play: { mode, filter }, failures }. The number of greens kept.
 */
export function notePlayRun(o, run) {
  const stage = playStage(run);
  if (!stage || !o.train || !['focus', 'full'].includes(run.play?.mode)) return 0;
  return safely(o, 'the greens were not kept', 0, () => {
    const repo = o.repo || engineRepo(o.engine, { root: o.root });
    if (!repo) return 0;
    const focus = playFocusConfig(laneConfig(engineTarget(o.engine, { root: o.root })?.cfg || {}, { ...o, repo, ref: o.target }));
    const filters = run.play.mode === 'full' ? null : run.play.filter.split(focus?.join || ';');
    const ok = /^pass/i.test(stage.status || '');
    if (ok && run.full) return 0; // the daily full run may be one part of it: only its red is taken over
    return keepRun({ ...o, repo }, batchTree(repo, o.target, o.lanes),
      { ok, filters, failures: run.failures, seconds: Number(stage.seconds) || 0 });
  });
}

// ---------- the check after a landing ----------

/**
 * The environment of a check after a landing (harness/two-phase-post.mjs runPost), its Play Mode part told to run only the
 * groups without a green: "skip" when all have one. It stays whole when the map does not hold every Play Mode test, and in a
 * bisect's run by name. a: runPost's arguments.
 */
export async function postLand(a, env) {
  if (env.STUDIO_PLAY_MODE !== 'full' || a.named?.length) return env;
  const { playEnvOf } = await import('../unity-train.mjs');
  return safely(a, 'the greens could not be read', env, () => {
    const p = playKeys(a);
    const gap = p.ok ? p.gap() : p.why;
    if (gap) { a.log?.(`[result-cache] the Play tests after landing run whole: ${gap}`); return env; }
    const { kept, left } = split(a, p.keys, [...p.keys.keys()]);
    if (!kept.length) return env;
    a.log?.(`[result-cache] after landing: ${keptSay(kept, p.keys.size)}`);
    const play = { mode: left.length ? 'focus' : 'skip', filter: left.join(p.focus.join) };
    return { ...env, ...playEnvOf(play, a.engine, inForce(a.root, a.engine)) };
  });
}

/** The result of that check: r is the land run's, env what postLand gave it. Nothing is kept of a stage that says nothing. */
export function postLanded(a, env, r) {
  const stage = playStage(r);
  if (!stage || a.named?.length || !['focus', 'full'].includes(env.STUDIO_PLAY_MODE)) return 0;
  const filters = env.STUDIO_PLAY_MODE === 'full' ? null : String(env.STUDIO_PLAY_FILTER || '').split(';');
  return safely(a, 'the greens were not kept', 0, () => keepRun({ ...a, train: a.id }, a.commit,
    { ok: /^pass/i.test(stage.status || '') && r.status !== 'error', filters, failures: r.failures, seconds: Number(stage.seconds) || 0 }));
}
