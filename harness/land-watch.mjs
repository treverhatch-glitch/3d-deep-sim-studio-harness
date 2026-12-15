/**
 * 3.40 (b): a land run's own test log, watched while the land command runs (engines.<x>.play.watch). A test that stays
 * "now running" past testMaxMin, or a `stuck` line whose token stays the same for maxMin, ends the command's tree through
 * the wrapper's own stop (harness/run-limited.mjs); unity-gate.mjs then makes the run red on that test, cause hung. A rule
 * holds only at a look that found new lines. Only the bytes added since the last look are read; a shorter log starts over.
 * No process list is read. The test now running is kept in stateFileOf(root, engine) for `train status`.
 * 3.40 (s2) STUDIO_STORM_GUARD: with play.storm, `fail` lines (a FAILED result, its test in group 1) are counted by
 * name; a `pass` line or the test starting again takes it back. fails within withinMin of the first look: rule storm.
 * 3.41 (a) STUDIO_EARLY_RED: the same rule (play.early, no window) ends a train's batch run; w.first: engine.land.first_red.
 * 3.42 (f) STUDIO_DEV_SPEED: speedOf; w.speed: after "[game-speed] honoured <n>" the limits are scaled, never longer.
 * watchOf(cfg, base, state): the wrapper's --watch argument, or null; startLook(w, t0): { look(now) }, a hit or null.
 */
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { resultFiles } from './unity-gate.mjs';
import { readJson, writeJson, writeJsonQuiet } from './fsafe.mjs';
import { speedScaled, stormGuardOn, earlyRedOn, devSpeedOn } from './helpers.mjs';
import { emitEvent, readRecentEvents } from './event.mjs';
import { fixtureOf } from './rules-times.mjs';
import { testOwners } from './engine-rules.mjs';
import { flakyMatcher } from './engine-flakes.mjs';
import { hangOf, hangStart, hangLook } from './land-hang.mjs';

export const stateFileOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-land-watch.json`);
const re = (s) => { try { return typeof s === 'string' && s ? new RegExp(s) : null; } catch { return null; } };
const pos = (n) => (Number(n) > 0 ? Number(n) : 0);

/** 3.40 (s2): engines.<x>.play.storm with its defaults when STUDIO_STORM_GUARD is on; null when off or `storm: false`. */
export function stormOf(play, env = process.env) {
  if (!stormGuardOn(env) || play?.storm === false) return null;
  const c = play?.storm && typeof play.storm === 'object' ? play.storm : {};
  return { fails: Math.ceil(pos(c.fails)) || 10, withinMin: pos(c.withinMin) || 20, holdsOver: Math.floor(pos(c.holdsOver)) || 20 };
}

/** 3.41 (a): engines.<x>.play.early ({ fails 1, perTrain 1 }, whole numbers from 1) when STUDIO_EARLY_RED is on; null when off or `early: false`. */
export function earlyOf(play, env = process.env) {
  if (!earlyRedOn(env) || play?.early === false) return null;
  const c = play?.early && typeof play.early === 'object' ? play.early : {};
  const whole = (n) => (Number.isInteger(Number(n)) && Number(n) >= 1 ? Number(n) : 1);
  return { fails: whole(c.fails), perTrain: whole(c.perTrain) };
}

// ---- 3.42 (f) STUDIO_DEV_SPEED: .studio/engine/<x>-speed.json { speed, slip, by, why, at, pinned, warned } in the main checkout ----
export { speedScaled, SPEED_FLOOR_MIN } from './helpers.mjs';
export const speedFileOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-speed.json`);
export const HONOURED_RE = /^\[game-speed\]\s+honoured\s+(\d+(?:\.\d+)?)\b/m;
/** The speed in force ({ n, slip, pinned }), or null: the switch off, no file, speed 1 or a value out of range. */
export function speedOf(root, engine, env = process.env) {
  if (!devSpeedOn(env)) return null;
  const j = readJson(speedFileOf(root, engine)) || {};
  const n = Number(j.speed); const slip = Number(j.slip);
  if (!(n > 1 && n <= 100) || !(slip >= 1 && slip <= 3)) return null;
  return { n, slip, pinned: (Array.isArray(j.pinned) ? j.pinned : []).filter((c) => typeof c === 'string' && /^[\w.+-]{1,200}$/.test(c)) };
}
/** A run asked a speed that did not say it honoured it: one warn event a day per engine (the file's `warned` day). */
export function speedNotHonoured(root, engine, { n, train = null } = {}) {
  const f = speedFileOf(root, engine); const j = readJson(f) || {}; const day = new Date().toISOString().slice(0, 10);
  if (j.warned === day) return;
  try { writeJson(f, { ...j, warned: day }); emitEvent({ type: `task.train.${engine}.speed_not_honoured`, agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: `${engine}: a land run was asked to run the game at ${n}x and did not print "[game-speed] honoured ${n}" (or "speed": ${n} in its stage report): it is treated as a normal-speed run; the land script does not honour STUDIO_GAME_SPEED (docs/NATIVE-ENGINE.md, Dev speed)`, meta: { engine, speed: n, train } }); } catch { /* said again on the next run */ }
}
/**
 * The owed full run (normal speed) is red on tests a green batch run at speed since the last full run ran: speed misses.
 * One task.train.<x>.speed_miss each; their classes go on the pin list. A test red before (was) is not one. The tests run.
 */
