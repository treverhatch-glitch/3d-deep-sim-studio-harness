/**
 * harness/post-land-schedule.mjs — when a due post-land check gives way to a priority train, and the build and tour
 * of a red post-land check (docs/TWO-PHASE-LANDING.md). The decision core is pure (clock and state are passed in).
 * engines.<x>.twoPhase: preempt (false: the check always runs first), maxPreempt (default 1: times in a row a due check
 * gives way), preemptTags (queue tags that count as priority; empty), buildOnRed (false: no build or tour after a red).
 * A priority lane: a queued lane whose task has priority 0 or 1 (P0/P1), or whose tag is in preemptTags.
 * The size limit nothing pre-empts: the live stack limit plus maxPreempt (the limit is where the check becomes due).
 * State: .studio/engine/<x>-post-land-preempt.json ({ count, tip, at, by }).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { liveTwoPhase } from './post-land-ladder.mjs';
import { checkTrainInvariants, readUpgradeLock } from './train-invariants.mjs';
import { liveAs } from './proc-identity.mjs';
export { estimateBisectMin, bisectBudgetDecision, maxBlockingBisectMinOf } from './bisect-budget.mjs';

const PRIORITY_MAX = 1;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** engines.<x>.twoPhase's schedule keys, checked: { preempt, maxPreempt, preemptTags, buildOnRed, notes }. */
export function scheduleOf(cfg = {}) {
  const t = isObj(cfg?.twoPhase) ? cfg.twoPhase : {};
  const notes = [];
  let maxPreempt = 1;
  if (t.maxPreempt !== undefined) {
    const n = Number(t.maxPreempt);
    if (Number.isInteger(n) && n >= 0 && n <= 5) maxPreempt = n;
    else notes.push(`twoPhase.maxPreempt ${JSON.stringify(t.maxPreempt).slice(0, 40)} is not a whole number from 0 to 5: 1 is used`);
  }
  const tags = Array.isArray(t.preemptTags) ? t.preemptTags.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
  if (t.preemptTags !== undefined && !Array.isArray(t.preemptTags)) notes.push('twoPhase.preemptTags is not a list: no tag counts');
  return { preempt: t.preempt !== false, maxPreempt, preemptTags: tags, buildOnRed: t.buildOnRed !== false, notes };
}

/** A board priority ("P1", 1) as a number; 9 when unknown. */
export function priorityRank(p) {
  if (Number.isInteger(p)) return p;
  const m = String(p ?? '').match(/^P?(\d)$/i);
  return m ? Number(m[1]) : 9;
}

/**
 * The queued lanes that may pre-empt a due check, in queue order: [{ task, why }]. priorityOf(task) gives the task's
 * board priority; isHeld(task) true leaves a lane out (a held lane does not board, so it gains nothing).
 */
export function priorityLanes(queue = [], { tags = [], priorityOf = () => null, isHeld = () => false } = {}) {
  const out = [];
  for (const e of Array.isArray(queue) ? queue : []) {
    if (!e?.task || e.waitTarget || isHeld(e.task)) continue;
    const etags = [e.tag, ...(Array.isArray(e.tags) ? e.tags : [])].filter((x) => typeof x === 'string');
    const tag = etags.find((x) => tags.includes(x));
    const rank = priorityRank(e.priority ?? priorityOf(e.task));
    if (rank <= PRIORITY_MAX) out.push({ task: e.task, why: `priority ${rank}` });
    else if (tag) out.push({ task: e.task, why: `tag ${tag}` });
  }
  return out;
}

/**
 * The decision for a train that meets a post-land check: { action: train|check|preempt|side-by-side|skip, why, by, hardLimit,
 * code? }. due: verifyDue's answer; started: the check ran here already (never cut); stack, limit: unverified landings and
 * their limit; preempts: times in a row it gave way; lanes: priorityLanes; secondGateFree: a second gate can take it. skip:
 * an upgrade runs, or another process checks this same tip: no check and no train now.
 */
