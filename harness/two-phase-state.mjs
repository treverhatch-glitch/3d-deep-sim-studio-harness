/**
 * harness/two-phase-state.mjs — config, state file and the pure decisions of two-phase landing
 * (harness/two-phase.mjs re-exports them). State: .studio/engine/<x>-post-land.json.
 */
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { short8 as short } from './helpers.mjs';
import { unitStep } from './bisect-units.mjs';

export const PRE_LAND_PLAY = ['selected', 'none', 'full'];
export const REVERT_MODES = ['auto', 'propose'];
export const POST_PLAY = ['none', 'rest'];
const HISTORY_KEEP = 30;
export const MAX_UNVERIFIED = 20;

/** twoPhase.maxUnverified, 1..20 (default 1). Out of range: the nearest bound, with a note; not a whole number: 1. */
function maxUnverifiedOf(t, notes) {
  if (t?.maxUnverified === undefined) return 1;
  const n = Number(t.maxUnverified);
  const shown = JSON.stringify(t.maxUnverified).slice(0, 40);
  if (Number.isInteger(n) && n >= 1 && n <= MAX_UNVERIFIED) return n;
  const used = Number.isInteger(n) ? Math.min(MAX_UNVERIFIED, Math.max(1, n)) : 1;
  notes.push(`twoPhase.maxUnverified ${shown} is not a whole number from 1 to ${MAX_UNVERIFIED}: ${used} is used`);
  return used;
}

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
  const maxUnverified = maxUnverifiedOf(t, notes);
  // Defaults (owner, 2026-12-13): one unverified landing (a bound, never a switch), the revert automatic and checked
  // before it lands, Play's remainder and the build after the landing. "propose" and postPlay "none" are a studio's to set.
  return {
    on: t?.on === true,
    preLandPlay: pick('preLandPlay', PRE_LAND_PLAY, 'selected'),
    maxUnverified,
    revert: pick('revert', REVERT_MODES, 'auto'),
    postPlay: pick('postPlay', POST_PLAY, 'rest'),
    notes,
  };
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
export const saveState = (root, engine, st) => {
  writeJson(stateFile(root, engine), { ...st, history: (st.history || []).slice(-HISTORY_KEEP) });
};
export const remember = (st, x) => {
  st.history = [...(st.history || []), { at: new Date().toISOString(), ...x }].slice(-HISTORY_KEEP);
};

/** The landed lanes not yet verified, oldest first: [{ ...lane, train }]. */
export const unverifiedLanes = (st) => (st?.entries || []).flatMap((e) => (e.lanes || []).map((l) => ({ ...l, train: e.train })));

// ---- alerts ----

export function alert(root, engine, kind, status, msg, meta = {}, notice = false) {
  try {
    emitEvent({
      type: `task.train.${engine}.post_land`,
      agent: `${engine}-train`,
      to: status === 'ok' ? undefined : 'producer',
      status,
      track: `engine:${engine}`,
      msg: `two-phase landing: ${msg}`.slice(0, 600),
      meta: { engine, kind, ...meta },
    });
  } catch { /* the state file says it */ }
  if (!notice) return;
  try {
    const key = `post-land:${engine}:${kind}:${meta.tip || meta.sha || ''}`;
    import('./comm-notice.mjs')
      .then((m) => m.queueNotice({ key, kind: 'post-land', text: `Two-phase landing (${engine}): ${msg}`, root }))
      .catch(() => {});
  } catch { /* the event stands */ }
}

// ---- what a land script says ----

/** The stages a pre-land run left for after the landing: "[post-land] deferred <build|play-rest ...>" lines, or
 * postLand.deferred in its report. */
export function deferredOf(text = '', report = null) {
  const d = new Set();
  for (const m of String(text || '').matchAll(/^\[post-land\][ \t]+deferred\b(.*)$/gm)) {
    const rest = m[1].toLowerCase();
    if (/\bbuild\b/.test(rest)) d.add('build');
    if (/\bplay(-rest)?\b/.test(rest)) d.add('play-rest');
    if (!/\b(build|play)/.test(rest)) d.add('build');
  }
  const listed = Array.isArray(report?.postLand?.deferred) ? report.postLand.deferred : [];
  for (const x of listed) if (['build', 'play-rest'].includes(x)) d.add(x);
  return [...d].sort();
}

/**
 * A post-land run's verdict: "[post-land] green|red" (the last such line), or postLand.status in its report (which
 * wins). { status: green|red|none, failures, redStages, why }. A report for another commit than the one asked is no verdict.
 */
export function verdictOf(text = '', report = null, commit = '') {
  const rp = report?.postLand && typeof report.postLand === 'object' ? report.postLand : null;
  const line = [...String(text || '').matchAll(/^\[post-land\][ \t]+(green|red)\b/gm)].map((m) => m[1]).at(-1) || '';
  const c = String(rp?.commit || '');
  if (c && commit && !c.startsWith(commit) && !commit.startsWith(c)) {
    return { status: 'none', failures: [], redStages: [], why: `the post-land record is for ${short(c)}, not ${short(commit)}` };
  }
  const status = rp && ['green', 'red'].includes(rp.status) ? rp.status : line || 'none';
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
  const why = status === 'none' ? 'no "[post-land] green" or "[post-land] red" line and no postLand.status in its report' : '';
  return { status, failures: list(rp?.failures), redStages: list(rp?.redStages).map((x) => x.toLowerCase()), why };
}