export function speedMiss(root, engine, { names = [], was = [], train = null, env = process.env } = {}) {
  if (!devSpeedOn(env) || !names.length) return [];
  const ev = readRecentEvents(5000).filter((e) => e?.type === 'engine.land' && e.meta?.engine === engine);
  const full = ev.filter((e) => e.meta.full);
  const since = full.length > 1 ? Date.parse(full[full.length - 2].ts) || 0 : 0; // the last one is this run's own
  const fast = ev.filter((e) => (Date.parse(e.ts) || 0) > since && !e.meta.full && e.meta.mode === 'batch' && e.meta.status === 'pass' && e.meta.speed?.honoured);
  const ran = (e, t) => e.meta.playMode !== 'focus' || String(e.meta.playFilter || '').split(/[;|]/).some((x) => x && (t === x || t.startsWith(`${x}.`)));
  const f = speedFileOf(root, engine); const j = readJson(f) || {}; const pinned = new Set(Array.isArray(j.pinned) ? j.pinned : []);
  const missed = [];
  for (const t of names) {
    const hit = was.includes(t) ? null : [...fast].reverse().find((e) => ran(e, t));
    if (!hit) continue;
    const cls = fixtureOf({ name: t });
    missed.push(t); pinned.add(cls);
    try { emitEvent({ type: `task.train.${engine}.speed_miss`, agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: `${t} passed in a batch run at ${hit.meta.speed.asked}x and is red in the full run at normal speed: a speed miss; ${cls} is pinned to normal speed (STUDIO_GAME_SPEED_1X) until a person unpins it (npm run engine -- speed unpin)`.slice(0, 600), meta: { engine, test: t, speed: hit.meta.speed.asked, class: cls, train } }); } catch { /* the pin still holds */ }
  }
  if (missed.length) { try { writeJson(f, { ...j, pinned: [...pinned] }); } catch { /* pinned again by the next full run */ } }
  return missed;
}
/** The digest line: the speed in force per engine, land runs honoured at speed and speed misses in 24 h, or ''. */
export function speedDigestLine(events = [], root = process.cwd(), now = Date.now()) {
  const day = (e) => (Date.parse(e?.ts) || 0) >= now - 864e5;
  const runs = events.filter((e) => e?.type === 'engine.land' && e.meta?.speed?.honoured && day(e)).length;
  const misses = events.filter((e) => /^task\.train\.[\w-]+\.speed_miss$/.test(String(e?.type)) && day(e)).length;
  let set = [];
  try { set = fs.readdirSync(path.join(root, '.studio', 'engine')).filter((f) => f.endsWith('-speed.json')).map((f) => [f.slice(0, -11), readJson(path.join(root, '.studio', 'engine', f)) || {}]).filter(([, j]) => Number(j.speed) > 1).map(([e, j]) => `${e} at ${j.speed}x (slip ${j.slip}${j.by ? `, set by ${j.by}` : ''})`); } catch { set = []; }
  if (!set.length && !runs && !misses) return '';
  return `Dev speed: ${set.length ? set.join('; ') : 'normal speed'}; ${runs} land run${runs === 1 ? '' : 's'} at speed in 24 h, ${misses} speed miss${misses === 1 ? '' : 'es'} (STUDIO_DEV_SPEED).`;
}

