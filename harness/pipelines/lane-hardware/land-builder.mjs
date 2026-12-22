/**
 * harness/pipelines/lane-hardware/land-builder.mjs — builders beside a land run, by measured memory and never by role.
 *   landReserve      the GB an admission keeps free beside the running stage (harness/stage-reserve.mjs launchGuardNow, the
 *                    pipeline's stage-reserve step, hands it to the one RAM evaluator, headroomGuard)
 *   besideLandCap    the supervisor's session cap while a land runs: the same reserve against the RAM free now
 *   builderWindow    the next automatic train waits up to train.builderWindowMin for builders that can start
 * A small session (train.smallBuilderGb or less) needs its own size and train.builderMarginGb free, beside any stage but
 * a full run's. A full run keeps what its measured peak still needs (harness/land-peaks.mjs), or its whole reserve where
 * nothing is measured. A session claimed in the last STARTING_MS is counted: its memory is not in the free figure yet.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { landNeedNow } from '../../land-peaks.mjs';
import { landSettings } from '../../config-schemas/land.mjs';
import { headroomGuard, machineHeadroom, sessionsAllowed } from '../../machine-headroom.mjs';
import { r1 } from '../../helpers.mjs';

const MIN = 60000;
export const STARTING_MS = 90000;
const gameOf = (root) => readJson(path.join(root, 'studio', 'game.json'), {});

/** The sessions whose task was claimed in the last STARTING_MS (their memory is still to come), or null: not readable. */
export function startingNow(root, now = Date.now()) {
  const dir = path.join(root, '.studio', 'locks');
  let names;
  try { names = fs.readdirSync(dir).filter((n) => /^task[^a-z]/i.test(n) && n.endsWith('.lock')); } catch (e) {
    if (e.code === 'ENOENT') return 0;
    process.stderr.write(`[land-builder] the task locks could not be listed: ${e.message}\n`);
    return null;
  }
  const ages = names.map((n) => now - Date.parse(readJson(path.join(dir, n), null)?.claimedAt || ''));
  return ages.filter((age) => age >= 0 && age < STARTING_MS).length;
}

/**
 * The running stage (stage-reserve.mjs landStageNow's) with the reserve a new session of sessionGb has to leave free:
 * { ...stage, stage, reserveGb, source: 'margin' | 'measured' | the stage's own }. starting null (unknown): the stage as
 * given, its whole reserve. needNow(): landNeedNow's, asked only where the measured peak decides.
 */
export function landReserve({ root, stage, sessionGb, now = Date.now(), cfg = landSettings(gameOf(root)),
  starting = startingNow(root, now),
  needNow = () => landNeedNow(root, stage.engine, { fullRun: stage.fullRun, now }) }) {
  if (starting === null) return stage;
  const margin = cfg.builderMarginGb;
  const at = (reserveGb, more = {}) => ({ ...stage, ...more, reserveGb: r1(reserveGb + starting * sessionGb) });
  const small = !stage.fullRun && sessionGb <= cfg.smallBuilderGb;
  if (small) return stage.reserveGb <= margin ? at(stage.reserveGb) : at(margin, { source: 'margin' });
  const need = needNow();
  if (!need) return at(stage.reserveGb);
  return at(Math.max(need.reserveGb, margin), { stage: `${stage.stage} (${need.stage})`, source: 'measured' });
}

/**
 * The supervisor's cap ({ cap, why }) while a land run is on. Its budget takes the land's whole claim off the machine, so it
 * would start nobody; this raises it to the sessions running now and those the free RAM still carries beside the stage, at
 * most `configured`. stage: landStageNow's (null: no land); running: sessions now. deps: { headroom }.
 */
export function besideLandCap(cap, { root, configured, stage, running, sessionGb, now = Date.now(), deps = {}, ...given }) {
  if (!stage || !(cap.cap < configured) || !Number.isInteger(running)) return cap;
  const headroom = (deps.headroom || machineHeadroom)({ fresh: true });
  if (!sessionsAllowed({ headroom }).ok) return cap;
  const at = landReserve({ root, stage, sessionGb, now, ...given });
  let more = 0;
  while (running + more < configured && headroomGuard({ headroom, stage: at, sessionGb: sessionGb * (more + 1) }).ok) more += 1;
  if (!more || running + more <= cap.cap) return cap;
  return { ...cap, cap: running + more, why: `${more} more beside the ${stage.engine} land (${at.reserveGb} GB kept free: ${at.source})` };
}

/** The builders a pass could start now: { running, target, ready: [id] }. f: the Line Producer's facts. */
export function builderGap(f = {}) {
  const running = (f.sessions || []).filter((s) => s.running && s.role === 'builder').length;
  const pace = Math.min(Number(f.pace?.maxAgents ?? 1), Number(f.pace?.perRole?.builder ?? 1));
  const rig = f.rig?.known ? (f.rig.cpuHold ? running : Number.isFinite(f.rig.byRam) ? f.rig.byRam : Infinity) : Infinity;
  const back = f.handbacks instanceof Set ? f.handbacks : new Set(f.handbacks || []);
  const alone = new Set((f.lanes?.unscoped || []).map((u) => u.task));
  const can = (t) => t.state === 'ready' && t.role === 'builder' && !alone.has(t.id) && !(f.inTrain?.[t.id] && !back.has(t.id));
  return { running, target: Math.max(0, Math.min(pace, rig)), ready: (f.tasks || []).filter(can).map((t) => t.id) };
}

/**
 * Hold this automatic train start for the builders: w (the Line Producer's start decision, changed in place) waits while a
 * train ended under train.builderWindowMin ago, builders are below target, a ready task can go to one and the free RAM
 * carries it. o: { root, engine, f, now, sessionGb, freeGb }. A person's train start does not pass here. Returns w.
 */
export function builderWindow(w, { root, engine, f, now = Date.now(), sessionGb = 0.6, freeGb } = {}) {
  if (!w.start || !f) return w;
  const cfg = landSettings(gameOf(root));
  const ended = Date.parse(readJson(path.join(root, '.studio', 'train', `${engine}-last.json`), null)?.at || '');
  const left = cfg.builderWindowMin * MIN - (now - ended);
  if (!(left > 0) || now < ended) return w;
  const gap = builderGap(f);
  const go = Math.min(gap.target - gap.running, gap.ready.length);
  if (!(go > 0)) return w;
  const free = freeGb !== undefined ? freeGb : machineHeadroom({ fresh: true }).availRamGb;
  if (!(free >= sessionGb + cfg.builderMarginGb)) return w;
  const why = `${go} builder start(s) go first (${gap.running} of ${gap.target} builders run; ready: ${gap.ready.slice(0, 5).join(', ')}): `
    + `up to ${Math.ceil(left / MIN)} min more after the last train (train.builderWindowMin)`;
  return Object.assign(w, { start: false, wait: true, why, builderWindow: true });
}
