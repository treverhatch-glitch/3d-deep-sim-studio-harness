/**
 * harness/pipelines/train-verify/post-land.mjs — the parts of the check after a landing that keep the gate free
 * (harness/two-phase-post.mjs runs the check; other modules import harness/red-verdict.mjs). Engine-agnostic.
 *   inheritVerdict   a tip that differs from the last checked one by land-record files only takes over its verdict
 *   rankedStep       the bisect's next run, the landing that changes the failing tests' files first
 *   postNames        the red tests a bisect step runs by name; stepLimit, stepMinutes: how long one may take, and the
 *                    figure the bisect's budget counts with
 *   conflictEnd      a red landing whose revert conflicts: its task is reopened, its tests are quarantined with that
 *                    task, and the trains go on; null: the trains hold as for any red nobody can take off
 * Land-record files: engines.<x>.landRecords (globs), documents, and what the land script's own commits after a merge
 * changed (.studio/engine/<x>-land-records.json), text and data files only.
 */
import path from 'node:path';
import { readJson, writeJson } from '../../fsafe.mjs';
import { git, short8 as short } from '../../helpers.mjs';
import { matchAny } from '../../merge-lane.mjs';
import { retryNames } from '../../engine-steps.mjs';
import { intervals, rankSuspectsByReadSet, runCap, tasksOf, unitStep } from '../../bisect-units.mjs';
import { alert, remember, saveState } from '../../two-phase-state.mjs';
import { CONFLICT_RULE, quarantineOnRecord } from './own-quarantine.mjs';

const RECORD_FILE = /\.(?:md|txt|log|csv|jsonl?)$/i;
const RECORD_GLOBS = ['*.md', 'docs/**'];
const BOOT_MIN = { min: 3, max: 15, unknown: 10 };
const lines = (r) => String(r.stdout || '').split('\n').map((x) => x.trim()).filter(Boolean);
const engineCfg = (root, engine) => readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.[engine] || {};

// ---------- a tip that only holds more land records ----------

const recordsFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-land-records.json`);

/** The files this land script commits after the merge of a landing, learned from the landings on record. */
function learned({ root, engine, repo, st }) {
  const known = readJson(recordsFile(root, engine), []);
  const now = new Set(Array.isArray(known) ? known : []);
  const had = now.size;
  for (const e of st.entries.filter((x) => x.merge && x.to && x.merge !== x.to)) {
    const r = git(repo, 'diff', '--name-only', '--no-renames', e.merge, e.to);
    if (r.status === 0) for (const f of lines(r).filter((x) => RECORD_FILE.test(x))) now.add(f);
  }
  if (now.size > had) writeJson(recordsFile(root, engine), [...now].sort().slice(-200));
  return now;
}

/**
 * The last tip with a verdict on record: the open record's, else the last one that was verified. None after a person cleared
 * a red: that was a word on its own tip, and the next tip is checked.
 */
function lastChecked(st) {
  if (st.verify?.cleared) return null;
  if (st.verify?.tip && st.verify.results?.length) return { tip: st.verify.tip, verify: true };
  const v = [...st.history].reverse().find((h) => h.kind === 'verified' && h.tip);
  return v ? { tip: v.tip, verify: false } : null;
}

/** The files that changed from..tip when every one is a land record, else null ([]: the same tree). */
function onlyRecords({ root, engine, repo, st, cfg }, from, tip) {
  if (git(repo, 'merge-base', '--is-ancestor', from, tip).status !== 0) return null;
  const r = git(repo, 'diff', '--name-only', '--no-renames', from, tip);
  if (r.status !== 0) return null;
  const files = lines(r);
  const seen = learned({ root, engine, repo, st });
  const globs = [...RECORD_GLOBS, ...(Array.isArray(cfg.landRecords) ? cfg.landRecords : [])];
  return files.every((f) => seen.has(f) || matchAny(f, globs)) ? files : null;
}

/**
 * Before a train asks whether a check is due: when the tip holds only more land records than the last checked tip, the
 * verdict moves to it (st is changed and saved). A check under way moves too, unless a landing joined. true when moved.
 */
export function inheritVerdict({ root, engine, repo, st, tip, cfg = null, log = () => {} }) {
  const last = tip && st.entries.length ? lastChecked(st) : null;
  if (!last || last.tip === tip) return false;
  const files = onlyRecords({ root, engine, repo, st, cfg: cfg || engineCfg(root, engine) }, last.tip, tip);
  if (!files) return false;
  const what = `${short(tip)} differs from the checked ${short(last.tip)} by ${files.length} land-record file(s)`;
  if (last.verify) {
    const joined = st.entries.some((e) => git(repo, 'merge-base', '--is-ancestor', e.to, last.tip).status !== 0);
    const v = st.verify;
    if (joined && !(v.terminated || v.acknowledged || v.quarantined?.task)) return false;
    st.verify = { ...v, tip, inherited: last.tip, results: v.results.map((r) => (r.commit === last.tip ? { ...r, commit: tip } : r)) };
  } else {
    const landed = st.entries.flatMap((e) => (e.lanes || []).map((l) => l.task));
    remember(st, { kind: 'verified', tip, inherited: last.tip, lanes: landed, runs: 0 });
    st.entries = [];
    st.verify = null;
  }
  saveState(root, engine, st);
  const m = `${what}: its verdict stands, no run`;
  log(m);
  alert(root, engine, 'inherited', 'ok', m, { tip, from: last.tip, files: files.slice(0, 10) });
  return true;
}

// ---------- the bisect: by name, within a limit, the likely landing first ----------

/** The red tests a bisect step runs by name: none on the tip, when the build is red, or after a by-name step was cut. */
export function postNames({ st, n, deferred = [] }, step) {
  const first = st.verify.results.find((x) => x.status === 'red');
  if (step.k === n || !first || st.verify.nameCut || !deferred.includes('play-rest') || first.build === 'red') return [];
  const stages = first.redStages || [];
  return stages.every((x) => x.startsWith('play')) ? retryNames(first.failures) || [] : [];
}

/**
 * What a run says about how long its red tests take, kept on the verify record: seconds per test, and the minutes a
 * run spends outside its test stages (start, import, compile), the longest seen.
 */
export function noteTimes(verify, r) {
  const secs = Object.entries(r.facts || {}).filter(([, f]) => Number.isFinite(f.seconds)).map(([t, f]) => [t, f.seconds]);
  if (secs.length) verify.seconds = { ...verify.seconds, ...Object.fromEntries(secs) };
  const staged = (r.stages || []).reduce((sum, s) => sum + (Number(s.seconds) || 0), 0);
  if (r.ms > 0 && staged > 0) {
    const boot = Math.round((r.ms / 1000 - staged) / 60);
    verify.bootMin = Math.min(BOOT_MIN.max, Math.max(BOOT_MIN.min, boot, verify.bootMin || 0));
  }
}

/** { timeoutMin } of a by-name step: twice its tests' measured time plus the start, else engines.<x>.byNameMin (20). */
export function stepLimit({ st, cfg = {} }, named = []) {
  if (!named.length) return {};
  const secs = named.map((t) => st.verify.seconds?.[t]);
  const known = secs.every((s) => Number.isFinite(s));
  const most = Number(cfg.byNameMin) > 0 ? Number(cfg.byNameMin) : 20;
  const min = known ? (2 * secs.reduce((a, b) => a + b, 0)) / 60 + (st.verify.bootMin ?? BOOT_MIN.unknown) : most;
  return { timeoutMin: Math.max(1, Math.ceil(min)) };
}

/** The minutes one bisect step is expected to take, for its budget: the by-name limit, null when the steps run whole. */
export function stepMinutes(c) {
  const named = c.cfg?.twoPhase?.medianStepMin > 0 ? [] : postNames(c, { k: -1 });
  return named.length ? stepLimit(c, named).timeoutMin : null;
}

const base = (f) => f.split('/').pop().replace(/\.[^.]*$/, '');

/** The unit whose own files the failing tests name (their stack, class or class under test) more than any other's, or null. */
function likelyUnit({ repo, lanes, st, redTip }) {
  const first = st.verify.results.find((x) => x.status === 'red');
  const tests = first?.failures || [];
  if (!tests.length || lanes.length < 2) return null;
  const units = lanes.map((u) => {
    const r = u.before && u.prefix ? git(repo, 'diff', '--name-only', '--no-renames', u.before, u.prefix) : null;
    return { task: u.task || u.unit, files: r?.status === 0 ? lines(r) : [] };
  });
  const all = [...new Set(units.flatMap((u) => u.files))];
  const reads = Object.fromEntries(tests.map((t) => {
    const cls = String(t).split('(')[0].split('.').at(-2) || '';
    const names = [cls, cls.replace(/Tests?$/, '')].filter((x) => x.length > 2);
    const file = redTip?.facts?.[t]?.file || '';
    return [t, all.filter((f) => names.includes(base(f)) || (file && `/${file}`.endsWith(`/${f}`)))];
  }));
  return rankSuspectsByReadSet(units, tests, reads).uniqueTop;
}

/**
 * verifyStep's answer with the likely unit asked first: the stack without it, then with it; green and red there end the
 * search in two runs. A wrong guess costs at most one run over the cap. Any other step is returned as it is.
 */
export function rankedStep(c, step) {
  const { st, n, bisectOk } = c;
  if (!['run', 'capped'].includes(step.step) || step.k === n) return step;
  if (c.likely === undefined) c.likely = likelyUnit(c);
  const top = c.likely;
  if (!top) return step;
  const own = bisectOk?.base === true;
  const { results } = st.verify;
  const iv = intervals({ n, results, base: own });
  const open = iv.filter((x) => x.hi - x.lo > 1);
  const why = `bisect: ${top.task} changes ${top.hits.slice(0, 2).join(', ')}, which the red names`;
  const run = (k, what) => ({ step: 'run', k, why: `${why}: the stack ${what} it` });
  if (open.some((x) => top.index - 1 > x.lo && top.index < x.hi)) return run(top.index - 1, 'without');
  if (open.some((x) => x.lo === top.index - 1 && top.index < x.hi)) return run(top.index, 'with');
  if (step.step !== 'capped') return step;
  return unitStep({ n, results, max: runCap(n, iv.length, own) + 1, base: own });
}

// ---------- a red landing that cannot be reverted ----------

/**
 * The revert of the guilty landing conflicts with later work: its task goes back to a builder and its red tests are
 * quarantined with that task (at most three, on the post-land record). { go: true, ... }, or null when that cannot be done.
 */
export async function conflictEnd(c, rc) {
  const { root, engine, st, lane, tests, tip, id, log, deps = {}, target } = c;
  const task = tasksOf(lane)[0];
  if (!rc.conflict || !task || !tests.length || !deps.reopen) return null;
  const why = `${task} is red after landing (${tests.slice(0, 3).join(', ')}) and ${rc.why}`;
  const note = `Red after landing (two-phase landing): failing ${tests.slice(0, 10).join(', ')}. `
    + `Its change could not be taken off ${target}: ${rc.why}. `
    + `Fix it on a new commit on top of ${target}, then task done ${task} --train. Its tests are quarantined until then.`;
  let back = false;
  try { back = Boolean(deps.reopen(task, note)); } catch (e) { log(`could not reopen ${task}: ${e.message}`); }
  if (!back) return null;
  const q = await quarantineOnRecord({ root, engine, tests, rule: CONFLICT_RULE, task, train: id, tip, why });
  if (!q.ok) { log(`${why}; its tests were not quarantined: ${q.why}`); return null; }
  const quarantined = { task, tests: q.tests, until: q.until, rule: CONFLICT_RULE };
  Object.assign(st.verify, { terminated: true, open: false, verdict: 'red', quarantined });
  st.pending = null;
  saveState(root, engine, st);
  const m = `${why}: ${task} is reopened, its test(s) quarantined until ${String(q.until).slice(0, 16)}; the trains go on`;
  log(m);
  alert(root, engine, 'revert-conflict', 'warn', m, { task, tip, tests: tests.slice(0, 10) }, true);
  return { go: true, quarantined: true, task, tests: q.tests, message: `two-phase landing: ${m}` };
}
