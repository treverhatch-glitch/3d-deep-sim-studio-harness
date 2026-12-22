/**
 * harness/two-phase-post.mjs — the post-land half of two-phase landing (harness/two-phase.mjs re-exports twoPhaseTick).
 * Before the next batch the train runs the deferred stages on the target's tip. Red: the prefix commits are bisected,
 * the guilty lane's change is reverted with a revert commit (never a reset; revert "propose" waits on a ref), and its
 * task is reopened with the failing tests named.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, short8 as short } from './helpers.mjs';
import { readState, saveState, remember, alert, verdictOf, verifyDue, verifyStep, finishedTipVerdict } from './two-phase-state.mjs';
import { headOf } from './two-phase-git.mjs';
import { bisectPlan, tasksOf, laneRecordsOf } from './bisect-units.mjs';
import { liveTwoPhase, ladderStep } from './post-land-ladder.mjs';
import { holdTrains, revertLane } from './two-phase-revert.mjs';
import { classifyRed, retryPlan, KIND_CAT } from './infra-red.mjs';
import { spoolRed, infraRetryOn } from './infra-red-log.mjs';
import { afterVerdict } from './build-cleanup.mjs';
import { noteTourBuild } from './pipelines/visual-qa/auto-shots.mjs'; import { preemptGate, preemptOutcome, redBuildAndTour, startTour, buildSaid, buildOutcome, stageTimes } from './post-land-schedule.mjs';
import { bisectBudgetDecision } from './bisect-budget.mjs';
import { quarantineBisectOverBudget } from './engine-quarantine.mjs'; import { postLand, postLanded } from './pipelines/result-cache.mjs'; import { inheritVerdict, judgePost, postEnd, postNames, postQuarantine, rankedStep, redSaid, stepLimit, stepMinutes } from './red-verdict.mjs'; import { flakyIn } from './engine-flakes.mjs';

const LAND_ENV_DROP = [
  'STUDIO_LAND_RETRY', 'STUDIO_LAND_RETRY_STAGE', 'STUDIO_LAND_RETRY_TESTS', 'STUDIO_LAND_RETRY_TESTS_EDIT',
  'STUDIO_LAND_RETRY_TESTS_PLAY', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_VERIFIED', 'STUDIO_LAND_FULL', 'STUDIO_LAND_PART',
  'STUDIO_PLAY_FILTER', 'STUDIO_UNITY_PLAYMODE_ARGS', 'STUDIO_RULES_GREEN', 'STUDIO_RULES_MODE',
];
const red3 = (tests) => tests.slice(0, 3).join(', ') || 'deferred stages';
const firstLine = (x) => String(x || '').split('\n')[0];

function postEnv({ env, postPlay, deferred, named }) {
  const e = {
    ...env,
    STUDIO_GATE_PRIORITY: 'landing',
    STUDIO_LAND_PROBE: '1',
    STUDIO_LAND_ONLY: 'post-land',
    STUDIO_PLAY_MODE: postPlay === 'rest' && deferred.includes('play-rest') ? 'full' : 'skip',
  };
  for (const k of LAND_ENV_DROP) delete e[k];
  if (named.length && e.STUDIO_PLAY_MODE === 'full') {
    const list = named.join(';');
    Object.assign(e, {
      STUDIO_LAND_RETRY: '1',
      STUDIO_LAND_RETRY_STAGE: 'play',
      STUDIO_LAND_RETRY_TESTS: list,
      STUDIO_LAND_RETRY_TESTS_PLAY: list,
    });
  }
  return e;
}

function postText(root, r) {
  if (typeof r.text === 'string') return r.text;
  try { return r.log ? fs.readFileSync(path.join(root, r.log), 'utf8') : ''; } catch { return ''; }
}

function postReport(root, engine, r) {
  if (r.report !== undefined) return r.report;
  try {
    const f = path.join(root, '.studio', 'gates', `${engine}-land-stages.json`);
    return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
  } catch { return null; }
}

/**
 * The category of a post-land run that did not pass (infra-red.mjs): the land gate's own infra kind, else the
 * classifier on its log. { cat, infra, why }.
 */