// ---- the pure parts: what the land run is told, when to verify, the next step ----

const PLAY_ENV_DEL = ['STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS'];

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
  if (tp.preLandPlay === 'full') { set.STUDIO_PLAY_MODE = 'full'; del.push(...PLAY_ENV_DEL); }
  else if (tp.preLandPlay === 'none' && playRestAck && tp.postPlay === 'rest') { set.STUDIO_PLAY_MODE = 'skip'; del.push(...PLAY_ENV_DEL); }
  else if (tp.preLandPlay === 'none') {
    const why = tp.postPlay !== 'rest'
      ? 'twoPhase.postPlay is not "rest" (Play would run nowhere before the nightly full run)'
      : 'the land script has not yet shown it runs Play\'s remainder after the landing ("[post-land] deferred play-rest")';
    const before = tp.postPlay !== 'rest' ? 'the landing' : 'it';
    note = `twoPhase.preLandPlay is "none", but ${why}: the selected Play Mode tests run before ${before}`;
  }
  return { set, del, note };
}

/**
 * Is a red record finished? A person cleared or acknowledged it, its tests are quarantined with a fix task, or its bisect
 * ran to an end (a hold). gate2Bisect marks a record an older version closed with no bisect: never finished.
 */
export const redSettled = (v) => Boolean(v && (v.cleared || v.acknowledged || v.quarantined?.task || (v.terminated && !v.gate2Bisect)));

/**
 * Finished tip-level verdict recorded in `verify.results` for `tip` (green or red only; never cancelled or infra).
 * Returns { status: 'green'|'red', row, cleared, terminated } or null.
 */
export function finishedTipVerdict(verify, tip = null) {
  if (!verify || typeof verify !== 'object') return null;
  if (tip && verify.tip !== tip) return null;
  const rows = Array.isArray(verify.results) ? verify.results : [];
  let row = null;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const r = rows[i];
    if (!r || r.status === 'cancelled' || r.status === 'infra') continue;
    if (!['pass', 'green', 'red'].includes(r.status)) continue;
    if (verify.tip && r.commit && r.commit !== verify.tip) continue;
    row = r;
    break;
  }
  if (!row) return null;
  return {
    status: row.status === 'pass' ? 'green' : row.status,
    row,
    cleared: Boolean(verify.cleared),
    terminated: row.status === 'red' ? redSettled(verify) : true,
  };
}

/** Is a verify due before the next batch? { due, why, reused?, status? }. Lands are counted (one train's landing is one). */
export function verifyDue({ st, tp, queued = 0, tip = null }) {
  const n = (st?.entries || []).length;
  if (!n) return { due: false, why: '' };
  const sameTip = !tip || !st.verify?.tip || st.verify.tip === tip;
  if (st.verify && sameTip) {
    const fv = finishedTipVerdict(st.verify, tip || st.verify.tip);
    if (fv && !st.verify.open && fv.terminated) {
      const label = st.verify.cleared ? 'cleared' : 'finished';
      return {
        due: false, reused: true, status: fv.status,
        why: `reusing ${label} ${fv.status} post-land verdict on ${short(st.verify.tip || tip || '')}`,
      };
    }
    if (st.verify.cleared && !st.verify.results?.length) {
      return { due: false, reused: true, status: 'cleared', why: `post-land record on ${short(st.verify.tip || '')} already cleared` };
    }
    if (st.verify.results?.length) return { due: true, why: 'a post-land check of this tip is under way' };
  }
  // tp.start is set when the size is the post-land ladder's (post-land-ladder.mjs liveTwoPhase).
  const size = tp.start === undefined ? `twoPhase.maxUnverified ${tp.maxUnverified}` : `the post-land ladder's size ${tp.maxUnverified}`;
  if (n >= tp.maxUnverified) return { due: true, why: `${n} landing(s) wait for their post-land check (${size})` };
  if (!queued) return { due: true, why: 'no lane waits: the machine is free for the post-land check' };
  const under = `under ${size}`;
  return { due: false, why: `${n} landing(s) unverified, ${under}: this train lands on top of them` };
}

/**
 * The next post-land step. n lanes, index k = the target with lanes 0..k (k = n: the tip, which also holds the
 * land records); -1 (the target before the oldest unverified landing) is taken as green. results [{ k, status }].
 * { step: run, k, why } | green (flaky: a red tip that passed when run again) | guilty k | outside | capped | nobisect.
 * Each red test is bisected on its own (bisect-units.mjs); bisectOk { base: true } may also run the target before them (-1).
 */
