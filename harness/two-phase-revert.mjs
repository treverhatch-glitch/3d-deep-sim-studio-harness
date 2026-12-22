/**
 * harness/two-phase-revert.mjs — the revert of a guilty lane after a red post-land run (harness/two-phase-post.mjs).
 * The revert commit is checked before it lands; revert "propose" waits on a ref and the trains hold until a person
 * applies it. The guilty lane's task is reopened with the failing tests named.
 */
import { git, short8 as short } from './helpers.mjs';
import { emitEvent } from './event.mjs';
import { saveState, remember, alert } from './two-phase-state.mjs';
import { headOf, revertCommit, landBusy, moveTarget } from './two-phase-git.mjs';
import { pinsOf, revertTarget, tasksOf, unitLabel, laneRecordsOf } from './bisect-units.mjs';
import { ladderStep, verdictOfHold } from './post-land-ladder.mjs';
import { signal as realSignal } from './signals.mjs'; import { conflictEnd } from './red-verdict.mjs';

const red3 = (tests) => tests.slice(0, 3).join(', ') || 'deferred stages';
// The revert's own holds: the check's verdict (a pinned red) is already counted where the red was pinned.
const NO_LADDER = { ladder: false };
const trainsOf = (st) => [...new Set((st.entries || []).map((e) => e.train).filter(Boolean))];
const unitTasks = (u) => tasksOf(u).join(' + ') || unitLabel(u);
const firstLine = (x) => String(x || '').split('\n')[0];

/**
 * Hold every train of the engine: the state, one event and one notice. The message. o { cfg, check, deps }: a hold that
 * ends a post-land check is also its ladder verdict (post-land-ladder.mjs verdictOfHold), counted once per check.
 */
export function holdTrains(root, engine, st, hold, o = {}) {
  st.hold = { at: new Date().toISOString(), ...hold };
  saveState(root, engine, st);
  const verdict = o.ladder === false ? null : verdictOfHold(hold.kind);
  if (verdict) ladderStep({ root, engine, cfg: o.cfg, verdict, check: o.check || null, trains: trainsOf(st), deps: o.deps });
  const verb = hold.kind === 'revert-proposed' ? 'apply' : 'clear';
  const cmd = `node harness/two-phase.mjs ${verb} --engine ${engine} --by <name>`;
  const msg = `${hold.why}. No ${engine} train lands until a person clears it: ${cmd}`;
  alert(root, engine, hold.kind, 'blocked', msg, { tip: hold.tip || null, sha: hold.sha || null, task: hold.task || null }, true);
  return `two-phase landing holds the ${engine} trains: ${hold.why} (node harness/two-phase.mjs status --engine ${engine})`;
}

/** The compile-only run of the land command on a revert commit. */
async function compileRevert({ engine, repo, sha, task, cfg, env, deps, refPrefix, log }) {
  const ref = `${refPrefix}post-land-revert-check/${task}`;
  git(repo, 'update-ref', `refs/heads/${ref}`, sha);
  try {
    const land = deps.land || (await import('./unity-gate.mjs')).runUnityGate;
    return await land({
      engine,
      branch: ref,
      env: { ...env, STUDIO_GATE_PRIORITY: 'landing', STUDIO_LAND_PROBE: '1', STUDIO_LAND_ONLY: 'compile' },
      label: `${engine} revert check ${task}`,
      log,
      only: 'compile',
      timeoutMin: Math.max(1, Number(cfg.compileTimeoutMin) || 10),
    });
  } finally { git(repo, 'update-ref', '-d', `refs/heads/${ref}`); }
}

/**
 * A revert commit's own check before it lands: the rules check (when the engine has one) and a compile-only run of the
 * land command (when engines.<x>.compileFirst says it has one). { status: pass|red|none|error, why, checks }. "none": no
 * check is configured, and the post-land check of the new tip is the first to see it.
 */