function postRed(root, engine, r) {
  if (r.status === 'pass') return { cat: null, infra: false, why: '' };
  const k = r.infra?.kind;
  if (k && KIND_CAT[k]) return { cat: KIND_CAT[k], infra: true, why: `${k}: ${r.infra.text || r.why}` };
  if (!['red', 'error', 'not-run', 'killed'].includes(r.status)) return { cat: null, infra: false, why: '' };
  // A "[post-land] green|red" verdict means the script reached its end: its own failures count, and nothing was cut short.
  const text = postText(root, r);
  const v = verdictOf(text, postReport(root, engine, r), '');
  const failures = [...(r.failures || []), ...v.failures];
  return classifyRed({ tail: text, exit: r.code ?? null, failures, signal: r.signal || null, finished: v.status !== 'none' });
}

/**
 * The land run of the deferred stages on one commit (lands nothing). An infra red runs once more at once, alone
 * (none with engines.<x>.infraRetry false); an infra red that stays is no answer, never a red, so no innocent lane is
 * reverted for a crashed build. { status: pass|red|unhonoured|infra|moved, failures, redStages, why }.
 */
export async function runPost(a) {
  const { root, engine, repo, target, commit, label, deferred, named = [], postPlay = 'none', env, deps, refPrefix, id, log } = a;
  const ref = `${refPrefix}post-land/${id}`;
  if (git(repo, 'update-ref', `refs/heads/${ref}`, commit, '').status !== 0) {
    return { status: 'infra', why: `could not make the ref ${ref}` };
  }
  const tip = headOf(repo, target);
  const e = await postLand(a, { ...postEnv({ env, postPlay, deferred, named }), ...postQuarantine(root, engine, named) });
  let r;
  let cls = null;
  try {
    const land = deps.land || (await import('./unity-gate.mjs')).runUnityGate;
    for (let n = 0; ; n += 1) {
      try { r = await land({ engine, branch: ref, env: e, label: `${engine} post-land ${label}`, log, ...a.limit }); } catch (err) {
        r = { status: 'error', why: err.message };
      }
      cls = postRed(root, engine, r);
      if (!cls.infra) break;
      const tests = r.failures || [];
      spoolRed(root, { train_id: id, task: label, stage: 'post-land', tests_n: tests.length, first_test: tests[0] || '',
        fail_category: cls.cat, why: cls.why });
      const plan = retryPlan({ cat: cls.cat, retried: n > 0, enabled: a.infraRetry !== false });
      if (!plan.retry || headOf(repo, target) !== tip) break;
      log(`post-land run of ${label}: an infrastructure red (${cls.cat}: ${firstLine(cls.why).slice(0, 160)}): it runs once more, alone`);
    }
  } finally { git(repo, 'update-ref', '-d', `refs/heads/${ref}`); }
  const report = postReport(root, engine, r); noteTourBuild({ root, engine, repo, commit, report, ok: !cls?.infra });
  const build = cls?.infra ? null : buildSaid(postText(root, r), report); // the build's own result tidies the folders below
  const tidied = (x) => {
    const outcome = buildOutcome({ infra: cls?.infra, status: x.status === 'pass' ? 'pass' : r?.status, said: build });
    afterVerdict({ root, engine, outcome, commit, log, ...(a.keepBuild && outcome === 'pass' ? { keepForPlaytest: true } : {}) });
    return x;
  };
  if (headOf(repo, target) !== tip) {
    const now = short(headOf(repo, target));
    const why = `${target} moved (${short(tip)} -> ${now}) during a post-land run, which must land nothing (STUDIO_LAND_PROBE=1)`;
    return tidied({ status: 'moved', why });
  }
  const infraWhy = cls?.infra ? `infrastructure (${cls.cat}): ${firstLine(cls.why)}`.slice(0, 300) : '';
  if (infraWhy) return tidied({ status: 'infra', label: 'infrastructure', fail_category: cls.cat, why: infraWhy });
  const v = verdictOf(postText(root, r), postReport(root, engine, r), commit);
  if (r.status === 'cancelled') return tidied({ status: 'cancelled', why: firstLine(r.why) || 'cancelled' });
  if (!['pass', 'red'].includes(r.status)) return tidied({ status: 'infra', why: `${r.status}: ${firstLine(r.why)}`.slice(0, 300) });
  if (v.status === 'none' || (v.status === 'green') !== (r.status === 'pass')) {
    const why = v.status === 'none'
      ? `the land script was told STUDIO_LAND_ONLY=post-land and ran (${r.status}), but gave ${v.why}`
      : `the land script said "[post-land] ${v.status}" but exited ${r.status}`;
    return tidied({ status: 'unhonoured', why });
  }
  const failures = v.failures.length ? v.failures : (r.failures || []); postLanded(a, e, { ...r, failures });
  const extra = r.status === 'red' ? {
    text: postText(root, r).slice(-4000),
    failureMessages: Array.isArray(r.failureMessages) ? r.failureMessages.slice(0, 20) : [],
  } : {};
  const ran = { status: r.status, failures, redStages: v.redStages, ms: r.ms || 0, stages: r.stages || [], build, ...extra };
  return tidied(judgePost(a, ran, v, r));
}

