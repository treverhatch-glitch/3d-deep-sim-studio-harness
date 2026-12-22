/**
 * harness/train-extra.mjs — pieces of the engine train (harness/unity-train.mjs) moved out of its long closures whole:
 * the pre-land playthrough gate, the run hints a land command gets, the hang retry step, the two-phase landing calls,
 * the land-alone marks and a few one-call helpers. The train passes what a piece reads as one context object `px`
 * ({ root, engine, id, by, s, repo, target, env, deps, dryRun, log, update, ev, drop, spent, chain, prefix, rcfg, union })
 * and acts on what it returns; none of them reads the train's other state.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLimitedSync } from './run-limited.mjs';
import { readJson } from './fsafe.mjs';
import { git, short8 as short } from './helpers.mjs';
import { playFocusConfig, ownPaths, removeCheckout, rulesCheckout } from './engine-rules.mjs';
import { hangStep } from './land-hang.mjs';
import { spoolRed, infraRetryOn } from './infra-red-log.mjs';
import { footprintOf, footprintOwners } from './lane-groups.mjs';
import { clockHints } from './game-clock.mjs';
import { speedOf } from './land-watch.mjs';
import { recycleDefaults, recycleHint } from './test-recycle.mjs';
import { machineHeadroom, secondStageAdmit } from './machine-headroom.mjs';
import { writeRamTrace } from './ram-trace.mjs';
import { holdsToRelease, recordedHolds } from './red-repeat.mjs';
import { aloneExpiry, aloneLine, releaseLane } from './train-hold.mjs';
import { landStages, stampJob, trainStageDone } from './stats/hooks.mjs';
import { twoPhaseOf, twoPhaseTick, preLandEnv, recordLanding, readState as twoPhaseState, preLandStep, runPlaythrough } from './two-phase.mjs';
import { afterTrainEnd } from './build-cleanup.mjs';
import { costHints } from './train-extra2.mjs';

export { withRulesSkip, shapePick, ownersWith, playPick, playVia, compiledKeyed, settledFull, handInVerify } from './train-extra2.mjs';

const err = (why) => ({ status: 'error', why, failures: [], redLanes: [], seconds: 0 });

/** One play-through run of `lanesOf` merged on the target, on a ref of its own that is removed after the run. */
function play1(px, { group, tip, merged }, lanesOf, name) {
  const { root, engine, id, s, repo, target, env, deps } = px;
  const c = lanesOf === group && merged ? { head: merged } : px.chain(repo, tip, lanesOf, id, engine, { union: px.union });
  if (!c.head || c.error) return err(c.error || 'the lanes do not merge');
  const made = `${px.prefix}${id}-play-${name}`;
  if (git(repo, 'update-ref', `refs/heads/${made}`, c.head).status !== 0) return err(`could not make the ref ${made}`);
  // {dir} in the command: a throwaway checkout of that commit (the rules check's kind, with its sparse paths), removed after.
  const wantDir = /\{dir\}/.test(String(s.cfg.preLand?.playthrough?.command || ''));
  const dir = wantDir ? path.join(root, '.studio', 'tmp', `playthrough-${id}-${name}`) : '';
  try {
    if (wantDir) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      removeCheckout(repo, dir);
      const co = rulesCheckout({ repo, sha: c.head, dir, cfg: px.rcfg || {}, env });
      if (!co.ok) return err(`could not check ${short(c.head)} out for the playthrough: ${co.why}`);
    }
    return (deps.playthrough || runPlaythrough)({
      cfg: s.cfg, branch: made, target, folder: s.folder || repo, dir: dir.split(path.sep).join('/'),
      cwd: s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : (s.folder || repo), lanes: lanesOf.map((l) => l.task), env, run: runLimitedSync,
    });
  } finally { if (wantDir) removeCheckout(repo, dir); git(repo, 'update-ref', '-d', `refs/heads/${made}`); }
}

/** The lanes the pre-land playthrough convicted are handed back by name, each with its own words. */
function dropPlayed(px, { group, tip }, { out, alone, first }) {
  const { engine, target } = px;
  for (const l of out) {
    const mine = alone[l.task] || first;
    const tests = mine.failures.length ? mine.failures : first.failures;
    const tail = String(mine.why || '').split('\n').slice(-6).map((x) => `  ${x}`).join('\n');
    const named = tests.length ? `: ${tests.slice(0, 5).join(', ')}` : '';
    px.drop(l, `refused before the land run: the pre-land playthrough (engines.${engine}.preLand.playthrough) is red with `
      + `${l.branch} on ${target} at ${short(tip)}${named}.\n${tail}\nFix it on the branch and queue it again.`,
    { cause: 'playthrough', evidence: { tests } });
  }
}

