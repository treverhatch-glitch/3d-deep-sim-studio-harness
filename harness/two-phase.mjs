#!/usr/bin/env node
/**
 * harness/two-phase.mjs — two-phase landing for an engine train: land fast, verify after (docs/TWO-PHASE-LANDING.md).
 * engines.<x>.twoPhase { on, preLandPlay: "selected"|"none"|"full", maxUnverified, revert: "auto"|"propose", postPlay }.
 * On (twoPhase.on true; the studio templates set it), the revert is automatic and checked before it lands, and Play's
 * remainder and the build run after the landing (owner, 2026-12-13). A land script that does not honour
 * STUDIO_LAND_ONLY=pre-land defers nothing, so nothing is recorded and the train is the one-phase train.
 * The pre-land gate (preLandStep): the playthrough (engines.<x>.preLand.playthrough, about 2 minutes, first), then compile,
 * rules and the batch's own tests; a lane the playthrough convicts is handed back before any long stage.
 *
 * On: the train tells a landing run STUDIO_LAND_ONLY=pre-land. A land script that honours it commits the merge once its
 * pre-land stages are green and prints "[post-land] deferred build" (and "deferred play-rest" when it left Play's remainder
 * for later). The landing is recorded here as unverified, with each lane's prefix commit. Before the next batch, when
 * maxUnverified landings wait or the queue is empty, the train runs the deferred stages on the target's tip
 * (STUDIO_LAND_ONLY=post-land with STUDIO_LAND_PROBE=1: lands nothing; the script prints "[post-land] green|red").
 * Red: the prefix commits are bisected (each run on one prefix, the guilty lane is the first red prefix after a green one),
 * the guilty lane's change is reverted on the target with a revert commit (never a reset), and its task is reopened with
 * the failing tests named. revert "propose": the revert commit waits on a ref and trains hold until a person applies it.
 * State: .studio/engine/<x>-post-land.json.
 *   node harness/two-phase.mjs status [--engine unity] [--json]
 *   node harness/two-phase.mjs clear  [--engine unity] --by <name> [--all] [--why "..."]
 *   node harness/two-phase.mjs apply  [--engine unity] --by <name>      (apply a proposed revert)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { git, stdoutOf as out, short8 as short } from './helpers.mjs';

export const PRE_LAND_PLAY = ['selected', 'none', 'full'];
export const REVERT_MODES = ['auto', 'propose'];
export const POST_PLAY = ['none', 'rest'];
const BOT = { GIT_AUTHOR_NAME: 'launcher', GIT_AUTHOR_EMAIL: 'launcher@studio.local', GIT_COMMITTER_NAME: 'launcher', GIT_COMMITTER_EMAIL: 'launcher@studio.local' };
const HISTORY_KEEP = 30;

/** engines.<x>.twoPhase, checked: { on, preLandPlay, maxUnverified, revert, postPlay, notes }. Anything but on: true is off. */
export function twoPhaseOf(cfg = {}) {
  const t = cfg && typeof cfg.twoPhase === 'object' && cfg.twoPhase && !Array.isArray(cfg.twoPhase) ? cfg.twoPhase : null;
  const notes = [];
  const pick = (k, list, d, bad = d) => {
    if (t?.[k] === undefined) return d;
    if (list.includes(t[k])) return t[k];
    notes.push(`twoPhase.${k} ${JSON.stringify(t[k]).slice(0, 40)} is not one of ${list.join(', ')}: ${bad} is used`);
    return bad;
  };
  let maxUnverified = 1;
  if (t?.maxUnverified !== undefined) {
    const n = Number(t.maxUnverified);
    if (Number.isInteger(n) && n >= 1 && n <= 10) maxUnverified = n;
    else notes.push(`twoPhase.maxUnverified ${JSON.stringify(t.maxUnverified).slice(0, 40)} is not a whole number from 1 to 10: 1 is used`);
  }
  // Defaults (owner, 2026-12-13): one unverified landing (a bound, never a switch), the revert automatic and checked before
  // it lands, Play's remainder and the build after the landing. "propose" and postPlay "none" are still a studio's to set.
  return { on: t?.on === true, preLandPlay: pick('preLandPlay', PRE_LAND_PLAY, 'selected'), maxUnverified, revert: pick('revert', REVERT_MODES, 'auto'), postPlay: pick('postPlay', POST_PLAY, 'rest'), notes };
}

// ---- the pre-land gate ----

export const PRE_LAND_STAGES = ['playthrough', 'compile', 'rules', 'own-tests'];
const PLAYTHROUGH_MIN = 2;

/** engines.<x>.preLand.playthrough, checked: { command, minutes, fail, noVerdict } or null when no command is set. noVerdict: exit codes that judge nobody. */
export function playthroughOf(cfg = {}) {
  const p = cfg?.preLand?.playthrough;
  const command = typeof p?.command === 'string' ? p.command.trim() : '';
  if (!command) return null;
  return { command, minutes: Number(p.minutes) > 0 ? Number(p.minutes) : PLAYTHROUGH_MIN, fail: typeof p.fail === 'string' ? p.fail : '', noVerdict: (Array.isArray(p.noVerdict) ? p.noVerdict : []).map(Number).filter(Number.isInteger) };
}

/**
 * The next step of the pre-land gate. done: [{ stage, status: pass|red, redLanes?, each? }] in the order they ran; lanes:
 * the batch's task ids. { stage } (run it next) | { step: 'land' } | { step: 'eject', lanes, byName: true } (the lanes a
 * red stage names; one lane alone is its own red) | { step: 'each', of } (a red playthrough of several lanes that names
 * none: run it on each lane alone and ask again with each: true) | { step: 'red', of } (the land run's own red).
 * No stage after a red one: a broken lane leaves before the long stages.
 */
export function preLandStep({ cfg = {}, done = [], lanes = [] } = {}) {
  const red = done.find((d) => d?.status === 'red');
  if (red) {
    const named = [...new Set((Array.isArray(red.redLanes) ? red.redLanes : []).filter((t) => !lanes.length || lanes.includes(t)))];
    const out = named.length ? named : lanes.length === 1 ? lanes.slice() : [];
    if (out.length) return { step: 'eject', lanes: out, byName: true, of: red.stage };
    if (red.stage !== 'playthrough') return { step: 'red', of: red.stage };
    // Red together, green each alone: no lane is convicted by the playthrough, and the land run judges the batch.
    return red.each ? { step: 'land', why: 'the playthrough is red only with the lanes together' } : { step: 'each', of: 'playthrough' };
  }
  const passed = new Set(done.filter((d) => d?.status === 'pass').map((d) => d.stage));
  const next = PRE_LAND_STAGES.find((x) => !passed.has(x) && (x !== 'playthrough' || playthroughOf(cfg)));
  return next ? { stage: next } : { step: 'land' };
}