/** Why the verify loop stops with a hold at this step (outside, capped, or no bisect). */
function stopWhy({ step, st, tip, n, fails }) {
  if (step.step === 'outside') {
    return `the tip ${short(tip)} is red twice after landing, but with every lane together it was green: `
      + 'the red is not one lane\'s (a flaky test or the land records)';
  }
  if (step.step === 'capped') {
    return `the bisect of the red after landing reached its cap with lanes ${step.lo + 2}..${Math.min(step.hi + 1, n)} still in doubt`;
  }
  const rev = st.entries.find((e) => e.afterRevert);
  if (rev) {
    return `the tip ${short(tip)} is still red after the revert of ${rev.afterRevert} (${red3(fails)}); a second revert is a person's call`;
  }
  return `the tip ${short(tip)} is red after landing (${red3(fails)}) and its lanes cannot be bisected (their commits were not told apart)`;
}

/**
 * What a post-land verdict does to the golden frames that wait (harness/visual-post.mjs): green blesses them, red drops them.
 * The pictures of this tip come later (startTour), and their budgets with them. The train never waits; a failure is an alert.
 */
function visualAfter({ root, engine, st, lanes: units, tip, log, deps = {} }, verdict) {
  const lanes = units.flatMap(laneRecordsOf);
  const said = (r) => {
    if (!r?.problems?.length) return;
    const m = `golden frames after landing on ${short(tip)}: ${r.problems.slice(0, 3).join('; ')}`;
    alert(root, engine, 'visual', 'warn', m, { tip, problems: r.problems.slice(0, 10) }, true);
  };
  const a = { root, engine, commit: tip, lanes, st, verdict, log };
  const step = async () => (deps.afterPostVerdict || (await import('./visual-post.mjs')).afterPostVerdict)(a);
  const failed = (e) => `the visual step after landing on ${short(tip)} failed: ${firstLine(e?.message || e)}`;
  step().then(said).catch((e) => alert(root, engine, 'visual-failed', 'warn', failed(e), { tip, verdict }, true));
}

/** The verify loop's tip is green: the landings are verified. */
function verifiedGreen({ root, engine, repo, st, lanes, tip, deferred, step, log, id, env, deps, cfg }) {
  const landed = { entries: st.entries };
  remember(st, { kind: 'verified', tip, lanes: lanes.flatMap(tasksOf), flaky: step.flaky, runs: st.verify.results.length });
  const who = lanes.length ? lanes.flatMap(tasksOf).join(', ') : 'the revert';
  const second = step.flaky ? ', on a second run: the first red was flaky' : '';
  const m = `${who} verified after landing on ${short(tip)} (${deferred.join(' and ') || 'deferred stages'} green${second})`;
  ladderStep({ root, engine, cfg, verdict: 'green', check: id, trains: st.entries.map((e) => e.train), deps: { log } });
  st.entries = []; st.verify = null;
  saveState(root, engine, st);
  visualAfter({ root, engine, st: landed, lanes, tip, log, deps }, 'green');
  if (deferred.includes('build')) {
    startTour({ root, engine, repo, st: landed, tip, id, env, log, deps }).catch((e) => log(`no tour after the green check: ${e.message}`));
  }
  log(m);
  alert(root, engine, 'verified', 'ok', m, { tip, lanes: lanes.flatMap(tasksOf), flaky: step.flaky });
}

/**
 * One post-land run of the verify loop (the tip or a lane's prefix) and its result. { done: result } ends the tick with
 * that result; {} goes on to the next step of the loop.
 */
