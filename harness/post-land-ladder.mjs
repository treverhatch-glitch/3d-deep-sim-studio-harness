/**
 * harness/post-land-ladder.mjs — the size of the unverified stack follows the owner's post-land ladder.
 * It starts at engines.<x>.twoPhase.maxUnverified. After each post-land verdict: green +step; a red pinned on one unit 0;
 * a red not pinned, or a bug the check missed that surfaced later, -step; an infrastructure crash 0; between min and cap.
 * The live size is runtime state, .studio/engine/<x>-ladder.json { size, base, steps } (newest 50 steps), never an edit of
 * studio/game.json: a changed maxUnverified restarts the ladder from it (the owner's edit wins). twoPhase.ladder
 * { on, step, cap, min } (default on, 2, 20, 2); false or on: false keeps the fixed size.
 *   node harness/post-land-ladder.mjs [--engine unity] [--json]                 the size and the last steps
 *   node harness/post-land-ladder.mjs --missed "<what>" --by <name> [--engine unity]   a bug the check missed: -step
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';
import { signal as realSignal } from './signals.mjs';
import { twoPhaseOf, MAX_UNVERIFIED } from './two-phase-state.mjs';

const STEPS_KEEP = 50;
const signed = (d) => `${d >= 0 ? '+' : ''}${d}`;
export const VERDICTS = ['green', 'red_pinned', 'red_unpinned', 'missed', 'infra'];
const DEFAULTS = { on: true, step: 2, cap: MAX_UNVERIFIED, min: 2 };
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/** twoPhase.maxUnverifiedLandings as written (twoPhase.ladder may carry it too), or undefined. */
const landingsCeilingSet = (t) => t?.maxUnverifiedLandings ?? (isObj(t?.ladder) ? t.ladder.maxUnverifiedLandings : undefined);

/**
 * The one cap on unverified landings: the smallest of twoPhase.ladder.cap, twoPhase.maxUnverifiedLandings (true or not
 * set: the ceiling) and MAX_UNVERIFIED. A bad value counts as the ceiling here; ladderOf notes it and
 * harness/config-schemas/train.mjs makes it a config error.
 */
export function effectiveCap(cfg = {}) {
  const t = isObj(cfg?.twoPhase) ? cfg.twoPhase : {};
  const cap = isObj(t.ladder) && whole(t.ladder.cap, 1, MAX_UNVERIFIED) ? t.ladder.cap : DEFAULTS.cap;
  const ceiling = landingsCeilingSet(t);
  return Math.min(MAX_UNVERIFIED, cap, whole(ceiling, 1, MAX_UNVERIFIED) ? ceiling : MAX_UNVERIFIED);
}

/** twoPhase.ladder, checked: { on, step, cap, min, notes }. A bad value is a note and its default. */
export function ladderOf(cfg = {}) {
  const t = cfg?.twoPhase && typeof cfg.twoPhase === 'object' ? cfg.twoPhase : {};
  const l = t.ladder;
  const cap = effectiveCap(cfg);
  const ceiling = landingsCeilingSet(t);
  const badCeiling = ceiling !== undefined && ceiling !== true && !whole(ceiling, 1, MAX_UNVERIFIED)
    ? [`twoPhase.maxUnverifiedLandings ${JSON.stringify(ceiling).slice(0, 30)} is not a whole number from 1 to ${MAX_UNVERIFIED}: `
      + `${MAX_UNVERIFIED} is used`] : [];
  if (l === false || (isObj(l) && l.on === false)) return { ...DEFAULTS, on: false, cap, notes: badCeiling };
  const o = l && typeof l === 'object' ? l : {};
  const bad = l !== undefined && (typeof l !== 'object' || Array.isArray(l));
  const notes = [...badCeiling];
  if (bad) notes.push(`twoPhase.ladder ${JSON.stringify(l).slice(0, 30)} is not an object or false: the default ladder is used`);
  const int = (k, lo, hi) => {
    if (o[k] === undefined) return DEFAULTS[k];
    if (Number.isInteger(o[k]) && o[k] >= lo && o[k] <= hi) return o[k];
    const shown = JSON.stringify(o[k]).slice(0, 30);
    notes.push(`twoPhase.ladder.${k} ${shown} is not a whole number from ${lo} to ${hi}: ${DEFAULTS[k]} is used`);
    return DEFAULTS[k];
  };
  const step = int('step', 1, 10);
  int('cap', 1, MAX_UNVERIFIED); // its note; effectiveCap reads the value
  const min = Math.min(int('min', 1, MAX_UNVERIFIED), cap);
  return { on: true, step, cap, min, notes };
}