/** The lanes a playthrough's output names as broken ("[playthrough] lane <task>" lines) and its failed checks ("[playthrough] FAIL <name>", or the command's own `fail` regex, group 1). */
export function playthroughSays(text = '', { fail = '' } = {}) {
  const t = String(text || '');
  const lanes = [...t.matchAll(/^\[playthrough\][ \t]+lane[ \t]+(\S+)/gm)].map((m) => m[1]);
  let re = null;
  try { re = fail ? new RegExp(fail, 'gm') : null; } catch { re = null; }
  const names = [...t.matchAll(/^\[playthrough\][ \t]+FAIL[ \t]+(.+?)[ \t]*$/gm), ...(re ? t.matchAll(re) : [])].map((m) => String(m[1] || '').trim()).filter(Boolean);
  return { lanes: [...new Set(lanes)], failures: [...new Set(names)].slice(0, 20) };
}

/**
 * Run the pre-land playthrough of `branch` (the batch as it would land, or one lane on the target). The command is the
 * studio's (engines.<x>.preLand.playthrough.command; {branch}, {target}, {folder}, and {dir}: a checkout of the merged
 * commit the caller made); it is told STUDIO_LAND_ONLY=playthrough, STUDIO_LAND_PROBE=1 (it lands nothing) and the
 * batch's task ids (run.lanes in the STUDIO_ENGINE_TUNE JSON), and answers by its exit code: 0 green, a code in noVerdict "could not judge", any other red. Cut at its
 * minutes: no verdict. { status: pass|red|none|timeout|error, failures, redLanes, seconds, why }.
 */
export function runPlaythrough({ cfg = {}, branch, target = '', folder = '', dir = '', cwd, lanes = [], env = process.env, run }) {
  const pt = playthroughOf(cfg);
  if (!pt) return { status: 'none', failures: [], redLanes: [], seconds: 0, why: 'no preLand.playthrough command is set' };
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch || ''))) return { status: 'error', failures: [], redLanes: [], seconds: 0, why: `"${String(branch).slice(0, 80)}" is not a plain branch name` };
  const cmd = pt.command.replaceAll('{branch}', branch).replaceAll('{target}', target).replaceAll('{folder}', folder).replaceAll('{dir}', dir);
  const t0 = Date.now();
  let r;
  try { r = run(cmd, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeoutMs: pt.minutes * 60000, env: { ...env, STUDIO_LAND_ONLY: 'playthrough', STUDIO_LAND_PROBE: '1', STUDIO_ENGINE_TUNE: JSON.stringify({ run: { lanes } }) } }); } catch (e) { r = { error: e }; }
  const seconds = Math.round((Date.now() - t0) / 1000);
  const text = `${r.stdout || ''}${r.stderr || ''}`.replace(/\r\n?/g, '\n');
  if (r.error?.code === 'ETIMEDOUT' || r.timedOut) return { status: 'timeout', failures: [], redLanes: [], seconds, why: `cut at its ${pt.minutes} min (preLand.playthrough.minutes)` };
  if (r.error) return { status: 'error', failures: [], redLanes: [], seconds, why: String(r.error.code || r.error.message).slice(0, 200) };
  if (r.status === 0) return { status: 'pass', failures: [], redLanes: [], seconds, why: '' };
  if (pt.noVerdict.includes(Number(r.status))) return { status: 'none', failures: [], redLanes: [], seconds, why: `it could not judge (exit ${r.status}): ${text.trimEnd().split('\n').pop() || ''}`.slice(0, 300) };
  const said = playthroughSays(text, pt);
  return { status: 'red', failures: said.failures, redLanes: said.lanes, seconds, why: text.trimEnd().split('\n').slice(-6).join('\n').slice(0, 600) || `exit ${r.status ?? r.signal ?? '?'}` };
}

// ---- state ----

export const stateFile = (root, engine = 'unity') => path.join(root, '.studio', 'engine', `${engine}-post-land.json`);
export function readState(root, engine = 'unity') {
  const j = readJson(stateFile(root, engine)) || {};
  return {
    entries: Array.isArray(j.entries) ? j.entries : [],
    hold: j.hold && typeof j.hold === 'object' ? j.hold : null,
    verify: j.verify && typeof j.verify === 'object' ? j.verify : null,
    pending: j.pending && typeof j.pending === 'object' ? j.pending : null,
    playRestAck: j.playRestAck === true,
    history: Array.isArray(j.history) ? j.history : [],
  };
}
const saveState = (root, engine, st) => writeJson(stateFile(root, engine), { ...st, history: (st.history || []).slice(-HISTORY_KEEP) });
const remember = (st, x) => { st.history = [...(st.history || []), { at: new Date().toISOString(), ...x }].slice(-HISTORY_KEEP); };

/** The landed lanes not yet verified, oldest first: [{ ...lane, train }]. */
export const unverifiedLanes = (st) => (st?.entries || []).flatMap((e) => (e.lanes || []).map((l) => ({ ...l, train: e.train })));

// ---- what a land script says ----

/** The stages a pre-land run left for after the landing: "[post-land] deferred <build|play-rest ...>" lines, or postLand.deferred in its report. */
export function deferredOf(text = '', report = null) {
  const d = new Set();
  for (const m of String(text || '').matchAll(/^\[post-land\][ \t]+deferred\b(.*)$/gm)) {
    const rest = m[1].toLowerCase();
    if (/\bbuild\b/.test(rest)) d.add('build');
    if (/\bplay(-rest)?\b/.test(rest)) d.add('play-rest');
    if (!/\b(build|play)/.test(rest)) d.add('build');
  }
  for (const x of Array.isArray(report?.postLand?.deferred) ? report.postLand.deferred : []) if (['build', 'play-rest'].includes(x)) d.add(x);
  return [...d].sort();
}

/**
 * A post-land run's verdict: "[post-land] green|red" (the last such line), or postLand.status in its report (which wins).
 * { status: green|red|none, failures, redStages, why }. A report for another commit than the one asked is no verdict.
 */