async function verifyRun(c, step, fails) {
  const { root, engine, repo, target, st, tp, lanes, tip, n, deferred, id, log, deps, refPrefix, env, update, cfg } = c;
  const commit = step.k === n ? tip : lanes[step.k].prefix;
  const named = postNames(c, step);
  const what = step.k === n ? `the tip ${short(tip)}` : `${lanes[step.k].task}'s prefix ${short(commit)} (${step.why})`;
  update({ stage: 'post-land', postLandTip: tip, now: `post-land check of ${what}` });
  const byName = named.length ? `, ${named.length} test(s) by name` : '';
  log(`post-land run of ${what}${byName}: ${deferred.join(' and ') || 'the deferred stages'}`);
  const unit = lanes[step.k];
  const kind = step.k === n ? 'post-land' : unit?.kind === 'base' ? 'base' : 'bisect';
  const label = step.k === n ? 'tip' : unit?.task || unit?.unit || kind;
  const postPlay = tp.postPlay;
  const infraRetry = infraRetryOn(cfg);
  const r = await runPost({ root, engine, repo, target, commit, label, deferred, named, postPlay, env, deps, refPrefix, id, log,
    infraRetry, keepBuild: step.k === n, limit: stepLimit(c, named) });
  c.runs.push({ label, kind, ms: r.ms || 0, stages: r.stages || [] });
  if (r.status === 'red' && step.k === n) c.redTip = r; const end = postEnd(c, step, r); if (end) return { done: end };
  if (r.status === 'cancelled') {
    c.open = true;
    st.verify.open = true;
    saveState(root, engine, st);
    return { done: { go: false, cancelled: true, message: 'two-phase landing: post-land check cancelled' } };
  }
  if (r.status === 'infra') {
    c.open = true;
    st.verify.open = true;
    saveState(root, engine, st);
    log(`post-land run of ${what} gave no answer (${r.why}); asked again by the next train`);
    ladderStep({ root, engine, cfg, verdict: 'infra', check: id, trains: st.entries.map((e) => e.train), deps: { log } });
    const message = `two-phase landing: the post-land check gave no answer (${r.why}); ${st.entries.length} landing(s) wait`;
    return { done: { go: st.entries.length < tp.maxUnverified, message } };
  }
  if (r.status === 'unhonoured' || r.status === 'moved') {
    c.noVerdict = r.status;
    const kind = r.status === 'moved' ? 'post-land-moved' : 'not-honoured';
    return { done: { go: false, message: holdTrains(root, engine, st, { kind, tip, why: r.why }, { cfg, check: id }) } };
  }
  const failures = (r.failures || []).slice(0, 50);
  const excerpt = r.status === 'red' ? postText(root, r).slice(-4000) : '';
  const msgs = Array.isArray(r.failureMessages) ? r.failureMessages.slice(0, 20) : [];
  const row = {
    k: step.k, commit, status: r.status, failures, redStages: r.redStages || [], at: new Date().toISOString(),
    ...(msgs.length ? { failureMessages: msgs } : {}), ...(excerpt ? { excerpt } : {}),
  };
  st.verify.results.push(r.build ? { ...row, build: r.build } : row);
  saveState(root, engine, st);
  if (r.status === 'red' && step.k === n && st.verify.results.length === 1) {
    const said = redSaid(r.failures || [], r.facts);
    const m = `the tip ${short(tip)} is red after landing ${lanes.flatMap(tasksOf).join(', ')} (${said}): bisecting`;
    alert(root, engine, 'red', 'warn', m, { tip, tests: (r.failures || []).slice(0, 10) }, true);
    visualAfter({ root, engine, st, lanes, tip, log, deps }, 'red');
  }
  return {};
}

/**
 * The build and the tour after a check that ended red (a revert, a pinned unit, pinned outside, a hold, the guard),
 * once per check and after the verdict's own runs: the bisect and the revert decide first, the build only adds evidence.
 * Not after a green end, a check left open for the next train (no answer), or a moved or unhonoured run.
 */
async function afterRedEnd(c) {
  const red = c.redTip || c.redBefore;
  if (c.green || c.open || c.noVerdict || !red || c.built) return;
  c.built = true;
  const said = (e) => c.log(`no build or tour after the red check: ${e.message}`);
  await redBuildAndTour({ ...c, runPost, first: red, infraRetry: infraRetryOn(c.cfg) }).catch(said);
}