/** The owner's rule, pure: { next, delta }. cap: effectiveCap's. A red or an infra verdict never raises a size under min. */
export function nextSize(size, verdict, { step = 2, cap = MAX_UNVERIFIED, min = 2 } = {}) {
  const sign = verdict === 'green' ? 1 : verdict === 'red_unpinned' || verdict === 'missed' ? -1 : 0;
  const floor = sign <= 0 ? Math.min(size, min) : min;
  const next = Math.max(floor, Math.min(cap, size + sign * step));
  return { next, delta: next - size };
}

export const ladderFile = (root, engine = 'unity') => path.join(root, '.studio', 'engine', `${engine}-ladder.json`);
const engineCfg = (root, engine) => readJson(path.join(root, 'studio', 'game.json'))?.engines?.[engine] || {};

/** The ladder as it stands for this config: { on, size, base, start, steps, restarted }. Reads only. */
export function readLadder(root, engine = 'unity', cfg = engineCfg(root, engine)) {
  const tp = twoPhaseOf(cfg);
  const lad = ladderOf(cfg);
  const start = Math.max(1, Math.min(lad.cap, tp.maxUnverified));
  const j = readJson(ladderFile(root, engine)) || {};
  const steps = Array.isArray(j.steps) ? j.steps : [];
  const fixed = tp.maxUnverified;
  if (!lad.on || !tp.on) return { on: false, size: start, base: fixed, start, steps, restarted: false, was: null };
  const fresh = j.base !== fixed || !Number.isInteger(j.size);
  const size = fresh ? start : Math.max(lad.min, Math.min(lad.cap, j.size));
  return { on: true, size, base: fixed, start, steps, restarted: fresh && Number.isInteger(j.size), was: j.size ?? null };
}

/** engines.<x>.twoPhase with the live size as maxUnverified (start: the configured value): every reader of the size. */
export function liveTwoPhase(root, engine, cfg) {
  const tp = twoPhaseOf(cfg);
  if (!tp.on) return tp;
  const l = readLadder(root, engine, cfg);
  return { ...tp, start: tp.maxUnverified, maxUnverified: l.size, notes: [...tp.notes, ...ladderOf(cfg).notes] };
}

/**
 * One post-land verdict moves the ladder: the state, one ladder_step signal, one log line. deps { signal, log, now }.
 * { ok, from, to, delta } | { ok: false, why } (off, an unknown verdict, or the state could not be written).
 */
export function ladderStep(a) {
  const { root, engine = 'unity', verdict, check = null, trains = [], by = `${engine}-train`, what = '' } = a;
  const cfg = a.cfg || engineCfg(root, engine);
  const { signal = realSignal, log = () => {}, now = Date.now() } = a.deps || {};
  if (!VERDICTS.includes(verdict)) return { ok: false, why: `unknown verdict ${verdict}` };
  if (!twoPhaseOf(cfg).on) return { ok: false, why: `engines.${engine}.twoPhase is off` };
  const lad = ladderOf(cfg);
  if (!lad.on) return { ok: false, why: `engines.${engine}.twoPhase.ladder is off: the size stays fixed` };
  const cur = readLadder(root, engine, cfg);
  const at = new Date(now).toISOString();
  const steps = [...cur.steps];
  if (cur.restarted) {
    steps.push({ at, from: cur.was, to: cur.start, delta: cur.start - cur.was, verdict: 'restart', check: null, trains: [], by: 'owner' });
  }
  const { next, delta } = nextSize(cur.size, verdict, lad);
  const s = { at, from: cur.size, to: next, delta, verdict, check, trains: trains.slice(0, 20), by };
  if (what) s.what = String(what).slice(0, 200);
  steps.push(s);
  try {
    writeJson(ladderFile(root, engine), { size: next, base: cur.base, steps: steps.slice(-STEPS_KEEP) });
  } catch (e) {
    log(`post-land ladder: could not write ${ladderFile(root, engine)}: ${e.message}`);
    return { ok: false, why: e.message };
  }
  const of = [...(check ? [`check ${check}`] : []), ...(s.trains.length ? [`trains ${s.trains.join(', ')}`] : [])].join('; ');
  const m = `post-land ladder (${engine}): ${verdict} ${signed(delta)}: ${cur.size} -> ${next}${of ? ` (${of})` : ''}`;
  log(m);
  const meta = { engine, from: cur.size, to: next, delta, verdict, check, trains: s.trains, by };
  signal('ladder_step', meta, { agent: by, msg: m, track: `engine:${engine}` });
  return { ok: true, from: cur.size, to: next, delta };
}

