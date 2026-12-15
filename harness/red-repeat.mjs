/**
 * harness/red-repeat.mjs — 3.7.0 (c): the same test red train after train, and what kind of run judged the target.
 *   noteRed, commonSuspects, commonStep   U-14: a test red in two batches in a row (two trains, or two rounds of one) whose
 *                                         target alone is not red: the lanes in every one of those batches, ranked, as ONE hold
 *   byNameCheck, retrySay, retrySkip      H-22: a retry "of N failed tests" that cannot run by name is a full Play run, said
 *                                         first with its minutes; with engines.<x>.redRank "on" the train searches instead
 *   runKind, targetSay                    a "target alone" verdict names its Play run: full, selected or by name, and its count
 *   notePlayRun, overdueAdds, playFullAt  what full_run_overdue costs; a completed full Play run (red or green) clears it
 * harness/unity-train.mjs calls these from its red, retry and land steps; qa/selftest-370c.mjs checks them.
 */
import path from 'node:path';
import { git } from './helpers.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { rankInput, redRankMode } from './red-rank.mjs';
import { flakyMatcher } from './engine-flakes.mjs';
import { focusFilters, filterTakes, playFocusConfig } from './engine-rules.mjs';
import { retryNames } from './engine-steps.mjs';

const KEEP = 30;
const recFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-reds.json`);
const readRec = (root, engine) => { const j = readJson(recFile(root, engine), null); return j && typeof j === 'object' ? j : {}; };
function editRec(root, engine, fn) {
  const j = readRec(root, engine);
  fn(j);
  try { writeJson(recFile(root, engine), j); } catch { /* a record only: the next red is judged without it */ }
  return j;
}

/** One red batch: { train, at, lanes, tests, stage }. The last KEEP are kept. Returns every red on record, oldest first. */
export function noteRed(root, engine, { train, lanes = [], tests = [], stage = '' }) {
  const row = { train, at: new Date().toISOString(), lanes: [...lanes], tests: [...new Set(tests)].slice(0, 200), stage };
  return editRec(root, engine, (j) => { j.reds = [...(Array.isArray(j.reds) ? j.reds : []), row].slice(-KEEP); }).reds;
}

/** The reds that count with the last one: its own train's and the train just before it (two trains in a row). */
function window(reds) {
  const cur = reds[reds.length - 1];
  const prev = [...reds].reverse().find((r) => r.train !== cur.train)?.train;
  return reds.filter((r) => r.train === cur.train || (prev && r.train === prev));
}

/**
 * U-14, pure. reds: noteRed's list (the last is this red); live: this round's lanes in order; targetRed(test): red on the
 * target alone; touches(task, test): the lane's changed files in the test's folders. null: no test red in two batches, or
 * no lane in all of them. Else { test, reds, trains, common (ranked), hold, rest, cap, action: 'search' (the whole batch),
 * 'hold' (redRank on) or 'propose' }. At most half the lanes of those batches (rounded up) are held, best ranked first.
 */
export function commonSuspects(
  { reds = [], live = [], targetRed = () => false, touches = () => 0, mode = 'shadow', flaky = () => false } = {},
) {
  if (reds.length < 2 || !live.length) return null;
  const win = window(reds);
  const cur = win[win.length - 1];
  let best = null;
  for (const t of cur.tests) {
    if (targetRed(t) || flaky(t)) continue; // 5.1.4: a listed flaky test holds no lane
    const with_ = win.filter((r) => r.tests.includes(t));
    if (with_.length >= 2 && (!best || with_.length > best.with_.length)) best = { test: t, with_ };
  }
  if (!best) return null;
  const inAll = (x) => best.with_.every((r) => r.lanes.includes(x));
  const common0 = live.filter(inAll);
  if (!common0.length) return null;
  const order = new Map(live.map((x, i) => [x, i]));
  const score = new Map(common0.map((x) => [x, Number(touches(x, best.test)) || 0]));
  const common = common0.slice().sort((a, b) => score.get(b) - score.get(a) || order.get(a) - order.get(b));
  const union = new Set(best.with_.flatMap((r) => r.lanes));
  const cap = Math.ceil(union.size / 2);
  const trains = [...new Set(best.with_.map((r) => r.train))];
  const base = { test: best.test, reds: best.with_.length, trains, common, touched: Object.fromEntries(score), cap };
  if (common.length >= live.length) return { ...base, hold: [], rest: live.slice(), action: 'search' };
  const hold = common.slice(0, cap);
  return { ...base, hold, rest: live.filter((x) => !hold.includes(x)), action: mode === 'on' ? 'hold' : 'propose' };
}

/** The folders a test reads, as the repo shows them at `tip`: its class file's folder, its assembly's folder (.asmdef). */
export function testFolders(repo, tip, test) {
  const parts = String(test).split('(')[0].split('.');
  const cls = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  const files = String(git(repo, 'ls-tree', '-r', '--name-only', tip).stdout || '').split('\n').filter(Boolean);
  const dirOf = (p) => p.split('/').slice(0, -1).join('/');
  const asm = new Set(files.filter((f) => f.endsWith('.asmdef')).map(dirOf));
  const out = new Set();
  for (const f of files.filter((x) => x.split('/').pop() === `${cls}.cs`)) {
    out.add(dirOf(f));
    for (let d = dirOf(f); d; d = dirOf(d)) if (asm.has(d)) { out.add(d); break; }
  }
  return [...out].filter(Boolean);
}

/** touches(task, test) from red-rank's own lane files (rankInput), the test's folders, its failure's paths and play.focus.map. */
export function touchesOf({ repo, tip, lanes = [], tests = [], cfg = {}, paths = {} }) {
  let files = null; // read on the first ask: a red with no common suspects reads no lane's diff
  const filesOf = (task) => {
    if (!files) {
      try { files = new Map(rankInput({ repo, tip, lanes, tests }).lanes.map((l) => [l.task, l.files])); } catch { files = new Map(); }
    }
    return files.get(task) || [];
  };
  const folders = new Map();
  const map = playFocusConfig(cfg)?.map || [];
  const under = (f, d) => f === d || f.startsWith(`${d}/`);
  return (task, test) => {
    if (!folders.has(test)) {
      let ds = []; try { ds = testFolders(repo, tip, test); } catch { ds = []; }
      const fp = (paths?.[test] || []).map((p) => String(p).replace(/\\/g, '/').split('/').slice(0, -1).join('/')).filter(Boolean);
      folders.set(test, [...ds, ...fp]);
    }
    const ds = folders.get(test);
    const mapHit = (f) => map.length > 0 && (focusFilters({ changed: [f], map }).filters || []).some((x) => filterTakes(x, test));
    return filesOf(task).filter((f) => ds.some((d) => under(f, d) || f.endsWith(`/${d}`)) || mapHit(f)).length;
  };
}

/** The one command that holds them all, restarts with the rest, and lands the held ones alone after. */
export const holdCommand = (train, hold, test, engine) => `npm run task -- train decide ${train} --hold ${hold.join(',')} --restart`
  + ` --by <name> --why "in every red batch of ${String(test).slice(0, 80)}" --engine ${engine}`;

/** The plain words of commonSuspects' answer. */
export function commonSay(c, { train, engine }) {
  const rank = c.common.map((x) => `${x}${c.touched[x] ? ` (${c.touched[x]} file(s) the test reads)` : ''}`).join(', ');
  const head = `${c.test} was red in ${c.reds} batches in a row (train${c.trains.length > 1 ? 's' : ''} ${c.trains.join(', ')}) and the`
    + ` target alone is not red on it: the lane(s) in every one of those batches: ${rank}`;
  if (c.action === 'search') return `${head}. That is the whole batch, so nothing is held: the batch must be searched,`
    + ' and the search starts now';
  const capped = c.hold.length < c.common.length ? `; at most ${c.cap} are held at once (half the lanes of those batches)` : '';
  if (c.action === 'hold') {
    return `${head}${capped}. The train holds ${c.hold.join(', ')} in one go (engines.${engine}.redRank "on") and goes on with`
      + ` ${c.rest.join(', ') || 'no lane'}; the held lanes are tested alone next`;
  }
  return `${head}${capped}. Hold them in one go: ${holdCommand(train, c.hold, c.test, engine)} (it lands the rest, then tests the held`
    + ` ones alone; with engines.${engine}.redRank "on" the train does this itself)`;
}

/**
 * U-14 in a train: note this red, find the common suspects, say them once (log and one task.train.<x>.common_suspects
 * event to the producer, who pages the overseer). { hold } only with redRank "on" and action 'hold'; else { hold: null }.
 */
export function commonStep({ root, engine, train, repo, tip, lanes = [], tests = [], stage = '', cfg = {}, paths = {},
  targetRed = () => false, ev = () => {}, log = () => {} }) {
  let c = null;
  try {
    const reds = noteRed(root, engine, { train, lanes: lanes.map((l) => l.task), tests, stage });
    const touches = touchesOf({ repo, tip, lanes, tests, cfg, paths });
    const tRed = (t) => targetRed(t) || readRec(root, engine).target?.[t]?.status === 'red';
    c = commonSuspects({
      reds, live: lanes.map((l) => l.task), targetRed: tRed, touches, mode: redRankMode(cfg), flaky: flakyMatcher(cfg.flakyTests),
    });
  } catch (e) { log(`[unity-train] ${train}: the common suspects could not be worked out (${String(e?.message || e).slice(0, 160)})`); }
  if (!c) return { hold: null, c: null };
  // The holds this step asks for, kept in the reds record, so a later flaky listing can release them (holdsToRelease).
  if (c.action === 'hold') {
    editRec(root, engine, (j) => {
      const added = c.hold.map((task) => ({ task, test: c.test, train, at: new Date().toISOString() }));
      j.holds = [...(Array.isArray(j.holds) ? j.holds : []), ...added].slice(-200);
    });
  }
  const msg = commonSay(c, { train, engine });
  log(`[unity-train] ${train}: ${msg}`);
  const command = c.action === 'propose' ? holdCommand(train, c.hold, c.test, engine) : null;
  ev('common_suspects', train, msg, { to: 'producer', status: 'warn', meta: { test: c.test, reds: c.reds, trains: c.trains,
    lanes: c.common, hold: c.hold, rest: c.rest, cap: c.cap, action: c.action, ...(command ? { command } : {}) } });
  return { hold: c.action === 'hold' ? c.hold : null, c };
}

/** The holds commonStep recorded for `engine`: [{ task, test, train, at }], oldest first. */
export const recordedHolds = (root, engine) => { const h = readRec(root, engine).holds; return Array.isArray(h) ? h : []; };

/** 5.1.4, pure: the holds whose test is now on the flaky list (flaky: a matcher), so the train can release them. */
export function holdsToRelease({ holds = [], flaky = () => false } = {}) {
  return (Array.isArray(holds) ? holds : []).filter((h) => flaky(h?.test));
}

/** H-22: can these failed tests run by name here? { ok, why }. probeOn: the land script lands nothing when told so. */
export function byNameCheck({ names = [], probeOn = false, cut = 0, stage = '' } = {}) {
  const st = String(stage || '').toLowerCase();
  if (!retryNames(names)) return { ok: false, why: 'their names are not safe on a command line, or there are more than 50' };
  if (!probeOn) return { ok: false, why: 'the Play Mode probe is off: the land script has not shown it runs named tests, landing nothing' };
  if (cut) return { ok: false, why: `a by-name run was cut after ${cut} min: the land script runs more than the named tests` };
  if (st && !/^(edit|play)/.test(st)) return { ok: false, why: `the red stage (${st}) is not a test stage` };
  if (!names.every((n) => /\w\.\w/.test(n))) return { ok: false, why: 'not every name is a full test name (Namespace.Class.Test)' };
  return { ok: true, why: '' };
}

/** The retry's words: by name, or a full run said first with its minutes (ms: the run it repeats). */
export function retrySay(n, check, ms) {
  if (check.ok) return `, re-running only ${n} failed test(s) by name`;
  const m = Number(ms) > 0 ? `about ${Math.max(1, Math.round(ms / 60000))} min (the last full run's time)` : 'as long as a full run';
  return `; these ${n} test(s) cannot run by name here (${check.why}): the retry is a full Play run, ${m}`;
}