async function checkRevert({ root, engine, repo, target, sha, task, cfg = {}, env, deps = {}, refPrefix, id, log }) {
  if (deps.checkRevert) {
    const r = await deps.checkRevert({ sha, task });
    return { status: r?.status || 'none', why: r?.why || '', checks: r?.checks || [] };
  }
  const checks = [];
  try {
    const { rulesConfig, runRulesAt } = await import('./engine-rules.mjs');
    const rcfg = cfg.rules === false ? null : rulesConfig(engine, { root, env, repo, ref: target, engineCfg: cfg });
    if (rcfg) {
      const r = runRulesAt({ engine, repo, sha, cfg: rcfg, root, id: `${id}-revert`, env, log });
      if (r.status === 'red') {
        const why = `the rules check is red on it: ${(r.failures || []).slice(0, 3).join(', ') || firstLine(r.why)}`;
        return { status: 'red', why, checks: ['rules'] };
      }
      if (r.status !== 'pass') {
        return { status: 'error', why: `the rules check of the revert gave no answer (${firstLine(r.why)})`, checks };
      }
      checks.push('rules');
    }
    if (cfg.compileFirst === true) {
      const c = await compileRevert({ engine, repo, sha, task, cfg, env, deps, refPrefix, log });
      if (c.status === 'red') return { status: 'red', why: `it does not compile: ${firstLine(c.why)}`, checks: [...checks, 'compile'] };
      if (c.status !== 'pass') {
        return { status: 'error', why: `the compile check of the revert gave no answer (${c.status}: ${firstLine(c.why)})`, checks };
      }
      checks.push('compile');
    }
  } catch (e) { return { status: 'error', why: e.message, checks }; }
  return { status: checks.length ? 'pass' : 'none', why: '', checks };
}

/** The revert commit of lane k; when later lanes touched the same files, they come off with it in one commit. */
function planRevert({ repo, tip, lanes, k, lane, tests }) {
  let rc = revertCommit(repo, { tip, prefix: lane.prefix, before: lane.before, task: lane.task, train: lane.train, tests });
  // The lanes landed after it changed the same files: they depend on the red lane, so they come off with it in one revert
  // commit and their tasks go back to the backlog. No person is asked, and the trains are not held.
  let withIt = [];
  const plain = lanes.slice(k).every((u) => u.kind !== 'gap');
  if (rc.conflict && k < lanes.length - 1 && lanes.at(-1).prefix && plain) {
    const task = lanes.slice(k).map((l) => l.task).join(' + ');
    const all = revertCommit(repo, { tip, prefix: lanes.at(-1).prefix, before: lane.before, task, train: lane.train, tests });
    if (!all.conflict && !all.error) { rc = all; withIt = lanes.slice(k + 1); }
  }
  return { rc, withIt };
}

/** The state after a revert is on the target: the verified lanes leave, the ones after the guilty one wait for the new tip. */
function settleRevert({ root, engine, st, lane, lanes, k, after, sha, tip, tests }) {
  // Lanes before the guilty one are verified (their prefix was green); the ones after it wait for a check of the new tip.
  const verified = lanes.slice(0, k).flatMap(tasksOf);
  remember(st, { kind: 'reverted', task: lane.task, tasks: tasksOf(lane), sha, tip, tests: tests.slice(0, 10), verified });
  st.entries = [{
    train: `revert-${lane.task}`,
    at: new Date().toISOString(),
    from: tip,
    to: sha,
    merge: null,
    deferred: [...new Set(st.entries.flatMap((e) => e.deferred || []))],
    lanes: after.flatMap(laneRecordsOf).map(({ train, ...l }) => l),
    bisect: false,
    afterRevert: lane.task,
  }];
  st.verify = null;
  st.pending = null;
  saveState(root, engine, st);
}

function revertNote({ lane, tests, target, sha }) {
  const names = `failing ${tests.slice(0, 10).join(', ')}${tests.length > 10 ? ', ...' : ''}`;
  const failing = tests.length ? names : 'the deferred stages (build or Play) were red';
  return `Red after landing (two-phase landing): ${failing}. `
    + `The lanes before it were green without it (prefix ${short(lane.before)}), with it red (prefix ${short(lane.prefix)}). `
    + `Its change was taken off ${target} by the revert commit ${short(sha)}. `
    + `Its commits stay in ${target}'s history, so landing the same branch again brings nothing back: `
    + `on the branch, revert the revert first (git revert ${short(sha)}), fix, then task done ${lane.task} --train.`
    + (tasksOf(lane).length > 1 ? ` The landing ${lane.train} came off whole (${unitTasks(lane)}): its lanes were not told apart.` : '');
}

/** The revert waits (its check gave no answer, or a land run is in the way): remembered, retried by the next train. */
function revertWaits(c, why, shown = why) {
  const { root, engine, st, lane, k, tip, tests, log } = c;
  st.pending = { task: lane.task, k, tip, tests: tests.slice(0, 20), why };
  saveState(root, engine, st);
  log(`the revert of ${lane.task} waits: ${why}`);
  return { go: false, message: `two-phase landing: the revert of ${lane.task} waits (${shown}); the next train tries again` };
}