export function verdictOf(text = '', report = null, commit = '') {
  const rp = report?.postLand && typeof report.postLand === 'object' ? report.postLand : null;
  const line = [...String(text || '').matchAll(/^\[post-land\][ \t]+(green|red)\b/gm)].map((m) => m[1]).at(-1) || '';
  const c = String(rp?.commit || '');
  if (c && commit && !c.startsWith(commit) && !commit.startsWith(c)) return { status: 'none', failures: [], redStages: [], why: `the post-land record is for ${short(c)}, not ${short(commit)}` };
  const status = rp && ['green', 'red'].includes(rp.status) ? rp.status : line || 'none';
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
  return { status, failures: list(rp?.failures), redStages: list(rp?.redStages).map((x) => x.toLowerCase()), why: status === 'none' ? 'no "[post-land] green" or "[post-land] red" line and no postLand.status in its report' : '' };
}

// ---- git: prefixes and the revert ----

const isAnc = (repo, a, b) => git(repo, 'merge-base', '--is-ancestor', a, b).status === 0;
const headOf = (repo, branch) => out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`));
const treeOf = (repo, c) => out(git(repo, 'rev-parse', '--verify', '--quiet', `${c}^{tree}`));

/**
 * The commits one landing made of its lanes: the landed merge (the newest first-parent merge in from..to whose second
 * parent holds every lane) and, per lane in order, `prefix` (the target with lanes 0..k) and `before` (with lanes 0..k-1).
 * The train's chain (unity-train.mjs chainOnTarget) builds exactly these. { merge, prefixes | null }.
 */
export function chainPrefixes(repo, { from, to, lanes = [] }) {
  const fp = out(git(repo, 'rev-list', '--first-parent', '--parents', `${from}..${to}`)).split('\n').filter(Boolean).map((l) => l.split(' '));
  const m = fp.find(([, , p2]) => p2 && lanes.every((l) => isAnc(repo, l.head, p2)));
  const head = m ? m[2] : to;
  const list = out(git(repo, 'rev-list', '--first-parent', '--reverse', `${from}..${head}`)).split('\n').filter(Boolean);
  let at = 0;
  let before = from;
  const res = [];
  for (const l of lanes) {
    const i = list.findIndex((c, j) => j >= at && isAnc(repo, l.head, c));
    if (i < 0 || !isAnc(repo, before, list[i])) return { merge: m?.[0] || null, prefixes: null };
    res.push({ task: l.task, agent: l.agent || null, branch: l.branch || null, head: l.head, prefix: list[i], before });
    before = list[i];
    at = i;
  }
  return { merge: m?.[0] || null, prefixes: res };
}

/**
 * The revert of one lane's change (before -> prefix) on `tip`, as a commit object (no ref moves): git revert's own
 * three-way merge (base prefix, ours tip, theirs before). { sha } | { conflict, why } | { empty, why } | { error }.
 */
export function revertCommit(repo, { tip, prefix, before, task, train = '', tests = [] }) {
  const mt = git(repo, 'merge-tree', '--write-tree', '--name-only', `--merge-base=${prefix}`, tip, before);
  if (mt.status === 1) { const files = String(mt.stdout || '').split('\n').slice(1).map((x) => x.trim()).filter((x) => x && !/^(Auto-merging|CONFLICT)/.test(x)); return { conflict: true, files: [...new Set(files)].slice(0, 20), why: `reverting ${task} on ${short(tip)} conflicts${files.length ? ` in ${files.slice(0, 5).join(', ')}` : ''} (later work changed the same lines)` }; }
  if (mt.status !== 0) return { error: `git merge-tree failed: ${String(mt.stderr || '').trim().split('\n').pop() || mt.status}` };
  const tree = String(mt.stdout).split('\n')[0].trim();
  if (tree === treeOf(repo, tip)) return { empty: true, why: `reverting ${task} changes nothing on ${short(tip)} (already undone)` };
  const msg = `Revert ${task}: red after landing (two-phase landing${train ? `, train ${train}` : ''})\n\nThis undoes ${task}'s change (${short(before)}..${short(prefix)}) on top of ${short(tip)}, as git revert of its merge does.\n${tests.length ? `Red after the landing: ${tests.slice(0, 8).join(', ')}${tests.length > 8 ? ', ...' : ''}\n` : ''}\nStudio-Post-Land-Revert: ${task} ${prefix}`;
  const c = spawnSync('git', ['commit-tree', tree, '-p', tip, '-m', msg], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...BOT } });
  return c.status === 0 ? { sha: c.stdout.trim() } : { error: `git commit-tree failed: ${String(c.stderr || '').trim().split('\n').pop()}` };
}

/** Is a land run in the way of moving the target? A machine:heavy holder whose label names a land, or the land script's lock file. '' when free. */
export async function landBusy(root, repo, engine, { env = process.env } = {}) {
  try {
    const { heavyHolders } = await import('./heavy.mjs');
    const h = heavyHolders(root, { env }).find((x) => /\bland\b|\bpost-land\b/i.test(String(x.label || '')));
    if (h) return `a land run holds the machine (${h.label}, pid ${h.pid})`;
  } catch { /* the lock file below still counts */ }
  const common = out(git(repo, 'rev-parse', '--git-common-dir'));
  const lock = common ? path.resolve(repo, common, `land-${engine}.lock`) : '';
  return lock && fs.existsSync(lock) ? `the land script's lock ${lock.split(path.sep).join('/')} is there` : '';
}

/** Move the target from `tip` to the revert commit, only if it is still at `tip` (compare and swap). '' or why not. */
export function moveTarget(repo, target, sha, tip) {
  const r = git(repo, 'update-ref', '-m', 'two-phase landing: revert after a red post-land run', `refs/heads/${target}`, sha, tip);
  return r.status === 0 ? '' : `${target} is no longer at ${short(tip)} (${String(r.stderr || '').trim().split('\n').pop() || 'update-ref refused'})`;
}

// ---- the pure parts: what the land run is told, when to verify, the next step ----

/**
 * What a landing run is told (null when off): STUDIO_LAND_ONLY=pre-land, and the Play Mode stage by preLandPlay.
 * "full": all of Play before the landing. "none": no Play before the landing, only once the script has shown it defers
 * Play's remainder ("[post-land] deferred play-rest"); until then the train's own selection runs. "selected": the selection.
 */
