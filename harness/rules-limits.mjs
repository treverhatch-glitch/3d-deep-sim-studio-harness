/**
 * harness/rules-limits.mjs — how long a rules check may run, sized to this game and to the machine right now.
 *
 * A game that starts from nothing and a game with thousands of tests need different limits, and the same game needs a
 * longer one while builders run their own tests beside the train. So a limit the studio did not set itself
 * (rules.timeoutMin) follows three things the harness already records, never a fixed number:
 *   the suite    engine-rules.mjs rulesTimeout: the default, or 1.5 times the longest passing run on record;
 *   the pole     at least rules.limits.poleTimes (3) times the usual time of the check's longest part;
 *   the load     times the machine's load factor now (heavy.mjs loadFactor: other heavy jobs, other checks, a busy CPU).
 * rules.limits.floorMin (none) is a floor the studio may add; rules.limits.capMin (120) is the ceiling. A part that
 * still runs out of time runs again by itself (rules-finish.mjs; finishLimit sizes that run). rules.limits false: off.
 */
import { loadFactor } from './heavy.mjs';
import { isOff } from './helpers.mjs';
import { signal as emitSignal } from './signals.mjs';

const r2 = (x) => Math.round(x * 100) / 100;
const within = (v, d, lo, hi) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);

/** engines.<x>.rules.limits as numbers: { load, poleTimes, floorMin, capMin, finish, finishTimes, finishMaxParts }. */
export function limitSettings(raw) {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const on = raw !== false;
  return {
    load: on && o.load !== false,
    poleTimes: on ? within(o.poleTimes, 3, 0, 10) : 0,
    floorMin: on ? within(o.floorMin, 0, 0, 1440) : 0,
    capMin: within(o.capMin, 120, 1, 1440),
    finish: on && o.finish !== false,
    finishTimes: within(o.finishTimes, 2, 1, 10),
    finishMaxParts: Number.isInteger(o.finishMaxParts) && o.finishMaxParts > 0 ? o.finishMaxParts : null,
  };
}

const seen = new Map();
/**
 * The machine's load factor now: { factor, why }. One reading serves 30 s (the CPU reading takes half a second, and a
 * narrowing asks many times). With STUDIO_CPU_PROBE off no CPU or load-average reading is taken at all.
 */
export function loadNow(root, { env = process.env, now = Date.now(), read = loadFactor } = {}) {
  const testing = env.STUDIO_TEST_LOADAVG !== undefined || env.STUDIO_TEST_CPU_BUSY !== undefined;
  const key = `${root}|${env.STUDIO_TEST_LOADAVG ?? ''}|${env.STUDIO_TEST_CPU_BUSY ?? ''}|${env.STUDIO_CPU_PROBE ?? ''}`;
  const had = seen.get(key);
  if (had && now - had.at < 30000 && read === loadFactor) return had.lf;
  const lf = read(root, { env, ...(isOff(env.STUDIO_CPU_PROBE) && !testing ? { loadavg: 0 } : {}) });
  const out = { factor: Number(lf?.factor) > 1 ? Number(lf.factor) : 1, why: String(lf?.why || '') };
  if (read === loadFactor) seen.set(key, { at: now, lf: out });
  return out;
}

/** The longest usual time among parts ([{ filter }]) by usual(filter) -> seconds: { filter, seconds } or null. */
export function longPole(parts, usual) {
  let top = null;
  for (const p of Array.isArray(parts) ? parts : []) {
    const s = Number(typeof usual === 'function' ? usual(p.filter) : p.usual);
    if (s > 0 && (!top || s > top.seconds)) top = { filter: p.filter, seconds: s };
  }
  return top;
}

const told = new Map();
/**
 * The limit of this run: tmo ({ min, why, set } from rulesTimeout) made to fit the check's longest part and the machine's
 * load. A limit the studio set stands as it is. Returns { min, why, set, base, load }; says so once a minute when it
 * changed the limit (log, and the signal rules_limit).
 */