/**
 * The playthrough stage of the pre-land gate for `group` on `tip`. Red: the lanes it names (one lane alone is its own red;
 * several lanes that it does not tell apart are each played alone on the target) are handed back by name, never a halving
 * search. { dropped: true, why } | { stage } (the record of a pass) | {} (no verdict: the land run goes on).
 */
async function playGate0(px, group, tip, { merged = null } = {}) {
  const { engine, id, by, s, log, update, ev } = px;
  const tasks = group.map((l) => l.task);
  const run1 = (lanesOf, name) => play1(px, { group, tip, merged }, lanesOf, name);
  update({ stage: 'playthrough', now: `pre-land playthrough: ${tasks.join(', ')}` });
  const p0 = Date.now();
  const first = await run1(group, 'batch');
  const say = (status, msg, meta = {}) => ev('playthrough', id, msg, {
    agent: by, status, ...(status === 'blocked' ? { to: 'producer' } : {}),
    meta: { status: first.status, seconds: first.seconds, lanes: tasks, ...meta } });
  const t = tasks.join(', ');
  const why1 = String(first.why).split('\n')[0];
  if (first.status === 'pass') {
    log(`[unity-train] ${id}: pre-land playthrough of ${t}: green in ${first.seconds} s`);
    say('ok', `pre-land playthrough of ${t}: green in ${first.seconds} s; the land run starts now`);
    return { stage: { name: 'playthrough', status: 'pass', seconds: first.seconds } };
  }
  if (first.status !== 'red') {
    log(`[unity-train] ${id}: pre-land playthrough of ${t} gave no verdict (${first.status}: ${why1}); the land run goes on`);
    say('warn', `pre-land playthrough of ${t}: no verdict (${first.status}: ${why1.slice(0, 200)}); the land run goes on without it`);
    return {};
  }
  const done = [{ stage: 'playthrough', status: 'red', redLanes: first.redLanes }];
  let st = preLandStep({ cfg: s.cfg, done, lanes: tasks });
  const alone = {};
  if (st.step === 'each') {
    for (const l of group) {
      update({ stage: 'playthrough', now: `pre-land playthrough of ${l.task} alone (the batch's was red)` });
      alone[l.task] = await run1([l], String(l.task).replace(/[^A-Za-z0-9._-]/g, '_'));
    }
    done[0] = { ...done[0], each: true, redLanes: group.filter((l) => alone[l.task].status === 'red').map((l) => l.task) };
    st = preLandStep({ cfg: s.cfg, done, lanes: tasks });
  }
  if (st.step !== 'eject') {
    log(`[unity-train] ${id}: pre-land playthrough of ${t} is red, but no lane is red alone: the land run judges the batch`);
    say('warn', `pre-land playthrough of ${t}: red together, no lane red alone; the land run judges the batch`,
      { failures: first.failures });
    return {};
  }
  const out = group.filter((l) => st.lanes.includes(l.task));
  dropPlayed(px, { group, tip }, { out, alone, first });
  const goOn = tasks.length > out.length ? `; ${tasks.filter((x) => !st.lanes.includes(x)).join(', ')} go on` : '';
  const secs = Math.round((Date.now() - p0) / 1000);
  const why = `the pre-land playthrough is red: ${out.map((l) => l.task).join(', ')} handed back by name in ${secs} s${goOn}`;
  log(`[unity-train] ${id}: ${why}`);
  say('blocked', why, { ejected: out.map((l) => l.task), failures: first.failures, byName: true });
  return { dropped: true, why };
}

/**
 * The pre-land gate's first stage (preLandStep): the playthrough of the batch as it would land, before any long stage.
 * `skip`: the caller's own reasons not to play; step() is the train's preLandStep for this group.
 * { ret } is the result the caller returns (lanes handed back);
 * { stage } the record of a pass; {} no verdict or not played. playedGroups remembers a group that was played.
 */
export async function playFirst(px, { group, tip, merged, gkey, skip, playedGroups, step }) {
  if (skip || playedGroups.has(gkey) || step().stage !== 'playthrough') return {};
  const p0 = Date.now();
  let pt;
  try { pt = await playGate0(px, group, tip, { merged }); } finally { px.spent.playthrough += Date.now() - p0; }
  if (pt.dropped) return { ret: { status: 'rules-dropped', ok: false, why: pt.why, failures: [] } };
  playedGroups.add(gkey);
  return pt.stage ? { stage: pt.stage } : {};
}