/** The ladder verdict of a hold the post-land check ends with (null: not a verdict the ladder counts). */
export function verdictOfHold(kind) {
  const unpinned = ['nobisect', 'capped', 'red-outside', 'pinned-outside', 'whole-suite-red', 'quarantine-refused'];
  if (unpinned.includes(kind)) return 'red_unpinned';
  if (['revert-failed', 'revert-red', 'revert-proposed'].includes(kind)) return 'red_pinned';
  if (['not-honoured', 'post-land-moved'].includes(kind)) return 'infra';
  return null;
}

/** One line for Studio Status, or '' when the ladder is off or has no step yet and sits at its start. */
export function ladderLine(root, engine = 'unity') {
  const l = readLadder(root, engine);
  if (!l.on) return '';
  const last = l.steps.at(-1);
  if (!last && l.size === l.start) return '';
  const when = last ? `${String(last.at).slice(0, 16)}${last.check ? `, check ${last.check}` : ''}` : '';
  const said = last ? `; last: ${last.verdict} ${signed(last.delta)} (${when})` : '';
  const cap = ladderOf(engineCfg(root, engine)).cap;
  return `Post-land ladder (${engine}): ${l.size} landing(s) before a check (start ${l.start}, cap ${cap})${said}`;
}

/** `train ladder`: the size and the last steps, or with missed a -step for a bug the check missed. { ok, message }. */
export function ladderCommand(root, { engine = 'unity', missed = '', by = '', json = false, deps } = {}) {
  if (missed) {
    if (!by) return { ok: false, message: 'train ladder --missed "<what>" needs --by <name>' };
    const r = ladderStep({ root, engine, verdict: 'missed', by, what: missed, deps });
    if (!r.ok) return { ok: false, message: `Not stepped: ${r.why}.` };
    return { ok: true, message: `Post-land ladder (${engine}): a missed bug (${missed}) by ${by}: ${r.from} -> ${r.to}.` };
  }
  const l = readLadder(root, engine);
  if (json) return { ok: true, message: JSON.stringify(l, null, 2) };
  const steps = l.steps.slice(-5).map((s) => `  ${String(s.at).slice(0, 16)} ${s.verdict} ${s.from} -> ${s.to}`
    + `${s.check ? ` check ${s.check}` : ''}${s.what ? ` (${s.what})` : ''} by ${s.by}`);
  const head = `Post-land ladder (${engine}): ${l.on ? `${l.size} (start ${l.start})` : `off; fixed size ${l.size}`}`;
  return { ok: true, message: [head, ...steps].join('\n') };
}

async function main(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : null;
  };
  const str = (n) => (typeof flag(n) === 'string' ? flag(n) : '');
  const root = (await import('./worktree.mjs')).mainRoot();
  const opts = { engine: str('engine') || 'unity', missed: str('missed'), by: str('by'), json: Boolean(flag('json')) };
  const r = ladderCommand(root, opts);
  (r.ok ? console.log : console.error)(r.message);
  process.exitCode = r.ok ? 0 : 1;
}

/** `task train ladder [--engine <x>] [--missed "<what>" --by <name>] [--json]`: prints the answer, returns the exit code. */
export function ladderCli(root, flags = {}) {
  const str = (v) => (typeof v === 'string' ? v : '');
  const o = { engine: str(flags.engine) || 'unity', missed: str(flags.missed), by: str(flags.by), json: Boolean(flags.json) };
  const r = ladderCommand(root, o);
  (r.ok ? console.log : console.error)(r.message);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`post-land ladder: ${e.message}`); process.exitCode = 1; });
}