export function decidePostLand({
  due, started = false, stack = 0, limit = 1, preempts = 0, lanes = [], sched, secondGateFree = false,
  tip = null, runningStages = null, completedGreenStages = null, upgradeLockActive = false,
}) {
  const s = sched || scheduleOf({});
  const hardLimit = limit + s.maxPreempt;
  const base = { by: [], hardLimit };
  if (upgradeLockActive || (tip && (runningStages?.length || completedGreenStages?.length))) {
    const inv = checkTrainInvariants({
      stage: 'post-land', targetTip: tip, runningStages: runningStages || [],
      completedGreenStages: completedGreenStages || [], upgradeLockActive,
    });
    if (!inv.ok) return { ...base, action: 'skip', code: inv.code, why: inv.why };
  }
  if (!due?.due) return { ...base, action: 'train', why: 'no post-land check is due' };
  if (started) return { ...base, action: 'check', why: 'the check already started on this tip: it is never cut' };
  if (secondGateFree) return { ...base, action: 'side-by-side', why: 'a second gate is free: the check runs beside the train' };
  if (!s.preempt) return { ...base, action: 'check', why: 'twoPhase.preempt is false' };
  if (!lanes.length) return { ...base, action: 'check', why: 'no priority lane waits' };
  if (stack >= hardLimit) {
    return { ...base, action: 'check', why: `the stack (${stack}) is at its size limit (${limit} + twoPhase.maxPreempt ${s.maxPreempt})` };
  }
  if (preempts >= s.maxPreempt) {
    return { ...base, action: 'check', why: `the check gave way ${preempts} time(s) in a row (twoPhase.maxPreempt ${s.maxPreempt})` };
  }
  const by = lanes.map((l) => l.task);
  return { ...base, action: 'preempt', by, why: `priority lane(s) ${by.slice(0, 5).join(', ')} go first; the check runs next` };
}

/**
 * The live stack limit: liveTwoPhase(root, engine, cfg).maxUnverified (harness/post-land-ladder.mjs, the ladder size),
 * else tp.maxUnverified (no cfg, or the ladder failed: said). { limit, source }. load (tests) replaces the ladder module.
 */
export async function liveLimit(root, engine, tp, { load, log = () => {}, cfg = null } = {}) {
  const fallback = { limit: tp.maxUnverified, source: 'twoPhase.maxUnverified' };
  try {
    const mod = load ? await load() : { liveTwoPhase };
    const live = typeof mod?.liveMaxUnverified === 'function' ? () => mod.liveMaxUnverified(root, engine, tp)
      : typeof mod?.liveTwoPhase === 'function' && cfg ? () => mod.liveTwoPhase(root, engine, cfg).maxUnverified : null;
    if (!live) return fallback;
    const n = Number(await live());
    return Number.isInteger(n) && n >= 1 ? { limit: n, source: 'post-land ladder' } : fallback;
  } catch (e) {
    log(`post-land ladder gave no size (${String(e?.message || e).slice(0, 160)}): ${fallback.source} is used`);
    return fallback;
  }
}

// ---- state ----