/** first ({ engine, train, round, lanes, repo, tip, skip }): the first_red report; early ({ fails, skip }): the stop; speed ({ n, slip }). */
export function watchOf(cfg, base, state = '', storm = null, { first = null, early = null, speed = null } = {}) {
  if (!cfg || typeof cfg !== 'object' || typeof cfg.log !== 'string' || !cfg.log.trim()) return null;
  const stuck = (Array.isArray(cfg.stuck) ? cfg.stuck : []).filter((s) => re(s?.line) && pos(s.maxMin)).map((s) => ({ line: s.line, maxMin: pos(s.maxMin) }));
  const test = re(cfg.test) ? cfg.test : '';
  const fail = (storm || first || early) && re(cfg.fail) ? cfg.fail : '';
  // The hang rules (land-hang.mjs) where play.watch.progress is set; they need no test or stuck regex.
  const hang = cfg.progress && typeof cfg.progress === 'object' && !Array.isArray(cfg.progress) ? hangOf(cfg) : null;
  if (!test && !stuck.length && !fail && !hang) return null;
  return { log: path.resolve(base, cfg.log.trim()), test, testMaxMin: test ? pos(cfg.testMaxMin) : 0, stuck, everySec: pos(cfg.everySec) || 30, state, hang, ...(fail ? { fail, pass: re(cfg.pass) ? cfg.pass : '', ...(storm ? { storm: { fails: storm.fails, withinMin: storm.withinMin } } : {}), ...(early ? { early } : {}), ...(first ? { first } : {}) } : {}), ...(speed ? { speed: { n: speed.n, slip: speed.slip } } : {}) };
}

/** The one rule (storm, early): `fails` counted failures, inside withinMin of the first look when it is set, end the run. */
const endsRun = (c, n, ms) => Boolean(c) && n >= c.fails && (!c.withinMin || ms <= c.withinMin * 60000);

/** 3.41 (a): engine.land.first_red, to the agent of the one lane that owns the test's class (testOwners), else the producer. */
function tellFirst(f, test, minute, stops) {
  let own = [];
  try { own = testOwners({ repo: f.repo, tip: f.tip, lanes: f.lanes, failures: [test] })[test] || []; } catch { own = []; }
  const lane = own.length === 1 ? f.lanes.find((l) => l.task === own[0]) : null;
  const tasks = f.lanes.map((l) => l.task);
  try { emitEvent({ type: 'engine.land.first_red', agent: process.env.STUDIO_LOCK_OWNER || 'gates', to: lane?.agent || 'producer', ...(lane ? { task: lane.task } : {}), track: `engine:${f.engine}`, status: 'warn', msg: `${f.engine} train ${f.train}: the first failed test, ${test}, at minute ${minute}${lane ? ` (${lane.task} owns its class)` : ` (lanes ${tasks.join(', ')}; ${own.length ? 'more than one owns' : 'none owns'} its class)`}; ${stops ? 'the land run is ended now (STUDIO_EARLY_RED)' : 'the land run goes on'}`.slice(0, 600), meta: { engine: f.engine, train: f.train, round: f.round ?? null, test, minute, lanes: tasks, owner: lane?.task || null, stops } }); } catch { /* the land event still says it */ }
}

/** 3.41 (a): the digest line for engine.land runs ended early in the last 24 h, or ''. */
export function earlyDigestLine(events = [], now = Date.now()) {
  const runs = events.filter((e) => e?.type === 'engine.land' && e.meta?.early && (Date.parse(e.ts) || 0) >= now - 864e5);
  if (!runs.length) return '';
  const known = runs.filter((e) => typeof e.meta.early.savedMin === 'number');
  return `Early red: ${runs.length} land run${runs.length === 1 ? '' : 's'} ended at the first failure in 24 h; about ${Math.round(known.reduce((a, e) => a + e.meta.early.savedMin, 0))} min saved${known.length < runs.length ? ` (${runs.length - known.length} with no usual length on record)` : ''} (STUDIO_EARLY_RED).`;
}