/** The revert is on the target: reopen the guilty task and the ones that came off with it, tell everyone. */
function revertLanded(c, rc, chk) {
  const { root, engine, target, st, tp, lane, tip, tests, deps, log, withIt, after } = c;
  const sha = short(rc.sha);
  let reopened = false;
  const note = revertNote({ lane, tests, target, sha: rc.sha });
  for (const t of tasksOf(lane)) {
    try { reopened = Boolean(deps.reopen?.(t, note)) || reopened; } catch (e) { log(`could not reopen ${t}: ${e.message}`); }
  }
  const back = [];
  for (const d of withIt.flatMap((u) => tasksOf(u).map((task) => ({ task })))) {
    const why = `Taken off ${target} with ${lane.task} (two-phase landing): ${lane.task} was red after landing, `
      + `and this task's change touches the same files, so the revert commit ${sha} undoes both. `
      + 'Nothing is wrong with this task as far as the checks know. '
      + `Its commits stay in the history of ${target}: put the work on a new commit on top of ${target} `
      + `(git revert of ${sha} for this task's files is the shortest way) and hand it in again.`;
    try { if (deps.reopen?.(d.task, why)) back.push(d.task); } catch (e) { log(`could not reopen ${d.task}: ${e.message}`); }
  }
  const taskList = (xs) => xs.map((l) => l.task).join(', ');
  const checked = chk.checks.join(' and ') || 'no rules or compile check is configured';
  const reo = back.length === withIt.length ? 'reopened' : `reopened: ${back.join(', ') || 'none'}`;
  const same = withIt.length ? `; ${taskList(withIt)} changed the same files and came off with it (${reo})` : '';
  const m = `${unitTasks(lane)} was red after landing (${red3(tests)}): reverted on ${target} by ${sha} `
    + `(${short(tip)} -> ${sha}), checked first (${checked}); `
    + `${reopened ? 'its task is reopened with the failing tests' : 'its task could not be reopened: reopen it by hand'}${same}`
    + `${after.length ? `; ${taskList(after)} wait for a check of the new tip` : ''}`;
  log(m);
  alert(root, engine, 'reverted', 'warn', m, { task: lane.task, sha: rc.sha, tip, tests: tests.slice(0, 10), reopened }, true);
  try {
    emitEvent({
      type: 'train.revert.auto',
      agent: `${engine}-train`,
      task: lane.task,
      to: 'producer',
      status: 'warn',
      track: `engine:${engine}`,
      msg: m.slice(0, 600),
      meta: {
        engine,
        culprit: lane.task,
        sha: rc.sha,
        from: tip,
        tests: tests.slice(0, 10),
        checks: chk.checks,
        with: withIt.map((l) => l.task),
        reopened: [...(reopened ? [lane.task] : []), ...back],
      },
    });
  } catch { /* the post_land event above says it too */ }
  return { go: st.entries.length < tp.maxUnverified, message: `two-phase landing: ${m}` };
}

/**
 * The guilty lane at `k` of the unverified lanes is reverted on the target (revert "auto", when no land run is in the
 * way) or proposed (a ref, trains hold). Its task is reopened with the failing tests. { go, message }.
 */
export async function revertLane(a) {
  const pinned = pinStep(a);
  if (pinned.done) return pinned.done;
  return revertUnit({ ...a, k: pinned.k, tests: pinned.tests });
}

/**
 * Where the check pinned each red (bisect-units.mjs): one bisect_unit_pinned signal per unit, the ladder's verdict once
 * per check, and the unit the revert takes. { k, tests } | { done } (every red sits on the base or a gap: a hold).
 */