export const preemptFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-post-land-preempt.json`);
export function readPreempt(root, engine) {
  const j = readJson(preemptFile(root, engine), null);
  return { count: Number.isInteger(j?.count) && j.count > 0 ? j.count : 0, tip: j?.tip || null, by: Array.isArray(j?.by) ? j.by : [] };
}

/**
 * The post-land checks other live trains run now: [{ stage, tip }], from the train locks (postLandTip, written by the
 * check). A lock with no tip on record names no stage. Throws when the lock folder cannot be read.
 */
export function runningPostLand(root, { alive = liveAs, self = process.pid } = {}) {
  const dir = path.join(root, '.studio', 'locks');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^[a-z][a-z0-9-]{1,30}-train\.lock$/.test(n)).map((n) => readJson(path.join(dir, n), null))
    .filter((h) => h?.postLandTip && Number(h.pid) !== self && alive(Number(h.pid), h.identity || null))
    .map((h) => ({ stage: 'post-land', tip: String(h.postLandTip) }));
}

/** The default lookups of the gate: the engine's queue file, the board's priorities, the task holds. */
async function liveLookups(root, engine, board) {
  const queue = readJson(path.join(root, '.studio', 'train', `${engine}-queue.json`), []);
  const pri = {};
  const q = board ? board() : (await import('./task.mjs')).parseNextQueue(); // under task.mjs's own command that import never ends
  for (const t of [...q.inProgress, ...q.backlog]) pri[t.id] = t.priority;
  const holds = (await import('./task-hold.mjs')).readHolds();
  return { queue: Array.isArray(queue) ? queue : [], priorityOf: (id) => pri[id], isHeld: (id) => Boolean(holds[id]?.trainHold) };
}

/** What the post-land check returns at once after preemptGate: preempted (go), skipped (hold with the reason), or null. */
export function preemptOutcome(pre) {
  if (pre?.preempt) return { go: true, preempted: pre.decision };
  if (pre?.decision?.action === 'skip') return { go: false, message: pre.decision.why };
  return null;
}

/**
 * The gate twoPhaseTick asks when a check is due. Pre-empted: the count goes up and post_land_preempted is signalled;
 * the check runs: the count is cleared. { preempt, decision, limit, source }. deps: { queue, priorityOf, isHeld,
 * signal, loadLadder, now }. A lookup that fails is said and the check runs (today's order).
 */
export async function preemptGate(a) {
  try { return await gateOnce(a); } catch (e) {
    (a.log || (() => {}))(`post-land pre-emption could not decide (${String(e?.message || e).slice(0, 160)}): the check runs first`);
    return { preempt: false, decision: { action: 'check', why: 'the pre-emption step failed' }, error: String(e?.message || e) };
  }
}

async function gateOnce({ root, engine, cfg, tp, st, due, tip, secondGateFree = false, log = () => {}, deps = {} }) {
  const sched = scheduleOf(cfg);
  for (const n of sched.notes) log(`engines.${engine}.${n}`);
  const { limit, source } = await liveLimit(root, engine, tp, { load: deps.loadLadder, log, cfg });
  const stack = (st?.entries || []).length;
  const started = Boolean(st?.verify?.results?.length) && !st.verify.cleared && st.verify.tip === tip;
  let look = deps;
  if (sched.preempt && !started && (!deps.queue || !deps.priorityOf || !deps.isHeld)) {
    try { look = { ...(await liveLookups(root, engine, deps.board)), ...deps }; } catch (e) {
      const why = String(e?.message || e).slice(0, 160);
      log(`post-land pre-emption: the queue or the board could not be read (${why}); the check runs first`);
      look = { ...deps, queue: [] };
    }
  }
  const lanes = priorityLanes(look.queue || [], { tags: sched.preemptTags, priorityOf: look.priorityOf, isHeld: look.isHeld });
  const prev = readPreempt(root, engine);
  const decision = decidePostLand({
    due, started, stack, limit, preempts: prev.count, lanes, sched, secondGateFree, tip,
    runningStages: deps.runningStages || runningPostLand(root),
    upgradeLockActive: deps.upgradeLockActive ?? Boolean(readUpgradeLock(root)),
  });
  if (decision.action === 'skip') log(`post-land check: not now (${decision.code}): ${decision.why}`);
  const at = new Date(deps.now ? deps.now() : Date.now()).toISOString();
  if (decision.action === 'preempt') {
    const count = prev.count + 1;
    writeJson(preemptFile(root, engine), { count, tip, by: decision.by, at });
    const meta = { engine, check: tip, by: decision.by, waitedTrains: count, stack, limit, hardLimit: decision.hardLimit,
      limitSource: source };
    const sig = deps.signal || (await import('./signals.mjs')).signal;
    const msg = `post-land check of ${String(tip).slice(0, 8)} gives way to ${decision.by.join(', ')}`;
    sig('post_land_preempted', meta, { msg, track: `engine:${engine}` });
    log(`post-land check: ${decision.why} (${count} of twoPhase.maxPreempt ${sched.maxPreempt}; stack ${stack}, limit ${limit})`);
    return { preempt: true, decision, limit, source };
  }
  if (prev.count && decision.action === 'check') fs.rmSync(preemptFile(root, engine), { force: true });
  if (decision.action === 'check' && prev.count) log(`post-land check runs now: ${decision.why}`);
  return { preempt: false, decision, limit, source };
}

// ---- what the check measured ----

/**
 * The check's own wall time per stage, from its runs: [{ label, kind, ms, stages: [{ name, seconds }] }]; kind
 * post-land (the tip: the land gate's stage names), bisect, base, build, tour.
 * { wallMs, runs, stages: { <name>: seconds }, byRun: [{ label, kind, ms }] }.
 */
export function stageTimes(runs = []) {
  const stages = {};
  for (const r of runs) {
    // A bisect or base run counts under its own name, not under the play stages it ran.
    if (r.kind === 'bisect' || r.kind === 'base') { stages[r.kind] = (stages[r.kind] || 0) + (Number(r.ms) || 0) / 1000; continue; }
    for (const x of Array.isArray(r.stages) ? r.stages : []) {
      if (!x?.name || !Number.isFinite(x.seconds)) continue;
      stages[x.name] = (stages[x.name] || 0) + x.seconds;
    }
    if (r.kind === 'tour') stages.tour = (stages.tour || 0) + Math.round((r.ms || 0) / 1000);
  }
  const wallMs = runs.reduce((n, r) => n + (Number(r.ms) || 0), 0);
  return { wallMs, runs: runs.length, stages, byRun: runs.map((r) => ({ label: r.label, kind: r.kind, ms: Number(r.ms) || 0 })) };
}

// ---- the build and tour of a red check ----

/**
 * What a post-land run says of its build, apart from the play verdict: report postLand.build ("pass"|"red"), else a
 * "[post-land] build green|red" line. "pass" | "red" | null (it did not say).
 */
export function buildSaid(text = '', report = null) {
  const b = String(report?.postLand?.build || '').toLowerCase();
  if (b === 'pass' || b === 'green') return 'pass';
  if (b === 'red' || b === 'fail') return 'red';
  const line = [...String(text || '').matchAll(/^\[post-land\][ \t]+build[ \t]+(green|red)\b/gm)].map((m) => m[1]).at(-1);
  return line ? (line === 'green' ? 'pass' : 'red') : null;
}

/** The build folders' outcome for a post-land run (harness/build-cleanup.mjs afterVerdict): its build's own result. */
export function buildOutcome({ infra = false, status, said = null }) {
  if (infra) return 'crash';
  if (said) return said === 'pass' ? 'pass' : 'fail';
  return status === 'pass' ? 'pass' : 'fail';
}

/**
 * The tour (engines.<x>.afterLand) over everything the unverified stack landed, from the build a post-land run made.
 * Detached (harness/after-land.mjs afterLandStart), and with it the visual pipeline: its budgets and golden frames are
 * judged there, on the pictures of this build. verdict 'red': no golden frame is taken. { started, queued, why }.
 */
export async function startTour({ root, engine, repo, st, tip, id, env, verdict = 'green', log = () => {}, deps = {} }) {
  const entries = st?.entries || [];
  const lanes = entries.flatMap((e) => e.lanes || []).filter((l) => l.task);
  const tasks = lanes.map((l) => l.task);
  const start = deps.afterLandStart || (await import('./after-land.mjs')).afterLandStart;
  const r = start({ root, engine, train: id, tasks, lanes, verdict, from: entries[0]?.from || null, to: tip, repo, env }) || {};
  log(r.started || r.queued ? `post-land build of ${String(tip).slice(0, 8)}: the tour starts (${r.why || 'detached'})`
    : `post-land build of ${String(tip).slice(0, 8)}: no tour (${r.why || 'not started'})`);
  return r;
}

/**
 * After the tip's first red post-land run: the build and the tour still run, as evidence apart from the verdict, which
 * stays red. A run that already said its build (buildSaid) is not built again; else one build-only run (Play skipped).
 * a: the verify context plus runPost (two-phase-post.mjs), first (the red run's result), infraRetry, runs (timings).
 * { build: pass|red|null, tour, skipped }.
 */
export async function redBuildAndTour(a) {
  const { root, engine, repo, target, cfg, st, tip, id, log, env, deps = {}, refPrefix, runPost, first = {}, runs = [] } = a;
  if (!scheduleOf(cfg).buildOnRed) {
    log('the post-land check is red: no build or tour after it (twoPhase.buildOnRed is false)');
    return { build: null, skipped: 'twoPhase.buildOnRed is false' };
  }
  let build = first.build || null;
  if (!build) {
    log(`the post-land check of ${String(tip).slice(0, 8)} is red: its build runs anyway (Play skipped), apart from the verdict`);
    const b = await runPost({ root, engine, repo, target, commit: tip, label: 'build', deferred: ['build'], named: [], postPlay: 'none',
      env, deps, refPrefix, id, log, infraRetry: a.infraRetry, keepBuild: true });
    runs.push({ label: 'build', kind: 'build', ms: b.ms || 0, stages: b.stages || [] });
    build = b.status === 'pass' ? 'pass' : b.status === 'red' ? 'red' : null;
    if (!build) log(`the build after the red post-land check gave no answer (${b.status}: ${String(b.why || '').slice(0, 200)})`);
  }
  if (build !== 'pass') return { build, skipped: build === 'red' ? 'the build is red' : 'the build gave no answer' };
  const tour = await startTour({ root, engine, repo, st, tip, id, env, verdict: 'red', log, deps });
  return { build, tour };
}