/**
 * Before the first bisect run of a red tip: null (bisect it), or the end of the tick when the bisect would run past its
 * budget (bisect-budget.mjs): its tests are quarantined with a fix task on the board and the trains go on, else the trains
 * hold. A red build, or a red that names no test, has nothing to quarantine and is bisected.
 */
async function overBudget(c, first, fails) {
  const { root, engine, st, tip, lanes, cfg, deps, log, id } = c;
  const { medianStepMin = stepMinutes(c), secondGateFree = false, runs } = c;
  const bd = bisectBudgetDecision({ unitsCount: lanes.length, cfg, medianStepMin, secondGateFree, runs });
  if (!bd.overBudget) return null;
  const { estimatedBisectMin, maxMin } = bd;
  const est = `the bisect of ${short(tip)} is estimated at ${estimatedBisectMin} min, over its budget of ${maxMin}`;
  const say = (kind, m, x) => {
    log(m);
    alert(root, engine, kind, 'warn', m, { tip, estimatedBisectMin, maxMin, lanes: lanes.length, failing: fails.length, ...x });
  };
  if (bd.action === 'bisect' || !fails.length || first?.redStages?.includes('build')) {
    const why = bd.action === 'bisect' ? 'a second gate is free' : 'the red has no test to quarantine';
    say('bisect-over-budget', `${est}; ${why}: it is bisected`);
    return null;
  }
  const q = await quarantineBisectOverBudget({
    root, engine, tests: fails, from: st.entries[0]?.from || tip, tip, failureMessages: first?.failureMessages || [],
    logExcerpt: first?.excerpt || '', estimatedBisectMin, maxMin, train: id, createTask: deps.createTask || null,
  });
  Object.assign(st.verify, { terminated: true, open: false, verdict: 'red' });
  if (!q.ok) {
    const hold = { kind: q.kind, tip, why: `${est}, and it was not quarantined: ${q.why}`, tests: fails.slice(0, 10) };
    return { go: false, message: holdTrains(root, engine, st, hold, { cfg, check: id }) };
  }
  st.verify.quarantined = { task: q.task, tests: q.tests, until: q.until, rule: q.rule };
  saveState(root, engine, st);
  say('bisect-skipped', `${est}: ${q.tests.join(', ')} quarantined (fix task ${q.task}); trains go on`,
    { quarantined: q.tests.length, task: q.task, already: Boolean(q.already) });
  return { go: true, quarantined: true, task: q.task, tests: q.tests, until: q.until, estimatedBisectMin };
}

/** A due verify: run the tip and the bisect steps until green, a guilty lane, or a hold. */
async function verifyLoop(c) {
  const { root, engine, repo, target, st, tp, lanes, tip, n, bisectOk, flaky, id, log, deps, refPrefix, env, cfg } = c;
  for (let guard = 0; guard < 24; guard += 1) {
    const first = st.verify.results.find((x) => x.k === n && x.status === 'red');
    const fails = first?.failures || [];
    const step = rankedStep(c, verifyStep({ n, results: st.verify.results, flakyOnly: fails.length > 0 && fails.every(flaky), bisectOk }));
    if (step.step === 'green') { c.green = true; verifiedGreen({ ...c, step }); return { go: true }; }
    if (step.step === 'guilty') {
      saveState(root, engine, st);
      const tests = st.verify.results.find((x) => x.k === step.k)?.failures || fails;
      return revertLane({ root, engine, repo, target, st, tp, lanes, k: step.k, tests, id, log, deps, refPrefix, env, cfg });
    }
    if (step.step !== 'run') {
      st.verify.terminated = true; st.verify.open = false; st.verify.verdict = 'red';
      const kind = step.step === 'outside' ? 'red-outside' : step.step;
      const hold = { kind, tip, why: stopWhy({ step, st, tip, n, fails }), tests: fails.slice(0, 10) };
      return { go: false, message: holdTrains(root, engine, st, hold, { cfg, check: id }) };
    }
    if (step.k !== n && !c.budgetChecked) {
      c.budgetChecked = true;
      const over = await overBudget(c, first, fails);
      if (over) return over;
    }
    const v = await verifyRun(c, step, fails);
    if (v.done) return v.done;
  }
  st.verify.terminated = true; st.verify.open = false; st.verify.verdict = 'red';
  return { go: false, message: holdTrains(root, engine, st, { kind: 'capped', tip, why: 'the post-land check took too many runs' }) };
}