/**
 * The run hints a land command gets as the "run" key of its STUDIO_ENGINE_TUNE JSON (unity-gate.mjs). lockstep: the fixed
 * tick, the seed and the dev speed (game-clock.mjs) of a studio that sets engines.<x>.play.lockstep. recycle: when the test
 * runner restarts its process (test-recycle.mjs), from a recorded per-group RAM trace, else from the machine's headroom.
 */
export function runHintsOf(px) {
  const { root, engine, id, s, env, dryRun, log } = px;
  let recycleTold = null;
  let recycleAt = 0;
  let recycleSaid = false;
  const lockstepHint = () => {
    const l = s.cfg.play?.lockstep;
    if (!l || typeof l !== 'object') return {};
    const speed = () => Number(speedOf(root, engine, env)?.n) || 1;
    try { return clockHints({ tickHz: Number(l.tickHz) || 60, speed: speed(), seed: l.seed ?? 1 }); } catch { return {}; }
  };
  const recycleEnv = () => {
    if (!recycleTold || Date.now() - recycleAt > 60000) {
      recycleAt = Date.now();
      const trace = readJson(path.join(root, '.studio', 'engine', `${engine}-ram-trace.json`));
      const rows = Array.isArray(trace?.rows) ? trace.rows : Array.isArray(trace) ? trace : [];
      const d = recycleDefaults({ trace: rows, totalRamGb: os.totalmem() / 1024 ** 3, headroom: machineHeadroom({ env }) });
      // Play's two halves (headless and with a graphics device) may run at once only when the machine has the room now
      // (machine-headroom.mjs secondStageAdmit): arithmetic at every land run, never a switch. A missing sensor says no.
      const two = secondStageAdmit({ headroom: machineHeadroom({ env }) });
      recycleTold = { ...recycleHint(d), playParallel: two.ok };
      if (!two.ok && two.missing?.length && !dryRun && !recycleSaid) {
        log(`[unity-train] ${id}: Play's halves run one after the other: ${two.why}`);
      }
      if (d.missing && !dryRun && !recycleSaid) {
        log(`[unity-train] ${id}: MISSING TELEMETRY: no per-group RAM trace for ${engine}; the test runner is told to recycle `
          + `after ${d.k} groups or at ${d.capGb} GB (from the machine's headroom)`);
      }
      recycleSaid = true;
    }
    return recycleTold;
  };
  // play: the land run's Play selection (its graphics tier); built: { tree, command } of a compile-first (compile reuse).
  return (group, play = null, built = null) => ({
    ...recycleEnv(), ...lockstepHint(), ...costHints(px, play, built), lanes: group.map((l) => l.task),
  });
}

/**
 * After each land run: the RAM trace (ram-trace.mjs) from the run's [ram] lines (r.ramLines) and the sample files.
 * engines.<x>.ramTrace false: not written. A failure is said in the train log; the train goes on.
 */
export function traceAfterLand(px, r, write = writeRamTrace) {
  if (px.s?.cfg?.ramTrace === false) return null;
  try { return write(px.root, px.engine, { train: px.id, lines: r?.ramLines || [], defaultStage: 'play' }); } catch (e) {
    px.log(`[unity-train] ${px.id}: the RAM trace was not written: ${e.message}`);
    return { ok: false, why: e.message };
  }
}

/**
 * The machine's failures (land-hang.mjs: a hung run, the graphics device, a native crash, the test host, the machine):
 * once more at once, no wait (infraRetry false: only the first three); a second one stops, labelled infrastructure.
 * Never a lane's red.
 * Returns { act: 'retry' | 'stop' | null, r } (r with the infra label on a stop).
 */
export function hangRound(px, { r, hungRetried, gkey, group }) {
  const { id, by, log, ev } = px;
  if (!px.dryRun) landStages(px.root, { train_id: id, engine: px.engine, stages: r.stages });
  if (!px.dryRun) traceAfterLand(px, r);
  const hs = hangStep({ kind: r.status === 'not-run' ? r.infra?.kind : null, retried: hungRetried, enabled: infraRetryOn(px.s?.cfg) });
  const why = r.infra?.text || r.why;
  if (hs.cat && !px.dryRun) spoolRed(px.root, { train_id: id, task: gkey, stage: 'land', fail_category: hs.cat, why });
  if (hs.step === 'retry') {
    log(`[unity-train] ${id}: ${hs.why} (${String(r.why || '').slice(0, 200)})`);
    const text = String(r.infra?.text || '').slice(0, 160);
    ev('infra_retry', id, `the land of ${gkey} did not run (${r.infra.kind}: ${text}): one more run now; nobody is blamed`,
      { agent: by, to: 'producer', status: 'warn',
        meta: { lanes: group.map((l) => l.task), kind: r.infra.kind, infra: true, fail_category: hs.cat } });
    return { act: 'retry', r };
  }
  if (hs.step === 'stop') {
    log(`[unity-train] ${id}: ${hs.why}`);
    return { act: 'stop', r: { ...r, infra: { ...r.infra, label: hs.label, fail_category: hs.cat } } };
  }
  return { act: null, r };
}