function pinStep({ root, engine, st, lanes, k, tests, id, log, deps = {}, cfg = {} }) {
  const n = lanes.length;
  const fresh = !st.pending;
  const pins = st.verify?.results ? pinsOf({ n, results: st.verify.results, base: Boolean(lanes[-1]) }) : [];
  const unitAt = (i) => (i === -1 ? lanes[-1] : lanes[i]);
  const byUnit = new Map();
  for (const p of pins.filter((x) => x.k < n)) byUnit.set(p.k, [...(byUnit.get(p.k) || []), p.test]);
  const sig = deps.signal || realSignal;
  if (fresh) {
    for (const [i, ts] of byUnit) {
      const u = unitAt(i);
      const meta = { engine, check: id || null, unit: unitLabel(u), kind: u?.kind || 'lane', separable: u?.separable !== false,
        lanes: tasksOf(u), tests: ts.slice(0, 10) };
      const msg = `${ts.length} red test(s) pinned to ${meta.unit}`;
      sig('bisect_unit_pinned', meta, { agent: `${engine}-train`, msg, track: `engine:${engine}` });
    }
  }
  const tgt = revertTarget(lanes, pins, k);
  if (tgt.k === null) {
    const where = tgt.held.map((h) => `${h.test} on ${h.unit}`).slice(0, 3).join('; ');
    const why = `every red after landing is pinned outside the landings (${where}): no lane's change, a person decides`;
    const hold = { kind: 'pinned-outside', tip: st.verify?.tip || null, why, tests: tests.slice(0, 10), pins: tgt.held.slice(0, 10) };
    return { done: { go: false, message: holdTrains(root, engine, st, hold, { cfg, check: id, deps, ladder: fresh }) } };
  }
  if (fresh) ladderStep({ root, engine, cfg, verdict: 'red_pinned', check: id || null, trains: trainsOf(st), deps: { log, ...deps } });
  const own = byUnit.get(tgt.k);
  return { k: tgt.k, tests: own?.length ? own : tests };
}

async function revertUnit({ root, engine, repo, target, st, tp, lanes, k, tests, id, log, deps, refPrefix, env, cfg = {} }) {
  const lane = lanes[k];
  const tip = headOf(repo, target);
  const { rc, withIt } = planRevert({ repo, tip, lanes, k, lane, tests });
  const after = withIt.length ? [] : lanes.slice(k + 1);
  const c = { root, engine, repo, target, st, tp, lanes, k, tests, id, log, deps, refPrefix, env, cfg, lane, tip, withIt, after };
  if (rc.conflict || rc.error) { const end = await conflictEnd(c, rc); if (end) return end;
    const why = `${lane.task} is the first red lane after the landing (red: ${tests.slice(0, 3).join(', ') || 'the deferred stages'}), `
      + `but ${rc.why || rc.error}; a person reverts it by hand`;
    return { go: false, message: holdTrains(root, engine, st, { kind: 'revert-failed', task: lane.task, tip, why }, NO_LADDER) };
  }
  if (rc.empty) { settleRevert({ ...c, sha: tip }); log(rc.why); return { go: true }; }
  if (tp.revert === 'propose') {
    const ref = `${refPrefix}post-land-revert/${lane.task}`;
    git(repo, 'update-ref', `refs/heads/${ref}`, rc.sha);
    const note = revertNote({ lane, tests, target, sha: rc.sha });
    st.pending = { task: lane.task, tasks: tasksOf(lane), k, sha: rc.sha, tip, tests: tests.slice(0, 20), lane, note };
    const why = `${lane.task} is red after landing (${red3(tests)}); its revert commit ${short(rc.sha)} `
      + `waits on ${ref} (twoPhase.revert "propose")`;
    const hold = { kind: 'revert-proposed', task: lane.task, sha: rc.sha, tip, ref, why };
    return { go: false, message: holdTrains(root, engine, st, hold, NO_LADDER) };
  }
  // The revert is checked before it lands (rules, and a compile-only run where the land script has one): a revert that is
  // itself red never reaches the target.
  const chk = await checkRevert({ root, engine, repo, target, sha: rc.sha, task: lane.task, cfg, env, deps, refPrefix, id, log });
  if (chk.status === 'red') {
    const why = `${lane.task} is red after landing (${red3(tests)}), and its revert ${short(rc.sha)} does not pass its own check `
      + `(${String(chk.why).slice(0, 200)}): it was not put on ${target}`;
    return { go: false, message: holdTrains(root, engine, st, { kind: 'revert-red', task: lane.task, sha: rc.sha, tip, why }, NO_LADDER) };
  }
  if (chk.status === 'error') return revertWaits(c, chk.why, String(chk.why).slice(0, 200));
  const busy = await landBusy(root, repo, engine, { env });
  const moved = busy || moveTarget(repo, target, rc.sha, tip);
  if (moved) return revertWaits(c, moved);
  settleRevert({ ...c, sha: rc.sha });
  return revertLanded(c, rc, chk);
}