export function preLandEnv(tp, { playRestAck = false } = {}) {
  if (!tp?.on) return null;
  const set = { STUDIO_LAND_ONLY: 'pre-land' };
  const del = [];
  let note = '';
  if (tp.preLandPlay === 'full') { set.STUDIO_PLAY_MODE = 'full'; del.push('STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS'); }
  else if (tp.preLandPlay === 'none' && playRestAck && tp.postPlay === 'rest') { set.STUDIO_PLAY_MODE = 'skip'; del.push('STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS'); }
  else if (tp.preLandPlay === 'none') note = tp.postPlay !== 'rest' ? 'twoPhase.preLandPlay is "none", but twoPhase.postPlay is not "rest" (Play would run nowhere before the nightly full run): the selected Play Mode tests run before the landing' : 'twoPhase.preLandPlay is "none", but the land script has not yet shown it runs Play\'s remainder after the landing ("[post-land] deferred play-rest"): the selected Play Mode tests run before it';
  return { set, del, note };
}

/** Is a verify due before the next batch? { due, why }. Lands are counted (one train's landing is one). */
export function verifyDue({ st, tp, queued = 0 }) {
  const n = (st?.entries || []).length;
  if (!n) return { due: false, why: '' };
  if (st.verify?.results?.length) return { due: true, why: 'a post-land check of this tip is under way' };
  if (n >= tp.maxUnverified) return { due: true, why: `${n} landing(s) wait for their post-land check (twoPhase.maxUnverified ${tp.maxUnverified})` };
  if (!queued) return { due: true, why: 'no lane waits: the machine is free for the post-land check' };
  return { due: false, why: `${n} landing(s) unverified, under twoPhase.maxUnverified ${tp.maxUnverified}: this train lands on top of them` };
}

/**
 * The next post-land step. n lanes, index k = the target with lanes 0..k (k = n: the tip, which also holds the
 * land records); -1 (the target before the oldest unverified landing) is taken as green. results [{ k, status }].
 * { step: run, k, why } | green (flaky: a red tip that passed when run again) | guilty k | outside | capped | nobisect.
 */
export function verifyStep({ n, results = [], flakyOnly = false, bisectOk = true, max = 0 }) {
  if (!results.length) return { step: 'run', k: n, why: 'the tip' };
  const tips = results.filter((x) => x.k === n);
  const lastTip = tips.at(-1);
  if (lastTip?.status === 'pass' && results.at(-1) === lastTip) return { step: 'green', flaky: tips.some((x) => x.status !== 'pass') };
  if (flakyOnly && tips.length < 2) return { step: 'run', k: n, why: 'every failing test is a listed flaky test: the tip runs once more' };
  if (!bisectOk || n < 1) return { step: 'nobisect' };
  let lo = -1;
  let hi = n;
  for (const r of results) {
    if (r.k <= lo || r.k >= hi) continue;
    if (r.status === 'pass') lo = r.k; else hi = r.k;
  }
  const runs = results.filter((x) => x.k !== n).length;
  if (hi - lo <= 1) return hi === n ? (tips.length < 2 ? { step: 'run', k: n, why: 'every lane passed together: the tip runs once more' } : { step: 'outside' }) : { step: 'guilty', k: hi, after: lo };
  const cap = max > 0 ? max : Math.ceil(Math.log2(n + 1)) + 1;
  if (runs >= cap) return { step: 'capped', lo, hi };
  return { step: 'run', k: Math.floor((lo + hi) / 2), why: `bisect: lanes ${lo + 2}..${Math.min(hi + 1, n)} of ${n} in doubt` };
}

// ---- alerts ----

function alert(root, engine, kind, status, msg, meta = {}, notice = false) {
  try { emitEvent({ type: `task.train.${engine}.post_land`, agent: `${engine}-train`, to: status === 'ok' ? undefined : 'producer', status, track: `engine:${engine}`, msg: `two-phase landing: ${msg}`.slice(0, 600), meta: { engine, kind, ...meta } }); } catch { /* the state file says it */ }
  if (notice) { try { import('./comm-notice.mjs').then((m) => m.queueNotice({ key: `post-land:${engine}:${kind}:${meta.tip || meta.sha || ''}`, kind: 'post-land', text: `Two-phase landing (${engine}): ${msg}`, root })).catch(() => {}); } catch { /* the event stands */ } }
}

// ---- the train's hooks ----

/**
 * After a landing run landed `lanes` (from -> to): record it as unverified when the script deferred a stage. Never throws.
 * { recorded, why }.
 */
export function recordLanding({ root, engine = 'unity', repo, train, from, to, lanes = [], text = '', report = null, play = null, log = () => {} }) {
  try {
    const deferred = deferredOf(text, report);
    const st = readState(root, engine);
    if (deferred.includes('play-rest')) st.playRestAck = true;
    if (!deferred.length) {
      log('the land script ran every stage before landing (no "[post-land] deferred" line): nothing is left to check after it');
      if (st.playRestAck !== readState(root, engine).playRestAck) saveState(root, engine, st);
      return { recorded: false, why: 'nothing deferred' };
    }
    const c = chainPrefixes(repo, { from, to, lanes });
    const entry = { train, at: new Date().toISOString(), from, to, merge: c.merge, deferred, ...(play ? { play: { mode: play.mode || null, filter: play.filter || '' } } : {}),
      lanes: (c.prefixes || lanes.map((l) => ({ task: l.task, agent: l.agent || null, branch: l.branch || null, head: l.head }))), bisect: Boolean(c.prefixes) };
    st.entries.push(entry);
    saveState(root, engine, st);
    const m = `${lanes.map((l) => l.task).join(', ')} landed (${short(from)} -> ${short(to)}) before ${deferred.join(' and ')}; ${st.entries.length} landing(s) wait for the post-land check${c.prefixes ? '' : ' (their lane commits could not be told apart: a red cannot be bisected)'}`;
    log(m);
    alert(root, engine, 'queued', 'ok', m, { train, tip: to, lanes: lanes.map((l) => l.task), deferred });
    return { recorded: true };
  } catch (e) {
    log(`could not record the landing for its post-land check: ${e.message}`);
    return { recorded: false, why: e.message };
  }
}