/** With redRank "on", a full retry of an unchanged tree is skipped for the search, unless every failure is a listed flaky test. */
export const retrySkip = ({ cfg = {}, names = [], check, flaky = () => false }) => redRankMode(cfg) === 'on' && Boolean(check)
  && !check.ok && !(names.length && names.every((n) => flaky(n)));

/** The Play stage of a land result: { total, seconds } or null. */
const playStage = (r) => (Array.isArray(r?.stages) ? r.stages : []).find((x) => /^play/i.test(String(x?.name || ''))) || null;

/**
 * What kind of Play run a result was: { play: 'full' | 'selected' | 'by-name', count }. Named tests that the stage ran
 * no more of are by name; a stage that ran more than the names (the script ignored them) is its play mode's kind.
 */
export function runKind(r, { names = [] } = {}) {
  const st = playStage(r);
  const total = Number(st?.total);
  const n = Number.isFinite(total) && total >= 0 ? total : null;
  if (names.length && (n === null || n <= names.length)) return { play: 'by-name', count: n ?? names.length };
  return { play: r?.play?.mode === 'focus' ? 'selected' : 'full', count: n };
}

/** "the target alone is green on a full Play run of 240 tests" / "... red on 3 tests by name". */
export function targetSay(status, kind, tests = []) {
  const c = kind.count === null || kind.count === undefined ? 'an unknown number of' : kind.count;
  const on = kind.play === 'by-name' ? `on ${c} test(s) by name` : `on a ${kind.play} Play run of ${c} test(s)`;
  return `the target alone is ${status === 'pass' ? 'green' : 'red'} ${on}${tests.length ? ` (${tests.slice(0, 3).join(', ')})` : ''}`;
}