/**
 * Before a train boards: locks of dead processes and the harness's own orphaned engine processes are reclaimed
 * (harness/daemon-watchers.mjs). Then two-phase landing (engines.<x>.twoPhase, off by default): a held engine stays held,
 * a due post-land check runs. Null: go on.
 */
export async function twoPhaseHold(px, queued, queue = null) {
  const { root, engine, id, s, repo, target, env, deps, log } = px;
  if (!px.dryRun) {
    try {
      await (await import('./daemon-watchers.mjs')).reclaimBeforeBoarding(root, { engine, log });
    } catch { /* a tidy-up, never a stop */ }
  }
  if (px.dryRun || !twoPhaseOf(s.cfg).on) return null;
  const tp = await twoPhaseTick({ root, engine, cfg: s.cfg, repo, target, queued, id, log: (m) => log(`[unity-train] ${id}: ${m}`),
    env, deps: { ...deps, schedule: { board: deps?.board, ...(deps?.schedule || {}), ...(queue ? { queue } : {}) } },
    refPrefix: px.prefix, update: px.update, secondGateFree: px.secondGateFree === true });
  return tp.go ? null : (tp.message || 'two-phase landing: the post-land check holds this train');
}

/** Two-phase: a landing run is told STUDIO_LAND_ONLY=pre-land and its Play Mode stage by twoPhase.preLandPlay. Null: off. */
export function preLandApply(px, { noLand, fullWhy, landEnv, first }) {
  const { root, engine, id, s, log } = px;
  const preLand = !noLand && !fullWhy && twoPhaseOf(s.cfg).on ? preLandEnv(twoPhaseOf(s.cfg), twoPhaseState(root, engine)) : null;
  if (preLand) {
    for (const k of preLand.del) delete landEnv[k];
    if (preLand.set.STUDIO_PLAY_MODE) landEnv.STUDIO_PLAY_MODE = preLand.set.STUDIO_PLAY_MODE;
    if (preLand.note && first) log(`[unity-train] ${id}: ${preLand.note}`);
  }
  return preLand;
}

/** Two-phase: a landing whose script deferred a stage waits for its post-land check (recordLanding never throws). */
export function recordTwoPhase(px, { r, group }) {
  const { root, engine, id, s, repo, log } = px;
  if (!px.dryRun) for (const l of group) stampJob(root, { task: l.task, train_id: id, verified_outcome: 'landed' });
  if (px.dryRun || !r.landedFrom || !twoPhaseOf(s.cfg).on) return null;
  const text = (() => { try { return fs.readFileSync(path.join(root, r.log || ''), 'utf8'); } catch { return ''; } })();
  return recordLanding({ root, engine, repo, train: id, from: r.landedFrom, to: r.newTip, lanes: group, text,
    report: readJson(path.join(root, '.studio', 'gates', `${engine}-land-stages.json`)), play: r.play || null,
    log: (m) => log(`[unity-train] ${id}: ${m}`) });
}

/** True when two-phase landing deferred 'build' (two-phase-post startTour fires after-land once built). */
export const defersBuild = (rec) => Boolean(rec?.recorded && Array.isArray(rec.deferred) && rec.deferred.includes('build'));

/**
 * A failing test nobody owns by class or file is suspected of the lanes whose footprint (the Play focus map over their
 * diff) holds its class. A suspicion only, so only where an owner leaves on the alone-proof (the guilty-lane rule).
 */
export function footOwnersOf({ on, cfg, tests, cls, byFile, ls, repo, tip }) {
  let byFoot = {};
  if (on()) {
    try {
      const loose = tests.filter((t) => !(cls[t] || []).length && !(byFile[t] || []).length);
      const map = playFocusConfig(cfg)?.map || [];
      const lanes = ls.map((l) => ({ task: l.task, footprint: footprintOf({ files: ownPaths(repo, tip, l.head) || [], map }) }));
      if (loose.length && map.length) byFoot = footprintOwners({ tests: loose, lanes });
    } catch { byFoot = {}; }
  }
  return byFoot;
}