/** The land run of the deferred stages on one commit (lands nothing). { status: pass|red|unhonoured|infra|moved, failures, redStages, why }. */
async function runPost({ root, engine, repo, target, commit, label, deferred, named = [], postPlay = 'none', env, deps, refPrefix, id, log }) {
  const ref = `${refPrefix}post-land/${id}`;
  if (git(repo, 'update-ref', `refs/heads/${ref}`, commit, '').status !== 0) return { status: 'infra', why: `could not make the ref ${ref}` };
  const tip = headOf(repo, target);
  const e = { ...env, STUDIO_GATE_PRIORITY: 'landing', STUDIO_LAND_PROBE: '1', STUDIO_LAND_ONLY: 'post-land', STUDIO_PLAY_MODE: postPlay === 'rest' && deferred.includes('play-rest') ? 'full' : 'skip' };
  for (const k of ['STUDIO_LAND_RETRY', 'STUDIO_LAND_RETRY_STAGE', 'STUDIO_LAND_RETRY_TESTS', 'STUDIO_LAND_RETRY_TESTS_EDIT', 'STUDIO_LAND_RETRY_TESTS_PLAY', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_VERIFIED', 'STUDIO_LAND_FULL', 'STUDIO_LAND_PART', 'STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS', 'STUDIO_RULES_GREEN', 'STUDIO_RULES_MODE']) delete e[k];
  if (named.length && e.STUDIO_PLAY_MODE === 'full') Object.assign(e, { STUDIO_LAND_RETRY: '1', STUDIO_LAND_RETRY_STAGE: 'play', STUDIO_LAND_RETRY_TESTS: named.join(';'), STUDIO_LAND_RETRY_TESTS_PLAY: named.join(';') });
  let r;
  try {
    const land = deps.land || (await import('./unity-gate.mjs')).runUnityGate;
    r = await land({ engine, branch: ref, env: e, label: `${engine} post-land ${label}`, log });
  } catch (err) { r = { status: 'error', why: err.message }; } finally { git(repo, 'update-ref', '-d', `refs/heads/${ref}`); }
  if (headOf(repo, target) !== tip) return { status: 'moved', why: `${target} moved (${short(tip)} -> ${short(headOf(repo, target))}) during a post-land run, which must land nothing (STUDIO_LAND_PROBE=1)` };
  const text = typeof r.text === 'string' ? r.text : (() => { try { return r.log ? fs.readFileSync(path.join(root, r.log), 'utf8') : ''; } catch { return ''; } })();
  const report = r.report !== undefined ? r.report : (() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.studio', 'gates', `${engine}-land-stages.json`), 'utf8').replace(/^﻿/, '')); } catch { return null; } })();
  const v = verdictOf(text, report, commit);
  if (!['pass', 'red'].includes(r.status)) return { status: 'infra', why: `${r.status}: ${String(r.why || '').split('\n')[0]}`.slice(0, 300) };
  if (v.status === 'none' || (v.status === 'green') !== (r.status === 'pass')) return { status: 'unhonoured', why: v.status === 'none' ? `the land script was told STUDIO_LAND_ONLY=post-land and ran (${r.status}), but gave ${v.why}` : `the land script said "[post-land] ${v.status}" but exited ${r.status}` };
  return { status: r.status, failures: v.failures.length ? v.failures : (r.failures || []), redStages: v.redStages, ms: r.ms || 0 };
}

/** Hold every train of the engine: the state, one event and one notice. The message. */
function holdTrains(root, engine, st, hold) {
  st.hold = { at: new Date().toISOString(), ...hold };
  saveState(root, engine, st);
  alert(root, engine, hold.kind, 'blocked', `${hold.why}. No ${engine} train lands until a person clears it: node harness/two-phase.mjs ${hold.kind === 'revert-proposed' ? 'apply' : 'clear'} --engine ${engine} --by <name>`, { tip: hold.tip || null, sha: hold.sha || null, task: hold.task || null }, true);
  return `two-phase landing holds the ${engine} trains: ${hold.why} (node harness/two-phase.mjs status --engine ${engine})`;
}

/**
 * A revert commit's own check before it lands: the rules check (when the engine has one) and a compile-only run of the
 * land command (when engines.<x>.compileFirst says it has one). { status: pass|red|none|error, why, checks }. "none": no
 * check is configured, and the post-land check of the new tip is the first to see it.
 */
async function checkRevert({ root, engine, repo, target, sha, task, cfg = {}, env, deps = {}, refPrefix, id, log }) {
  if (deps.checkRevert) { const r = await deps.checkRevert({ sha, task }); return { status: r?.status || 'none', why: r?.why || '', checks: r?.checks || [] }; }
  const checks = [];
  try {
    const { rulesConfig, runRulesAt } = await import('./engine-rules.mjs');
    const rcfg = cfg.rules === false ? null : rulesConfig(engine, { root, env, repo, ref: target, engineCfg: cfg });
    if (rcfg) {
      const r = runRulesAt({ engine, repo, sha, cfg: rcfg, root, id: `${id}-revert`, env, log });
      if (r.status === 'red') return { status: 'red', why: `the rules check is red on it: ${(r.failures || []).slice(0, 3).join(', ') || String(r.why || '').split('\n')[0]}`, checks: ['rules'] };
      if (r.status !== 'pass') return { status: 'error', why: `the rules check of the revert gave no answer (${String(r.why || '').split('\n')[0]})`, checks };
      checks.push('rules');
    }
    if (cfg.compileFirst === true) {
      const ref = `${refPrefix}post-land-revert-check/${task}`;
      git(repo, 'update-ref', `refs/heads/${ref}`, sha);
      let c;
      try {
        const land = deps.land || (await import('./unity-gate.mjs')).runUnityGate;
        c = await land({ engine, branch: ref, env: { ...env, STUDIO_GATE_PRIORITY: 'landing', STUDIO_LAND_PROBE: '1', STUDIO_LAND_ONLY: 'compile' }, label: `${engine} revert check ${task}`, log, only: 'compile', timeoutMin: Math.max(1, Number(cfg.compileTimeoutMin) || 10) });
      } finally { git(repo, 'update-ref', '-d', `refs/heads/${ref}`); }
      if (c.status === 'red') return { status: 'red', why: `it does not compile: ${String(c.why || '').split('\n')[0]}`, checks: [...checks, 'compile'] };
      if (c.status !== 'pass') return { status: 'error', why: `the compile check of the revert gave no answer (${c.status}: ${String(c.why || '').split('\n')[0]})`, checks };
      checks.push('compile');
    }
  } catch (e) { return { status: 'error', why: e.message, checks }; }
  return { status: checks.length ? 'pass' : 'none', why: '', checks };
}

/**
 * The guilty lane at `k` of the unverified lanes is reverted on the target (revert "auto", when no land run is in the
 * way) or proposed (a ref, trains hold). Its task is reopened with the failing tests. { go, message }.
 */
async function revertLane({ root, engine, repo, target, st, tp, lanes, k, tests, id, log, deps, refPrefix, env, cfg = {} }) {
  const lane = lanes[k];
  const tip = headOf(repo, target);
  let rc = revertCommit(repo, { tip, prefix: lane.prefix, before: lane.before, task: lane.task, train: lane.train, tests });
  // The lanes landed after it changed the same files: they depend on the red lane, so they come off with it in one revert
  // commit and their tasks go back to the backlog. No person is asked, and the trains are not held.
  let withIt = [];
  if (rc.conflict && k < lanes.length - 1 && lanes.at(-1).prefix) {
    const all = revertCommit(repo, { tip, prefix: lanes.at(-1).prefix, before: lane.before, task: lanes.slice(k).map((l) => l.task).join(' + '), train: lane.train, tests });
    if (!all.conflict && !all.error) { rc = all; withIt = lanes.slice(k + 1); }
  }
  if (rc.conflict || rc.error) return { go: false, message: holdTrains(root, engine, st, { kind: 'revert-failed', task: lane.task, tip, why: `${lane.task} is the first red lane after the landing (red: ${tests.slice(0, 3).join(', ') || 'the deferred stages'}), but ${rc.why || rc.error}; a person reverts it by hand` }) };
  const after = withIt.length ? [] : lanes.slice(k + 1);
  const settle = (sha) => {
    // Lanes before the guilty one are verified (their prefix was green); the ones after it wait for a check of the new tip.
    remember(st, { kind: 'reverted', task: lane.task, sha, tip, tests: tests.slice(0, 10), verified: lanes.slice(0, k).map((l) => l.task) });
    st.entries = [{ train: `revert-${lane.task}`, at: new Date().toISOString(), from: tip, to: sha, merge: null, deferred: [...new Set(st.entries.flatMap((e) => e.deferred || []))], lanes: after.map(({ train, ...l }) => l), bisect: false, afterRevert: lane.task }];
    st.verify = null;
    st.pending = null;
    saveState(root, engine, st);
  };
  const note = (sha) => `Red after landing (two-phase landing): ${tests.length ? `failing ${tests.slice(0, 10).join(', ')}${tests.length > 10 ? ', ...' : ''}` : 'the deferred stages (build or Play) were red'}. The lanes before it were green without it (prefix ${short(lane.before)}), with it red (prefix ${short(lane.prefix)}). Its change was taken off ${target} by the revert commit ${short(sha)}. Its commits stay in ${target}'s history, so landing the same branch again brings nothing back: on the branch, revert the revert first (git revert ${short(sha)}), fix, then task done ${lane.task} --train.`;
  if (rc.empty) { settle(tip); log(rc.why); return { go: true }; }
  if (tp.revert === 'propose') {
    const ref = `${refPrefix}post-land-revert/${lane.task}`;
    git(repo, 'update-ref', `refs/heads/${ref}`, rc.sha);
    st.pending = { task: lane.task, k, sha: rc.sha, tip, tests: tests.slice(0, 20), lane, note: note(rc.sha) };
    return { go: false, message: holdTrains(root, engine, st, { kind: 'revert-proposed', task: lane.task, sha: rc.sha, tip, ref, why: `${lane.task} is red after landing (${tests.slice(0, 3).join(', ') || 'deferred stages'}); its revert commit ${short(rc.sha)} waits on ${ref} (twoPhase.revert "propose")` }) };
  }
  // The revert is checked before it lands (rules, and a compile-only run where the land script has one): a revert that is
  // itself red never reaches the target.
  const chk = await checkRevert({ root, engine, repo, target, sha: rc.sha, task: lane.task, cfg, env, deps, refPrefix, id, log });
  if (chk.status === 'red') return { go: false, message: holdTrains(root, engine, st, { kind: 'revert-red', task: lane.task, sha: rc.sha, tip, why: `${lane.task} is red after landing (${tests.slice(0, 3).join(', ') || 'deferred stages'}), and its revert ${short(rc.sha)} does not pass its own check (${String(chk.why).slice(0, 200)}): it was not put on ${target}` }) };
  if (chk.status === 'error') {
    st.pending = { task: lane.task, k, tip, tests: tests.slice(0, 20), why: chk.why };
    saveState(root, engine, st);
    log(`the revert of ${lane.task} waits: ${chk.why}`);
    return { go: false, message: `two-phase landing: the revert of ${lane.task} waits (${String(chk.why).slice(0, 200)}); the next train tries again` };
  }
  const busy = await landBusy(root, repo, engine, { env });
  const moved = busy || moveTarget(repo, target, rc.sha, tip);
  if (moved) {
    st.pending = { task: lane.task, k, tip, tests: tests.slice(0, 20), why: moved };
    saveState(root, engine, st);
    log(`the revert of ${lane.task} waits: ${moved}`);
    return { go: false, message: `two-phase landing: the revert of ${lane.task} waits (${moved}); the next train tries again` };
  }
  settle(rc.sha);
  let reopened = false;
  try { reopened = Boolean(deps.reopen?.(lane.task, note(rc.sha))); } catch (e) { log(`could not reopen ${lane.task}: ${e.message}`); }
  const back = [];
  for (const d of withIt) {
    try { if (deps.reopen?.(d.task, `Taken off ${target} with ${lane.task} (two-phase landing): ${lane.task} was red after landing, and this task's change touches the same files, so the revert commit ${short(rc.sha)} undoes both. Nothing is wrong with this task as far as the checks know. Its commits stay in the history of ${target}: put the work on a new commit on top of ${target} (git revert of ${short(rc.sha)} for this task's files is the shortest way) and hand it in again.`)) back.push(d.task); } catch (e) { log(`could not reopen ${d.task}: ${e.message}`); }
  }
  const m = `${lane.task} was red after landing (${tests.slice(0, 3).join(', ') || 'deferred stages'}): reverted on ${target} by ${short(rc.sha)} (${short(tip)} -> ${short(rc.sha)}), checked first (${chk.checks.join(' and ') || 'no rules or compile check is configured'}); ${reopened ? 'its task is reopened with the failing tests' : 'its task could not be reopened: reopen it by hand'}${withIt.length ? `; ${withIt.map((l) => l.task).join(', ')} changed the same files and came off with it (${back.length === withIt.length ? 'reopened' : `reopened: ${back.join(', ') || 'none'}`})` : ''}${after.length ? `; ${after.map((l) => l.task).join(', ')} wait for a check of the new tip` : ''}`;
  log(m);
  alert(root, engine, 'reverted', 'warn', m, { task: lane.task, sha: rc.sha, tip, tests: tests.slice(0, 10), reopened }, true);
  try { emitEvent({ type: 'train.revert.auto', agent: `${engine}-train`, task: lane.task, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: m.slice(0, 600), meta: { engine, culprit: lane.task, sha: rc.sha, from: tip, tests: tests.slice(0, 10), checks: chk.checks, with: withIt.map((l) => l.task), reopened: [...(reopened ? [lane.task] : []), ...back] } }); } catch { /* the post_land event above says it too */ }
  return { go: st.entries.length < tp.maxUnverified, message: `two-phase landing: ${m}` };
}

/**
 * The train's step before it picks a batch (only when twoPhase is on): a held engine stays held; a due verify runs here,
 * under the train's lock, one land run at a time. { go: true } lets the train go on; { go: false, message } ends it.
 */
export async function twoPhaseTick({ root, engine = 'unity', cfg = {}, repo, target, queued = 0, id, log = () => {}, env = process.env, deps = {}, refPrefix = 'unity-train/', update = () => {} }) {
  const tp = twoPhaseOf(cfg);
  if (!tp.on) return { go: true };
  for (const n of tp.notes) log(`engines.${engine}.${n}`);
  const st = readState(root, engine);
  if (st.hold) return { go: false, message: `two-phase landing holds the ${engine} trains since ${String(st.hold.at).slice(0, 16)}: ${st.hold.why} (node harness/two-phase.mjs status --engine ${engine})` };
  let lanes = unverifiedLanes(st);
  if (st.pending && tp.revert === 'auto') {
    const k = lanes.findIndex((l) => l.task === st.pending.task);
    if (k >= 0) { const v = await revertLane({ root, engine, repo, target, st, tp, lanes, k, tests: st.pending.tests || [], id, log, deps, refPrefix, env, cfg }); if (!v.go) return v; lanes = unverifiedLanes(st); }
    else { st.pending = null; saveState(root, engine, st); }
  }
  const due = verifyDue({ st, tp, queued });
  if (!due.due) { if (due.why) log(due.why); return { go: true }; }
  log(`post-land check: ${due.why}`);
  const tip = headOf(repo, target);
  // A red record cleared by a person is not checked or held again for this tip; a moved tip is checked afresh.
  if (st.verify?.cleared && st.verify.tip === tip) { log(`the red post-land record of ${short(tip)} was cleared by ${st.verify.cleared.by}: not checked again until the tip moves`); return { go: true }; }
  if (!st.verify || st.verify.tip !== tip) st.verify = { tip, results: [], at: new Date().toISOString() };
  const n = lanes.length;
  const deferred = [...new Set(st.entries.flatMap((e) => e.deferred || []))].filter((x) => x === 'build' || tp.postPlay === 'rest');
  const bisectOk = st.entries.every((e) => e.bisect) && lanes.every((l) => l.prefix && l.before);
  const flaky = (await import('./engine-flakes.mjs')).flakyMatcher(cfg.flakyTests);
  for (let guard = 0; guard < 12; guard += 1) {
    const first = st.verify.results.find((x) => x.k === n && x.status === 'red');
    const fails = first?.failures || [];
    const step = verifyStep({ n, results: st.verify.results, flakyOnly: fails.length > 0 && fails.every(flaky), bisectOk });
    if (step.step === 'green') {
      remember(st, { kind: 'verified', tip, lanes: lanes.map((l) => l.task), flaky: step.flaky, runs: st.verify.results.length });
      const m = `${lanes.length ? lanes.map((l) => l.task).join(', ') : 'the revert'} verified after landing on ${short(tip)} (${deferred.join(' and ') || 'deferred stages'} green${step.flaky ? ', on a second run: the first red was flaky' : ''})`;
      st.entries = []; st.verify = null;
      saveState(root, engine, st);
      log(m);
      alert(root, engine, 'verified', 'ok', m, { tip, lanes: lanes.map((l) => l.task), flaky: step.flaky });
      return { go: true };
    }
    if (step.step === 'guilty') { saveState(root, engine, st); return revertLane({ root, engine, repo, target, st, tp, lanes, k: step.k, tests: (st.verify.results.find((x) => x.k === step.k)?.failures || fails), id, log, deps, refPrefix, env, cfg }); }
    if (step.step !== 'run') {
      const why = step.step === 'outside' ? `the tip ${short(tip)} is red twice after landing, but with every lane together it was green: the red is not one lane's (a flaky test or the land records)`
        : step.step === 'capped' ? `the bisect of the red after landing reached its cap with lanes ${step.lo + 2}..${Math.min(step.hi + 1, n)} still in doubt`
          : st.entries.some((e) => e.afterRevert) ? `the tip ${short(tip)} is still red after the revert of ${st.entries.find((e) => e.afterRevert).afterRevert} (${fails.slice(0, 3).join(', ') || 'deferred stages'}); a second revert is a person's call`
            : `the tip ${short(tip)} is red after landing (${fails.slice(0, 3).join(', ') || 'deferred stages'}) and its lanes cannot be bisected (their commits were not told apart)`;
      return { go: false, message: holdTrains(root, engine, st, { kind: step.step === 'outside' ? 'red-outside' : step.step, tip, why, tests: fails.slice(0, 10) }) };
    }
    const commit = step.k === n ? tip : lanes[step.k].prefix;
    // A bisect step re-runs the red tip's failing tests by name when they all came from Play and are safe on a command line.
    const { retryNames } = await import('./engine-steps.mjs');
    const firstRed = st.verify.results.find((x) => x.status === 'red');
    const named = step.k !== n && firstRed && !(firstRed.redStages || []).includes('build') && (firstRed.redStages || []).every((x) => x.startsWith('play')) && (firstRed.redStages || []).length ? (retryNames(firstRed.failures) || []) : [];
    const what = step.k === n ? `the tip ${short(tip)}` : `${lanes[step.k].task}'s prefix ${short(commit)} (${step.why})`;
    update({ stage: 'post-land', now: `post-land check of ${what}` });
    log(`post-land run of ${what}${named.length ? `, ${named.length} test(s) by name` : ''}: ${deferred.join(' and ') || 'the deferred stages'}`);
    const r = await runPost({ root, engine, repo, target, commit, label: step.k === n ? 'tip' : lanes[step.k].task, deferred, named, postPlay: tp.postPlay, env, deps, refPrefix, id, log });
    if (r.status === 'infra') { saveState(root, engine, st); log(`post-land run of ${what} gave no answer (${r.why}); asked again by the next train`); return { go: st.entries.length < tp.maxUnverified, message: `two-phase landing: the post-land check gave no answer (${r.why}); ${st.entries.length} landing(s) wait` }; }
    if (r.status === 'unhonoured' || r.status === 'moved') return { go: false, message: holdTrains(root, engine, st, { kind: r.status === 'moved' ? 'post-land-moved' : 'not-honoured', tip, why: r.why }) };
    st.verify.results.push({ k: step.k, commit, status: r.status, failures: (r.failures || []).slice(0, 50), redStages: r.redStages || [], at: new Date().toISOString() });
    saveState(root, engine, st);
    if (r.status === 'red' && step.k === n && st.verify.results.length === 1) alert(root, engine, 'red', 'warn', `the tip ${short(tip)} is red after landing ${lanes.map((l) => l.task).join(', ')} (${(r.failures || []).slice(0, 3).join(', ') || 'deferred stages'}): bisecting`, { tip, tests: (r.failures || []).slice(0, 10) }, true);
  }
  return { go: false, message: holdTrains(root, engine, st, { kind: 'capped', tip, why: 'the post-land check took too many runs' }) };
}

/** The line for `train status`, or ''. */
export function twoPhaseLine(root, engine = 'unity') {
  const st = readState(root, engine);
  if (!st.entries.length && !st.hold && !st.pending) return '';
  const lanes = unverifiedLanes(st).map((l) => l.task);
  const parts = [];
  if (st.entries.length) parts.push(`${st.entries.length} landing(s) wait for their post-land check (${lanes.join(', ') || 'a revert'}; ${[...new Set(st.entries.flatMap((e) => e.deferred || []))].join(' and ')})`);
  if (st.verify?.results?.length) parts.push(`checking: ${st.verify.results.length} run(s) so far`);
  if (st.pending) parts.push(`revert of ${st.pending.task} pending${st.pending.why ? ` (${st.pending.why})` : ''}`);
  if (st.hold) parts.push(`HELD: ${st.hold.why}`);
  return `Two-phase landing: ${parts.join('; ')}`;
}

// ---- the command line ----

async function main(argv) {
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : null; };
  const engine = typeof flag('engine') === 'string' ? flag('engine') : 'unity';
  const { mainRoot } = await import('./worktree.mjs');
  const root = mainRoot();
  const st = readState(root, engine);
  const cmd = argv[0];
  if (!cmd || cmd === 'status') {
    if (flag('json')) { console.log(JSON.stringify(st, null, 2)); return 0; }
    console.log(twoPhaseLine(root, engine) || `Two-phase landing (${engine}): nothing unverified, nothing held.`);
    return 0;
  }
  const by = typeof flag('by') === 'string' ? flag('by') : '';
  if (!by) { console.error(`node harness/two-phase.mjs ${cmd} needs --by <name>`); return 2; }
  if (cmd === 'clear') {
    const was = { hold: st.hold, entries: st.entries.length };
    st.hold = null; st.pending = null;
    // The red post-land record stays (the landings are still unverified) but is marked cleared: the tick would derive the hold from it again.
    if (st.verify?.results?.some((x) => x.status === 'red')) st.verify = { ...st.verify, cleared: { by, at: new Date().toISOString() } };
    if (flag('all')) { st.entries = []; st.verify = null; }
    remember(st, { kind: 'cleared', by, why: typeof flag('why') === 'string' ? flag('why') : '', was });
    saveState(root, engine, st);
    alert(root, engine, 'cleared', 'ok', `cleared by ${by}${flag('all') ? ', with every unverified landing' : ''}`, { by });
    console.log(`Two-phase landing (${engine}): ${was.hold ? `the hold (${was.hold.why}) is cleared` : 'nothing was held'}${flag('all') ? `; ${was.entries} unverified landing(s) dropped` : ''}.`);
    return 0;
  }
  if (cmd === 'apply') {
    const h = st.hold;
    if (!h || h.kind !== 'revert-proposed' || !st.pending?.sha) { console.error(`No proposed revert waits for ${engine}.`); return 1; }
    const { unityConfig } = await import('./unity-gate.mjs');
    const { unityRepo } = await import('./unity-train.mjs');
    const cfg = unityConfig(root, engine) || {};
    const repo = unityRepo(cfg, root, engine);
    const busy = await landBusy(root, repo, engine);
    const why = busy || moveTarget(repo, cfg.target, st.pending.sha, st.pending.tip);
    if (why) { console.error(`Not applied: ${why}. Nothing changed.`); return 1; }
    const lanes = unverifiedLanes(st);
    const k = lanes.findIndex((l) => l.task === st.pending.task);
    remember(st, { kind: 'reverted', task: st.pending.task, sha: st.pending.sha, tip: st.pending.tip, by });
    st.entries = [{ train: `revert-${st.pending.task}`, at: new Date().toISOString(), from: st.pending.tip, to: st.pending.sha, merge: null, deferred: [...new Set(st.entries.flatMap((e) => e.deferred || []))], lanes: (k >= 0 ? lanes.slice(k + 1) : []).map(({ train, ...l }) => l), bisect: false, afterRevert: st.pending.task }];
    let reopened = null;
    try { reopened = (await import('./task.mjs')).reopenTask(st.pending.task, st.pending.note || 'Red after landing (two-phase landing): reverted.', by); } catch { /* said below */ }
    const task = st.pending.task;
    st.hold = null; st.pending = null; st.verify = null;
    saveState(root, engine, st);
    alert(root, engine, 'reverted', 'warn', `${by} applied the proposed revert of ${task}`, { task, by });
    console.log(`Applied: ${cfg.target} now carries the revert of ${task}; ${reopened ? 'its task is reopened' : 'reopen its task by hand'}. The next train checks the new tip.`);
    return 0;
  }
  console.error('Usage: node harness/two-phase.mjs status|clear|apply [--engine unity] [--by <name>] [--all] [--json]');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