/**
 * The train's step before it picks a batch (only when twoPhase is on): a held engine stays held; a due verify runs here,
 * under the train's lock, one land run at a time. { go: true } lets the train go on; { go: false, message } ends it.
 */
export async function twoPhaseTick(a) {
  const { root, engine = 'unity', cfg = {}, repo, target, queued = 0, id, log = () => {}, env = process.env } = a;
  const { deps = {}, refPrefix = 'unity-train/', update = () => {} } = a;
  const tp = liveTwoPhase(root, engine, cfg);
  if (!tp.on) return { go: true };
  for (const n of tp.notes) log(`engines.${engine}.${n}`);
  const st = readState(root, engine);
  if (st.hold) {
    const since = String(st.hold.at).slice(0, 16);
    const status = `node harness/two-phase.mjs status --engine ${engine}`;
    return { go: false, message: `two-phase landing holds the ${engine} trains since ${since}: ${st.hold.why} (${status})` };
  }
  let lanes = bisectPlan(st, cfg).lanes;
  if (st.pending && tp.revert === 'auto') {
    const k = lanes.findIndex((l) => l.task === st.pending.task);
    if (k >= 0) {
      const tests = st.pending.tests || [];
      const v = await revertLane({ root, engine, repo, target, st, tp, lanes, k, tests, id, log, deps, refPrefix, env, cfg });
      if (!v.go) return v;
      lanes = bisectPlan(st, cfg).lanes;
    } else { st.pending = null; saveState(root, engine, st); }
  }
  const tip = headOf(repo, target);
  inheritVerdict({ root, engine, repo, st, tip, cfg, log });
  if (!a.force && st.verify?.tip === tip && !st.verify.open) {
    if (st.verify.cleared) {
      log(`the red post-land record of ${short(tip)} was cleared by ${st.verify.cleared.by}: not checked again until the tip moves`);
      return { go: true, reused: true, status: finishedTipVerdict(st.verify, tip)?.status || 'cleared' };
    }
    const fv = finishedTipVerdict(st.verify, tip);
    if (fv?.terminated) {
      const ok = fv.status === 'green' || Boolean(st.verify.acknowledged || st.verify.quarantined?.task);
      log(`reusing finished ${fv.status} post-land verdict on ${short(tip)} (no Unity re-run)`);
      return {
        go: ok, reused: true, status: fv.status, failures: fv.row.failures || [],
        ...(ok ? {} : { message: `reused finished red post-land verdict on ${short(tip)}: ${red3(fv.row.failures || [])}` }),
      };
    }
  }
  const due = verifyDue({ st, tp, queued, tip });
  if (!due.due) { if (due.why) log(due.why); return { go: true, ...(due.reused ? { reused: true, status: due.status } : {}) }; }
  const pre = await preemptGate({ root, engine, cfg, tp, st, due, tip, secondGateFree: a.secondGateFree, log, deps: deps.schedule || {} });
  const early = preemptOutcome(pre); if (early) return early;
  log(`post-land check: ${due.why}`);
  if (!st.verify || st.verify.tip !== tip || a.force) st.verify = { tip, results: [], at: new Date().toISOString() };
  const deferred = [...new Set(st.entries.flatMap((e) => e.deferred || []))].filter((x) => x === 'build' || tp.postPlay === 'rest');
  const bisectOk = bisectPlan(st, cfg).bisectOk;
  const flaky = flakyIn(root, engine, cfg);
  const n = lanes.length;
  const redBefore = st.verify.results.find((x) => x.k === n && x.status === 'red') || null;
  const c = { root, engine, repo, target, st, tp, lanes, tip, n, deferred, bisectOk, flaky, runs: [], redBefore };
  Object.assign(c, { id, log, deps, refPrefix, env, cfg, update, secondGateFree: a.secondGateFree, medianStepMin: a.medianStepMin });
  const out = await verifyLoop(c);
  await afterRedEnd(c);
  const times = stageTimes(c.runs);
  alert(root, engine, 'check-end', out.go ? 'ok' : 'warn', `post-land check of ${short(tip)} ended after ${times.runs} run(s)`,
    { tip, train: id, go: out.go, open: Boolean(c.open), ...times });
  return out;
}
