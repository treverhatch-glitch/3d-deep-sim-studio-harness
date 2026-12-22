/**
 * harness/pipelines/lane-hardware/core.mjs — the one decision whether work may start on this machine now.
 *   admissionDecision({ kind, ... }) -> { ok, reason, why, stage, area, line, alone, freeRamGb, freeDiskGb, record }
 *     kind 'session'      a new agent (harness/start-gate.mjs) or one more session (headroom: the supervisor's cap)
 *     kind 'heavy'        a job at the machine:heavy lock (harness/heavy.mjs acquireHeavy): claim, state, room
 *     kind 'second-gate'  a second engine gate: newWorktrees, measuredLibraryGb
 * Order: the machine's profile (kept 15 minutes) -> disk floor -> free RAM -> stage reserve -> the second gate's floors
 * -> heavy budget. Disk and RAM are read at every call. A figure that cannot be read refuses, with that as its reason.
 */
import { REPO_ROOT } from '../../event.mjs';
import { builderRamGuard, diskFloorGuard, liveFreeRamGb, secondGateAdmission, sessionsAllowed } from '../../machine-headroom.mjs';
import { launchGuardNow } from '../../stage-reserve.mjs';
import { admit, sessionRamGb } from '../../heavy-budget.mjs';
import { secondGateHardware } from '../../hardware-profile.mjs';
import { startFloorGb } from '../../disk-floor.mjs';
import { floorGbOf } from '../../rules-parts.mjs';
import { definePipeline } from '../run.mjs';
import { judge, refusalOf } from './refusals.mjs';

export const KINDS = Object.freeze(['session', 'heavy', 'second-gate']);
/** Areas of the heavy budget where a job waits behind other jobs: its turn has not come, nothing is refused. */
const TURN = new Set(['slots', 'kind', 'cpu', 'gpu']);

const fin = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const only = (...kinds) => ({ kind }) => (kinds.includes(kind) ? true : `not asked for a ${kind}`);
/** A guard's answer ({ ok, why, reason } or null: nothing against it) as a stage's. */
const stageOf = (g, why, data = {}) => ({ ok: g ? g.ok === true : true, why: g?.ok ? '' : g?.why || why, data: { reason: g?.reason || '', ...data } });
/** A guard the caller turned off (null) is not run; one it replaced is a test's stand-in. */
const unlessOff = (name, applies) => (c) => (c.deps[name] === null ? `${name} is off for this question` : applies(c));

function checkProfile({ root, env, deps }) {
  const h = (deps.secondGateHardware || secondGateHardware)({ root, env });
  return stageOf(h, 'one engine gate', { gates: h.gates });
}

function checkDisk({ root, env, statfs, diskProfile, deps }) {
  const g = (deps.diskGuard || diskFloorGuard)({ root, env, statfs, profile: diskProfile });
  return stageOf(g, 'disk_below_hard_floor', { freeDiskGb: fin(g?.freeGb), minFreeGb: fin(g?.minFreeGb) });
}

/** Session: its own GB over the RAM floor, and the commit headroom where the caller measured it. Else: the figure must be known. */
function checkRam({ kind, root, env, headroom, state, deps }) {
  if (kind === 'session') {
    const g = (deps.ramGuard || builderRamGuard)({ env, sessionGb: sessionRamGb({ env, root }), floorGb: floorGbOf(env) });
    const c = headroom && (!g || g.ok) ? sessionsAllowed({ headroom }) : null;
    if (c && !c.ok) return stageOf({ ...c, reason: 'low_commit' }, 'low_commit');
    return stageOf(g, 'low_ram', { freeRamGb: fin(g?.freeRamGb) });
  }
  // A heavy job's probe that fails falls back on the scan's figure, which its budget is made from (withLiveMem).
  const free = fin((deps.liveFreeRamGb || liveFreeRamGb)({ env })) ?? (kind === 'heavy' ? fin(state?.freeRamGb) : null);
  return stageOf({ ok: free !== null, reason: free === null ? 'unknown_ram' : '', why: 'unknown_ram: free RAM is not readable' }, '', { freeRamGb: free });
}

function checkReserve({ root, env, role, activeBuilders, deps }) {
  return stageOf((deps.launchGuard || launchGuardNow)({ root, env, role, activeBuilders }), 'no room beside the running land stage');
}

function checkSecondGate({ root, env, newWorktrees, measuredLibraryGb, results }) {
  const a = secondGateAdmission({ freeRamGb: results.ram?.freeRamGb, freeDiskGb: results.disk?.freeDiskGb, newWorktrees, measuredLibraryGb,
    cfg: { disk: { minFreeGb: startFloorGb(root, env) } } });
  return { ok: a.admit, why: a.admit ? '' : `${a.reason}: ${a.why}`, data: { reason: a.reason, diskFloorGb: a.diskFloorGb } };
}

function checkBudget({ claim, state, room }) {
  const a = admit(claim, state, room);
  return { ok: a.ok, why: a.ok ? '' : a.line || `no room (${a.area})`, data: { reason: a.area || '', area: a.area, line: a.line, alone: Boolean(a.alone) } };
}

const pipeline = definePipeline({ domain: 'lane-hardware', stages: [
  { id: 'profile', applies: only('second-gate'), run: checkProfile },
  { id: 'disk', applies: unlessOff('diskGuard', () => true), run: checkDisk },
  { id: 'ram', applies: unlessOff('ramGuard', () => true), run: checkRam },
  { id: 'stage-reserve', applies: unlessOff('launchGuard', only('session')), run: checkReserve },
  { id: 'second-gate', applies: only('second-gate'), needs: ['disk', 'ram'], run: checkSecondGate },
  { id: 'budget', applies: only('heavy'), run: checkBudget },
] });

/**
 * May this work start now? Quiet when it may; a refusal writes .studio/records/lane-hardware/<kind>-<key>.json and one
 * event (./refusals.mjs). o: { root, env, now, key, task, role, silent, deps } and what the kind reads (see the header).
 */
export function admissionDecision({ kind, root = REPO_ROOT, env = process.env, now = Date.now(), key = '', task = null, silent = false,
  emit, deps = {}, ...facts } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`admissionDecision: kind is one of ${KINDS.join(', ')}, not "${kind}"`);
  const ctx = { ...facts, kind, root, env, task, deps };
  const waitsItsTurn = (r) => TURN.has(refusalOf(r)?.data.area);
  const r = judge(pipeline, ctx, { key: [kind, key || task].filter(Boolean).join('-'), root, now, emit, silent: silent || waitsItsTurn });
  const no = refusalOf(r);
  const { disk = {}, ram = {}, budget = {} } = ctx.results;
  const area = no ? no.data.area || (no.stage === 'budget' ? 'budget' : no.stage) : null;
  return { ok: !no, reason: no ? no.data.reason || no.stage : '', why: no?.why || '', stage: no?.stage || null, area,
    line: no ? no.why : budget.line || '', alone: Boolean(budget.alone), freeRamGb: fin(ram.freeRamGb), freeDiskGb: fin(disk.freeDiskGb),
    record: r.file };
}