export function startLook(w, t0 = Date.now()) {
  const reT = re(w.test); const reF = re(w.fail); const reP = re(w.pass);
  const failed = new Set(); let first = 0; let told = !w.first;
  const skip = flakyMatcher(w.early?.skip || w.first?.skip);
  const counted = () => [...failed].filter((t) => !skip(t));
  const rules = w.stuck.map((s) => ({ re: new RegExp(s.line), min: s.maxMin }));
  let fast = false; // 3.42 (f): the run said it honoured the speed
  const limMs = (min) => (fast ? speedScaled(min, w.speed) : min) * 60000;
  // A log that was there before the run is read from where it ended then.
  const before = new Map(resultFiles([w.log], { maxFiles: 50 }).filter((f) => f.mtimeMs < t0).map((f) => [f.file, f.size]));
  let file = null; let off = 0; let carry = ''; let dec = null; let cur = null; let last = '';
  let hang = hangStart(t0); // the stall and no-progress rules (land-hang.mjs), at every look
  const reset = (at = 0) => { off = at; carry = ''; dec = new StringDecoder('utf8'); cur = null; for (const r of rules) Object.assign(r, { tok: null, first: 0, seen: 0, line: '' }); };
  const onLine = (line, now) => {
    if (!line.trim()) return;
    last = line;
    if (w.speed && !fast) fast = Number(HONOURED_RE.exec(line)?.[1]) === w.speed.n;
    const t = reT?.exec(line)?.[1];
    if (t && t !== cur?.test) cur = { test: t.trim().slice(0, 300), since: now };
    if (reF) { const f = reF.exec(line)?.[1]?.trim().slice(0, 300); const p = (reP?.exec(line)?.[1] || t)?.trim().slice(0, 300); if (p) failed.delete(p); if (f) failed.add(f); }
    for (const r of rules) {
      const m = r.re.exec(line);
      if (!m) continue;
      const tok = m[1] ?? line;
      if (tok !== r.tok) Object.assign(r, { tok, first: now });
      Object.assign(r, { seen: now, line });
    }
  };
  const hit = (rule, ms, line) => ({ test: cur?.test || '', rule, minutes: Math.round(ms / 600) / 100, lastLine: String(line).slice(0, 200) });
  // The hang rules: the bytes and (with a pattern) the text added at this look; the hit in the same shape as the rules above.
  const hangAt = (now, added, text) => {
    if (!w.hang) return null;
    const r = hangLook(hang, { now, added, text }, { ...w.hang, scale: fast ? w.speed?.n : 1 });
    hang = r.state;
    return r.hit ? { ...hit(r.hit.rule, r.hit.minutes * 60000, last), why: r.hit.why } : null;
  };
  return {
    look(now = Date.now()) {
      const f = resultFiles([w.log], { sinceMs: t0, maxFiles: 1 })[0];
      if (!f) return null;
      if (f.file !== file) { file = f.file; first = first || now; reset(Math.min(before.get(f.file) ?? 0, f.size)); }
      if (f.size < off) reset();
      if (f.size === off) return hangAt(now, 0, '');
      let got = 0; let text = '';
      const fd = fs.openSync(f.file, 'r');
      try {
        const b = Buffer.alloc(4 * 1024 * 1024);
        while (off < f.size) {
          const n = fs.readSync(fd, b, 0, Math.min(b.length, f.size - off), off);
          if (n <= 0) break;
          off += n; got += n;
          const lines = (carry + dec.write(b.subarray(0, n))).split(/\r?\n/);
          carry = lines.pop().slice(-65536);
          if (w.hang?.pattern) text += lines.join('\n') + '\n';
          for (const l of lines) onLine(l, now);
        }
      } finally { fs.closeSync(fd); }
      const hung = hangAt(now, got, text);
      if (w.state && cur) writeJsonQuiet(w.state, { test: cur.test, since: cur.since, at: now });
      const c = counted();
      const ends = endsRun(w.storm, failed.size, now - first) ? { ...hit('storm', now - first, last), fails: failed.size, tests: [...failed].slice(0, 200) }
        : endsRun(w.early, c.length, 0) ? { ...hit('early', now - t0, last), test: c[0], fails: c.length, tests: c.slice(0, 200) } : null;
      if (!told && c.length) { told = true; tellFirst(w.first, c[0], Math.round((now - t0) / 600) / 100, Boolean(ends)); }
      if (ends) return ends;
      if (cur && w.testMaxMin && now - cur.since > limMs(w.testMaxMin)) return hit('test', now - cur.since, last);
      for (const r of rules) if (r.tok !== null && r.seen === now && now - r.first >= limMs(r.min)) return hit('stuck', now - r.first, r.line);
      return hung;
    },
  };
}