export function verifyStep({ n, results = [], flakyOnly = false, bisectOk = true, max = 0 }) {
  if (!results.length) return { step: 'run', k: n, why: 'the tip' };
  const tips = results.filter((x) => x.k === n);
  const lastTip = tips.at(-1);
  if (lastTip?.status === 'pass' && results.at(-1) === lastTip) return { step: 'green', flaky: tips.some((x) => x.status !== 'pass') };
  if (flakyOnly && tips.length < 2) return { step: 'run', k: n, why: 'every failing test is a listed flaky test: the tip runs once more' };
  if (!bisectOk || n < 1) return { step: 'nobisect' };
  return unitStep({ n, results, max, base: bisectOk?.base === true, tips: tips.length });
}

// ---- a person clears a red ----

/**
 * Do quarantine entries in force cover every failing test of the red tip? Null: no (nothing quarantined, a red build, or
 * a test nobody quarantined). Else { tests, tasks, noTask }: the fix tasks, and the tests whose entry names none.
 */
async function quarantineCover(root, engine, verify) {
  const row = finishedTipVerdict(verify, verify?.tip)?.row;
  const fails = row?.status === 'red' ? row.failures || [] : [];
  if (!fails.length || row.redStages?.includes('build')) return null;
  const { activeQuarantine } = await import('./engine-quarantine.mjs');
  const v = (await import('./red-verdict.mjs')).judgeRed({ failures: fails, quarantine: activeQuarantine(root, engine) });
  if (!v.quarantinedOnly) return null;
  const tasks = [...new Set(v.quarantined.map((x) => x.fixTask).filter(Boolean))];
  return { tests: fails, tasks, noTask: v.quarantined.filter((x) => !x.fixTask).map((x) => x.test) };
}

/** The landings a check of its tip did not hold: recorded after it began (a time that cannot be read counts as after). */
const landedAfter = (st) => st.entries.filter((e) => e.to !== st.verify.tip && !(Date.parse(e.at) <= Date.parse(st.verify.at)));

const some = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;

/**
 * `two-phase clear --by <name> [--why "..."] [--all] [--accept-quarantined-risk]`: lifts the hold and marks a red record
 * cleared, so its tip is not checked again. When quarantine covers the whole red, --why also moves the verified mark to
 * the tip (its landings stop waiting); a quarantined test with no fix task needs --accept-quarantined-risk for that.
 * { ok, advanced, message }; not ok: nothing changed.
 */
export async function clearRecord(root, engine, { by, why = '', all = false, acceptRisk = false } = {}) {
  const st = readState(root, engine);
  const was = { hold: st.hold, entries: st.entries.length };
  const tip = st.verify?.tip || null;
  const red = Boolean(st.verify?.results?.some((x) => x.status === 'red'));
  const q = red ? await quarantineCover(root, engine, st.verify) : null;
  const no = (message) => ({ ok: false, advanced: false, message: `Not cleared: ${message}. Nothing changed.` });
  if (q && !why) {
    return no(`the red of ${short(tip)} is quarantined (${some(q.tests)}): say why its landings count as checked with --why "<text>"`);
  }
  if (q?.noTask.length && !acceptRisk) {
    return no(`${some(q.noTask)} is quarantined with no fix task: nobody is set to repair it. `
      + 'Quarantine it with --task <ID>, or add --accept-quarantined-risk');
  }
  st.hold = null; st.pending = null;
  if (st.verify && (was.hold || red)) {
    const cleared = { by, at: new Date().toISOString(), ...(why ? { why } : {}), ...(q ? { quarantined: q.tests } : {}) };
    st.verify = { ...st.verify, terminated: true, open: false, cleared };
  }
  if (q || all) st.entries = q && !all ? landedAfter(st) : [];
  if (all) st.verify = null;
  remember(st, { kind: 'cleared', by, why, was, ...(q ? { verifiedTo: tip, tasks: q.tasks, riskAccepted: q.noTask } : {}) });
  saveState(root, engine, st);
  const mark = q ? `; ${was.entries - st.entries.length} landing(s) up to ${short(tip)} count as checked (${some(q.tests)} quarantined, `
    + `${q.tasks.length ? `fix task ${q.tasks.join(', ')}` : 'no fix task: risk accepted'})` : '';
  const dropped = all && !q ? `; ${was.entries} unverified landing(s) dropped` : '';
  const whole = all && !q ? ', with every unverified landing' : '';
  alert(root, engine, 'cleared', q?.noTask.length ? 'warn' : 'ok', `cleared by ${by}${mark}${whole}`,
    { by, ...(q ? { tip, tests: q.tests, tasks: q.tasks, noTask: q.noTask } : {}) });
  const held = was.hold ? `the hold (${was.hold.why}) is cleared`
    : red ? `cleared red verdict on ${short(tip || '?')} (no active hold)` : 'nothing was held';
  return { ok: true, advanced: Boolean(q), message: `Two-phase landing (${engine}): ${held}${mark}${dropped}.` };
}

/** The command's form of clearRecord (flag: the CLI's flag reader): prints the answer, returns the exit code. */
export async function clearHold(root, engine, by, flag) {
  const r = await clearRecord(root, engine, {
    by, why: typeof flag('why') === 'string' ? flag('why') : '', all: Boolean(flag('all')),
    acceptRisk: Boolean(flag('accept-quarantined-risk')),
  });
  (r.ok ? console.log : console.error)(r.message);
  return r.ok ? 0 : 1;
}
