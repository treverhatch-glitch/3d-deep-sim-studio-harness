/**
 * harness/stage-reserve.mjs — the RAM an engine train reserves, per stage, only while that stage starts or runs.
 * A stage's reserve is its measured p90 (ram-trace.mjs) times 1.15, rounded up to a whole GB; with no measurement, the
 * stage's fallback (studio/game.json engines.<x>.reserve.fallbackGb.<stage>). A stage that starts an editor falls back to
 * the full land figure the caller holds today; a narrowing step reserves its measured part size. Only a lock marked
 * with reserveStage lowers the reserve (a stage name alone keeps the full figure). The stage_reserve_gb
 * signal is written once per train and stage change. engines.<x>.reserve.perStage false: the full figure for the whole
 * train. guardLaunch: the launch gate's check that a new agent fits beside the running stage (machine-headroom.mjs); what the
 * stage has to keep free for it: pipelines/lane-hardware/land-builder.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { signal as realSignal } from './signals.mjs';
import { readRamTrace, traceP90 } from './ram-trace.mjs';
import { headroomGuard, machineHeadroom } from './machine-headroom.mjs';
import { scanOff } from './machine.mjs';
import { REPO_ROOT } from './event.mjs';
import { JOB_KINDS, sessionRamGb } from './heavy-budget.mjs';
import { trainRam } from './train-ram.mjs';
import { pidAlive, recordAlive } from './proc-identity.mjs';
import { PLANNING_ROLES } from './planning-roles.mjs';
import { landReserve } from './pipelines/lane-hardware/land-builder.mjs';

export const RESERVE = Object.freeze({
  factor: 1.15, minSamples: 5, narrowGb: 4, rulesGb: null,
  builderReserveGb: 1.0, maxBuildersDuringFullRun: 3,
});
export const EDITOR_STAGES = Object.freeze(['compile', 'edit', 'play', 'build']);
const stateFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-stage-reserve.json`);
const engineCfg = (root, engine) => readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine] || {};

/** engines.<x>.reserve over defaults (the builder figures beside a full run and fullRunWindow included). */
export function reserveCfg(cfg = {}) {
  const r = cfg?.reserve && typeof cfg.reserve === 'object' ? cfg.reserve : {};
  const fb = r.fallbackGb && typeof r.fallbackGb === 'object' ? r.fallbackGb : {};
  const fallbackGb = Object.fromEntries(Object.entries(fb).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  const editorStages = Array.isArray(r.editorStages) ? r.editorStages.map(String) : [...EDITOR_STAGES];
  const builderReserveGb = Number(r.builderReserveGb) > 0 ? Number(r.builderReserveGb) : RESERVE.builderReserveGb;
  const rawMax = r.maxBuildersDuringFullRun ?? cfg?.maxBuildersDuringFullRun;
  const maxBuildersDuringFullRun = Number.isInteger(Number(rawMax)) && Number(rawMax) >= 0
    ? Number(rawMax) : RESERVE.maxBuildersDuringFullRun;
  const win = typeof cfg?.fullRunWindow === 'string' ? cfg.fullRunWindow.trim()
    : (typeof r.fullRunWindow === 'string' ? r.fullRunWindow.trim() : null);
  return {
    perStage: r.perStage !== false, fallbackGb, editorStages,
    builderReserveGb, maxBuildersDuringFullRun, fullRunWindow: win || null,
  };
}

/** True when `now` falls inside an HH:MM-HH:MM window (UTC or local when `local: true`). */
export function inFullRunWindow(win, now = Date.now(), { local = true } = {}) {
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(String(win || '').trim());
  if (!m) return false;
  const d = new Date(now);
  const cur = (local ? d.getHours() : d.getUTCHours()) * 60 + (local ? d.getMinutes() : d.getUTCMinutes());
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  return start <= end ? (cur >= start && cur < end) : (cur >= start || cur < end);
}

/**
 * The reserve stage a train lock is marked with (reserveStage, set by the train around a by-name rules narrowing), or
 * null. A stage name alone never lowers the reserve: an editor may start right after any stage.
 */
export function lockReserveStage(h) {
  return h?.reserveStage ? String(h.reserveStage) : null;
}

/**
 * One stage's reserve: { stage, reserveGb, p90Gb, source: 'measured' | 'fallback' }. trace: the RAM trace; fullGb: the
 * full land figure; part / partGb: a narrowing step's part (its trace group, or a size the caller measured).
 */
export function stageReserve({ stage, trace = null, cfg = {}, fullGb, part = null, partGb = null } = {}) {
  const c = reserveCfg(cfg);
  const up = (gb) => Math.ceil(gb * RESERVE.factor - 1e-9);
  const enough = (m) => m && m.samples >= RESERVE.minSamples;
  if (stage === 'narrow') {
    if (Number(partGb) > 0) return { stage, reserveGb: up(Number(partGb)), p90Gb: Number(partGb), source: 'measured' };
    // A by-name step is one rules process: its group's p90, else the narrowing's, else the whole rules run's (an upper bound).
    const m = (part && (traceP90(trace, 'rules', part) || traceP90(trace, 'narrow', part))) || traceP90(trace, 'narrow')
      || traceP90(trace, 'rules');
    if (enough(m)) return { stage, reserveGb: up(m.p90), p90Gb: m.p90, source: 'measured' };
  } else if (stage === 'play') {
    // A land run is one editor through its edit and play parts: the larger measured part counts.
    const m = [traceP90(trace, 'play'), traceP90(trace, 'edit')].filter(enough).sort((a, b) => b.p90 - a.p90)[0];
    if (m) return { stage, reserveGb: up(m.p90), p90Gb: m.p90, source: 'measured' };
  } else {
    const m = traceP90(trace, stage);
    if (enough(m)) return { stage, reserveGb: up(m.p90), p90Gb: m.p90, source: 'measured' };
  }
  const own = c.fallbackGb[stage];
  const editor = c.editorStages.includes(stage) || stage === 'rules';
  const gb = own ?? (editor ? Number(fullGb) || 0 : RESERVE.narrowGb);
  return { stage, reserveGb: gb, p90Gb: null, source: 'fallback' };
}

/** Writes stage_reserve_gb when the train or the stage changed since the last one written (state in .studio/engine). */
function sayStage(root, engine, train, r, deps) {
  const file = stateFile(root, engine);
  const last = readJson(file, null);
  if (last && last.train === train && last.stage === r.stage && last.reserveGb === r.reserveGb) return;
  const at = new Date(deps.now ?? Date.now()).toISOString();
  try { writeJson(file, { train, stage: r.stage, reserveGb: r.reserveGb, at }); } catch (e) {
    (deps.warn || ((m) => process.stderr.write(`${m}\n`)))(`[stage-reserve] ${file} could not be written: ${e.message}`);
  }
  const meta = { engine, train, stage: r.stage, reserveGb: r.reserveGb, p90Gb: r.p90Gb, source: r.source };
  const msg = `${engine} train ${train || '?'}: ${r.stage} reserves ${r.reserveGb} GB (${r.source})`;
  (deps.signal || realSignal)('stage_reserve_gb', meta, { track: `engine:${engine}`, msg });
}

/**
 * The GB a live train holds now (heavy-budget.mjs engineTrainReserve): fullGb with reserve.perStage false or a lock
 * with no reserveStage marker, else the marked stage's reserve. deps: { signal, warn, now, cfg, trace }.
 */
export function trainStageGb(root, engine, h, fullGb, deps = {}) {
  const cfg = deps.cfg || engineCfg(root, engine);
  if (!reserveCfg(cfg).perStage) return fullGb;
  const stage = lockReserveStage(h);
  if (!stage) {
    // Unmarked: the full figure, said on a stage change as a marked one is (the reserve goes back up).
    const named = String((h?.stage && typeof h.stage === 'object' ? h.stage.name : h?.stage) || 'land');
    sayStage(root, engine, h?.id || null, { stage: named, reserveGb: fullGb, p90Gb: null, source: 'fallback' }, deps);
    return fullGb;
  }
  const trace = deps.trace !== undefined ? deps.trace : readRamTrace(root, engine);
  const r = stageReserve({ stage, trace, cfg, fullGb, part: h?.part || null, partGb: h?.partGb ?? null });
  sayStage(root, engine, h?.id || null, r, deps);
  return r.reserveGb;
}

/**
 * The running land stage of any engine train: { engine, train, stage, reserveGb, source } for the train lock that holds
 * RAM now (train-ram.mjs) with the largest reserve, or null. fullGb(engine, lock): today's full land figure.
 */
const defaultFullGb = (e, h) => (Number(h?.ramGb) > 0 ? Number(h.ramGb) : (JOB_KINDS[e] || JOB_KINDS.heavy).ramGb);
export function landStageNow(root, { fullGb = defaultFullGb, env = process.env, now = Date.now(), alive } = {}) {
  let names = [];
  try { names = fs.readdirSync(path.join(root, '.studio', 'locks')); } catch (e) {
    if (e.code !== 'ENOENT') process.stderr.write(`[stage-reserve] the train locks could not be listed: ${e.message}\n`);
    return null;
  }
  const out = [];
  for (const n of names) {
    const m = n.match(/^([a-z][a-z0-9-]{1,30})-train\.lock$/);
    const h = m ? readJson(path.join(root, '.studio', 'locks', n), null) : null;
    if (!h || !trainRam(h, { env, now, ...(alive ? { alive } : {}) }).holds) continue;
    const engine = String(h.engine || m[1]);
    const cfg = engineCfg(root, engine);
    const full = fullGb(engine, h);
    const marked = reserveCfg(cfg).perStage ? lockReserveStage(h) : null;
    const r = marked ? stageReserve({ stage: marked, trace: readRamTrace(root, engine), cfg, fullGb: full, part: h.part, partGb: h.partGb })
      : { reserveGb: full, source: 'fallback' };
    const named = h.stage && typeof h.stage === 'object' ? h.stage.name : h.stage;
    // The train writes full: { why, ... } on its lock while a full land run is on, and null for any other run.
    const fullRun = Boolean(h.full?.why) || String(env.STUDIO_LAND_FULL || '').trim() === '1';
    out.push({ engine, train: h.id || null, stage: marked || String(named || 'land'), reserveGb: r.reserveGb, source: r.source, fullRun });
  }
  return out.sort((a, b) => b.reserveGb - a.reserveGb)[0] || null;
}

const NOT_BUILDER = /^(qa|qa-.*|.*playtester|.*reviewer)$/i;
/** A session recorded as running whose launcher and agent process are both gone. */
const gone = (who) => who?.status === 'running' && Boolean(who.supervisor || who.pid) && !recordAlive(who)
  && !(who.pid && pidAlive(who.pid, who.identity?.pid));

/**
 * Task locks held by builders now: task:* locks in force, less those whose owner's session record names a planning, QA
 * or review role, says the session ended, or names processes that are gone. An owner with no record, or a record with no
 * pid, counts. Null (unknown): the locks could not be read.
 */
export function activeBuildersCount(root, now = Date.now()) {
  const dir = path.join(root, '.studio', 'locks');
  let names;
  try { names = fs.readdirSync(dir).filter((n) => /^task[^a-z]/i.test(n) && n.endsWith('.lock')); } catch (e) {
    if (e.code === 'ENOENT') return 0;
    process.stderr.write(`[stage-reserve] the task locks could not be listed: ${e.message}\n`);
    return null;
  }
  let count = 0;
  for (const n of names) {
    const lock = readJson(path.join(dir, n), null);
    if (!lock) {
      if (!fs.existsSync(path.join(dir, n))) continue;
      process.stderr.write(`[stage-reserve] ${n} could not be read: the builder count is unknown\n`);
      return null;
    }
    if (!String(lock.key || '').startsWith('task:') || Date.parse(lock.expiresAt || '') <= now) continue;
    const who = readJson(path.join(root, '.studio', 'agents', `${lock.owner}.json`), null);
    const role = String(who?.role || '');
    const over = who?.status && who.status !== 'running' && !(Date.parse(lock.claimedAt || '') > Date.parse(who.endedAt || ''));
    if (over || gone(who) || PLANNING_ROLES.has(role) || NOT_BUILDER.test(role)) continue;
    count += 1;
  }
  return count;
}

/** What a full run asks of a new session beyond the RAM: a known reserve, a known builder count, a place under the cap. */
function fullRunRefusal({ stage, activeBuilders, max }) {
  const unknown = (reason, what) => ({ reason, why: `${what} is unknown: no new session beside a full run` });
  if (!(Number(stage.reserveGb) > 0)) return unknown('unknown_reserve', 'the full run\'s reserve');
  if (!Number.isInteger(activeBuilders)) return unknown('unknown_builders', 'the number of active builders');
  if (activeBuilders < max) return null;
  const why = `full-run builder cap reached (${activeBuilders}/${max} builders active during full run)`;
  return { reason: 'full_run_builder_cap', why, activeBuilders, maxBuilders: max };
}

/**
 * The launch gate's call: may a NEW agent start? headroomGuard (the one RAM evaluator) against the running land stage.
 * Beside a full run (stage.fullRun) the session is sized at reserve.builderReserveGb or its own figure, the larger, so
 * measured free RAM - the run's reserve - the builder's must be >= 0, and at most maxBuildersDuringFullRun builders run.
 */
export function guardLaunch(opts = {}) {
  const { headroom, stage, sessionGb, state = {}, deps = {}, activeBuilders = null, cfg = null } = opts;
  const rc = reserveCfg(cfg || {});
  const full = Boolean(stage?.fullRun);
  let g = headroomGuard({ headroom, stage, sessionGb: full ? Math.max(Number(sessionGb) || 0, rc.builderReserveGb) : sessionGb });
  const refused = full ? fullRunRefusal({ stage, activeBuilders, max: rc.maxBuildersDuringFullRun }) : null;
  if (refused && (g.ok || refused.reason === 'unknown_reserve')) g = { ok: false, ...refused };
  if (g.ok) { state.reason = null; return g; }
  if (state.reason !== g.reason) {
    state.reason = g.reason;
    (deps.signal || realSignal)('headroom_guard', { ok: false, why: g.reason, availGb: headroom?.availRamGb ?? null,
      commitGb: headroom?.commitHeadroomGb ?? null, stage: stage?.stage || null }, { msg: g.why });
  }
  return g;
}

const launchState = {};
/**
 * The start gate's form of guardLaunch: null (no guard) when no land run is live, with no live memory read
 * (STUDIO_MACHINE_SCAN=off or a stand-in machine) or with studio/game.json dispatch.headroomGuard false. The stage's
 * reserve is what land-builder.mjs says a session of this size has to leave free, not the land's whole figure.
 */
export function launchGuardNow({ root = REPO_ROOT, env = process.env, deps = {}, activeBuilders = null } = {}) {
  if (scanOff(env) || (env.STUDIO_TEST_MACHINE && !env.STUDIO_TEST_LIVE_MEM)) return null;
  if (readJson(path.join(root, 'studio', 'game.json'), null)?.dispatch?.headroomGuard === false) return null;
  const stage = (deps.stageNow || landStageNow)(root, { env });
  if (!stage) return null;
  const headroom = (deps.headroom || machineHeadroom)({ env, fresh: true });
  const cfg = deps.cfg || engineCfg(root, stage.engine || 'unity');
  const active = Number.isInteger(activeBuilders) ? activeBuilders : stage.fullRun ? activeBuildersCount(root) : null;
  const sessionGb = sessionRamGb({ env, root });
  const at = landReserve({ root, stage, sessionGb, ...(deps.need ? { needNow: deps.need } : {}) });
  return guardLaunch({ headroom, stage: at, sessionGb, state: launchState, deps, activeBuilders: active, cfg });
}