export function runLimit(tmo, o = {}) {
  const { root, engine, cfg = {}, env = process.env, log = () => {}, parts = null, usual = null, train = '', deps = {} } = o;
  const L = limitSettings(cfg.limits);
  if (!tmo || tmo.set || cfg.limits === false) return tmo;
  let min = tmo.min;
  let why = tmo.why;
  const pole = L.poleTimes > 0 ? longPole(parts, usual) : null;
  if (pole && (pole.seconds / 60) * L.poleTimes > min) {
    min = (pole.seconds / 60) * L.poleTimes;
    why = `${L.poleTimes} x the usual ${r2(pole.seconds / 60)} min of its longest part (${String(pole.filter).slice(0, 80)})`;
  }
  if (L.floorMin > min) { min = L.floorMin; why = `the floor rules.limits.floorMin ${L.floorMin} min`; }
  const lf = L.load ? (deps.loadNow || loadNow)(root, { env }) : { factor: 1, why: '' };
  if (lf.factor > 1) { min *= lf.factor; why = `${why}, x ${lf.factor} for the machine's load now (${lf.why || 'busy'})`; }
  const cap = Math.max(tmo.min, L.capMin);
  if (min > cap) { min = cap; why = `${why}, held at rules.limits.capMin ${cap} min`; }
  min = r2(min);
  if (!(min > tmo.min)) return { ...tmo, base: tmo.min, load: lf.factor };
  const line = `[engine-rules] ${engine}: time limit ${min} min, not ${tmo.min}: ${why}`;
  const k = `${root}|${engine}`;
  if (told.get(k)?.line !== line || Date.now() - told.get(k).at > 60000) {
    told.set(k, { line, at: Date.now() });
    log(line);
    const meta = { engine, train, baseMin: tmo.min, min, load: lf.factor, pole: pole?.filter || null, why };
    (deps.signal || emitSignal)('rules_limit', meta, { msg: line });
  }
  return { ...tmo, min, why, base: tmo.min, load: lf.factor };
}

/**
 * The limit, in minutes, of the run that finishes parts which ran out of time. open: [{ filter, usual (seconds or
 * null), seconds (how long it ran before) }]; atOnce: how many run together; wholeMin: the check's own limit.
 * finishTimes (2) times what the parts need by their usual times, at least half the check's limit, never over it.
 * A part with no usual time on record counts as it ran before. { min, estMin, why }.
 */
export function finishLimit(open, { wholeMin, atOnce = 1, settings = limitSettings() } = {}) {
  const need = open.map((p) => (Number(p.usual) > 0 ? Number(p.usual) : Math.max(0, Number(p.seconds) || 0)));
  const known = open.filter((p) => Number(p.usual) > 0).length;
  const n = Math.max(1, Math.min(atOnce, open.length));
  const estMin = Math.max(Math.max(0, ...need), need.reduce((a, b) => a + b, 0) / n) / 60;
  const min = r2(Math.max(0.05, Math.min(wholeMin, Math.max(settings.finishTimes * estMin, wholeMin / 2))));
  const want = settings.finishTimes * estMin;
  const usualWords = `${settings.finishTimes} x the ${r2(estMin)} min ${known === open.length ? 'usual for it' : 'on record for it'}`;
  const half = `half the check's limit of ${r2(wholeMin)} min`;
  const why = want >= wholeMin ? `the check's own limit of ${r2(wholeMin)} min` : want > wholeMin / 2 ? usualWords : half;
  return { min, estMin: r2(estMin), why };
}

/** Whether a cached timedOut record still blocks re-running (expires by TTL or when load drops). */
export function timedOutActive(was, tmo, ttlMin = 60, now = Date.now()) {
  if (!was || !(Number(was.min) >= Number(tmo?.min))) return false;
  const ttl = Number(ttlMin);
  const atMs = Date.parse(was.at || '');
  if (Number.isFinite(ttl) && ttl >= 0 && Number.isFinite(atMs) && now - atMs >= ttl * 60000) return false;
  if (Number(was.load) > 1 && Number(tmo?.load || 1) < Number(was.load)) return false;
  return true;
}