/** A hold the red ranker's common-lane rule placed for a test that has since joined the flaky list is released. */
export async function releaseFlaky({ root, engine, id, env, log }, flaky) {
  try {
    for (const h of holdsToRelease({ holds: recordedHolds(root, engine), flaky })) {
      const rl = await releaseLane(root, { task: h.task, by: `${engine}-train`, env });
      if (rl.ok) log(`[unity-train] ${id}: ${h.test} is on the flaky list now: the hold on ${h.task} is released`);
    }
  } catch { /* a hold that stays is said by train status */ }
}

/** A target-red quarantine is stored for at most 48 h with one fix task (engine-quarantine.mjs quarantineTargetRed). */
export async function storeTargetRed({ engine, id, target, log }, known, store) {
  try {
    const q = await store();
    const fix = q.task ? ` (fix task ${q.task})` : '';
    const said = q.ok ? `${known.length} test(s) red on ${target} alone are quarantined until ${q.until.slice(0, 16)}${fix}`
      : `the quarantine was not stored: ${q.why}`;
    log(`[unity-train] ${id}: ${said}`);
  } catch (e) { log(`[unity-train] ${id}: the quarantine could not be stored: ${String(e?.message || e).split('\n')[0]}`); }
}

/** A queue entry marked to land alone (`by` says who, kept the first time); it keeps the time and its expiry. */
export function markAlone(e, markBy) {
  if (markBy && !e.alone) e.aloneBy = markBy;
  if (!e.alone) { e.aloneAt = new Date().toISOString(); e.aloneUntil = aloneExpiry(); }
  e.alone = true;
}

/** A queue entry no longer lands alone. */
export function unmarkAlone(e) { for (const k of ['alone', 'aloneBy', 'aloneAt', 'aloneUntil']) delete e[k]; }

/** The status lines for land-alone marks past their expiry, each with the command that takes it back (train-hold.mjs aloneLine). */
export function aloneLines(queue) {
  const out = [];
  try {
    for (const e of queue()) { const al = e.alone ? aloneLine({ ...e, task: e.task }) : ''; if (al) out.push(`${e.task}: ${al}`); }
  } catch { /* the queue lines stand */ }
  return out;
}

/** The minutes the train spent, by stage (spent is in ms). */
export function minutesOf(spent, t0, px = null, res = null) {
  trainEnded(px, res);
  const one = (x) => Math.round(x / 6000) / 10;
  return { total: one(Date.now() - t0), compile: one(spent.compile), rules: one(spent.rules), wait: one(spent.wait), land: one(spent.land),
    ...(spent.playthrough ? { playthrough: one(spent.playthrough) } : {}) };
}

/**
 * update() for a train body: a patch with `stage` ends the stage running (kept in `stages` with its length and
 * `closeDetail`, if it ran 2 s or more) and starts the named one at the same moment (any reserveStage marker is cleared).
 * Each finished stage also goes to the stats logbook (train_stages) with the train's running total, except in a dry run.
 */
export function stageUpdate(update, { root = null, id = null, engine = null, dryRun = false } = {}) {
  const done = [];
  let cur = null;
  let total = 0;
  let round = 0;
  return (patch) => {
    if (!patch.stage) return update(patch);
    const { stage, closeDetail, ...rest } = patch;
    const at = Date.now();
    if (cur && at - cur.at >= 2000) {
      done.push({ name: cur.name, ms: at - cur.at, ...(closeDetail ? { detail: closeDetail } : {}) });
      total += (at - cur.at) / 1000;
      const name = cur.name === 'land' ? `land round ${++round}` : cur.name;
      if (root && !dryRun) trainStageDone(root, { train_id: id, engine, stage: name, seconds: (at - cur.at) / 1000, total_seconds: total });
    }
    cur = { name: stage, at };
    // A new stage drops a reserve marker (stage-reserve.mjs) unless the patch sets one: an editor may start next.
    return update({ reserveStage: null, partGb: null, ...rest, stage: cur, stages: done.slice(-30) });
  };
}

/** A train that ended red or cancelled leaves no failed or crashed build folder behind (harness/build-cleanup.mjs). */
function trainEnded(px, res) {
  if (!px || !res || px.dryRun) return;
  const red = !res.landed?.length && (res.dropped?.length || res.notRun || res.killed);
  const outcome = res.cancelled ? 'cancelled' : red ? 'red' : null;
  if (!outcome) return;
  try { afterTrainEnd({ root: px.root, engine: px.engine, outcome, log: px.log }); } catch { /* a tidy-up, never a stop */ }
}