/** Note a target-alone verdict per test (a later red batch of a test red on the target is not a lanes' matter). */
export function noteTarget(root, engine, { status, tests = [], kind }) {
  const at = new Date().toISOString();
  editRec(root, engine, (j) => { j.target = j.target || {}; for (const t of tests.slice(0, 50)) j.target[t] = { status, at, ...kind }; });
}

const playFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-play-kinds.json`);
/**
 * After each land run with a Play stage: its minutes by kind (full or focus), and playFullAt when a full Play stage
 * completed (green, or red naming its tests): a completed full run clears full_run_overdue, red or green.
 */
export function notePlayRun(root, engine, r) {
  const st = playStage(r);
  if (!st || !['pass', 'red'].includes(r?.status) || !(Number(st.seconds) >= 0)) return;
  const full = r?.play?.mode !== 'focus' && r?.play?.mode !== 'skip';
  const done = r.status === 'pass' || (Array.isArray(r.failures) && r.failures.length > 0);
  const j = readJson(playFile(root, engine), null) || {};
  const k = full ? 'full' : 'focus';
  const whole = full && done && !r.compileOnly;
  // A full run cut short is no measure of one: its minutes are not kept.
  if (!full || whole) j[k] = { minutes: Math.round(Number(st.seconds) / 6) / 10, at: new Date().toISOString() };
  if (whole) j.playFullAt = new Date().toISOString();
  try { writeJson(playFile(root, engine), j); } catch { /* a record only */ }
}

/** The last completed full Play run's time (ms), or NaN. */
export const playFullAt = (root, engine) => Date.parse((readJson(playFile(root, engine), null) || {}).playFullAt || '');

/** The full_run_overdue words on what it costs: the minutes a full Play stage adds over a focused one, when both are known. */
export function overdueAdds(root, engine) {
  const j = readJson(playFile(root, engine), null) || {};
  const f = Number(j.full?.minutes); const s = Number(j.focus?.minutes);
  const cost = f > 0 && s >= 0 && Number.isFinite(s) ? `; that adds about ${Math.max(0, Math.round(f - s))} min to each land run`
    + ` (a full Play stage took ${f} min, a selected one ${s} min)` : f > 0 ? `; a full Play stage takes about ${f} min` : '';
  return `${cost}. A completed full Play run, red or green, counts as the full run done`;
}

/** The run that judged the target last for `test` (noteTarget): { play, count } or {}. */
export function targetKind(root, engine, test) {
  const x = readRec(root, engine).target?.[test];
  return x?.play ? { play: x.play, count: x.count ?? null } : {};
}

/** The retry's words and whether it is a full run: { say, full }. */
export function retryNote(tests, { probeOn, cut, stage }, ms) {
  const check = byNameCheck({ names: tests, probeOn, cut, stage });
  return { say: retrySay(tests.length, check, ms), full: !check.ok };
}
