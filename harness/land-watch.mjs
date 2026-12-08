/**
 * 3.40 (b): a land run's own test log, watched while the land command runs (engines.<x>.play.watch). A test that stays
 * "now running" past testMaxMin, or a `stuck` line whose token stays the same for maxMin, ends the command's tree through
 * the wrapper's own stop (harness/run-limited.mjs); unity-gate.mjs then makes the run red on that test, cause hung. A rule
 * holds only at a look that found new lines. Only the bytes added since the last look are read; a shorter log starts over.
 * No process list is read. The test now running is kept in stateFileOf(root, engine) for `train status`.
 * 3.40 (s2) STUDIO_STORM_GUARD: with play.storm, `fail` lines (a FAILED result, its test in group 1) are counted by
 * name; a `pass` line or the test starting again takes it back. fails within withinMin of the first look: rule storm.
 * 3.41 (a) STUDIO_EARLY_RED: the same rule (play.early, no window) ends a train's batch run; w.first: engine.land.first_red.
 *   watchOf(cfg, base, state)   the wrapper's --watch argument, or null (nothing usable configured)
 *   startLook(w, t0)            { look(now) }: a hit { test, rule, minutes, lastLine } or null
 */
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { resultFiles } from './unity-gate.mjs';
import { writeJsonQuiet } from './fsafe.mjs';
import { isOn } from './helpers.mjs';
import { emitEvent } from './event.mjs';
import { testOwners } from './engine-rules.mjs';
import { flakyMatcher } from './engine-flakes.mjs';

export const stateFileOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-land-watch.json`);
const re = (s) => { try { return typeof s === 'string' && s ? new RegExp(s) : null; } catch { return null; } };
const pos = (n) => (Number(n) > 0 ? Number(n) : 0);

/** 3.40 (s2): engines.<x>.play.storm with its defaults when STUDIO_STORM_GUARD is on; null when off or `storm: false`. */
export function stormOf(play, env = process.env) {
  if (!isOn(env.STUDIO_STORM_GUARD) || play?.storm === false) return null;
  const c = play?.storm && typeof play.storm === 'object' ? play.storm : {};
  return { fails: Math.ceil(pos(c.fails)) || 10, withinMin: pos(c.withinMin) || 20, holdsOver: Math.floor(pos(c.holdsOver)) || 20 };
}

/** 3.41 (a): engines.<x>.play.early ({ fails 1, perTrain 1 }, whole numbers from 1) when STUDIO_EARLY_RED is on; null when off or `early: false`. */
export function earlyOf(play, env = process.env) {
  if (!isOn(env.STUDIO_EARLY_RED) || play?.early === false) return null;
  const c = play?.early && typeof play.early === 'object' ? play.early : {};
  const whole = (n) => (Number.isInteger(Number(n)) && Number(n) >= 1 ? Number(n) : 1);
  return { fails: whole(c.fails), perTrain: whole(c.perTrain) };
}

/** first ({ engine, train, round, lanes, repo, tip, skip }): the first_red report; early ({ fails, skip }): the stop. */
export function watchOf(cfg, base, state = '', storm = null, { first = null, early = null } = {}) {
  if (!cfg || typeof cfg !== 'object' || typeof cfg.log !== 'string' || !cfg.log.trim()) return null;
  const stuck = (Array.isArray(cfg.stuck) ? cfg.stuck : []).filter((s) => re(s?.line) && pos(s.maxMin)).map((s) => ({ line: s.line, maxMin: pos(s.maxMin) }));
  const test = re(cfg.test) ? cfg.test : '';
  const fail = (storm || first || early) && re(cfg.fail) ? cfg.fail : '';
  if (!test && !stuck.length && !fail) return null;
  return { log: path.resolve(base, cfg.log.trim()), test, testMaxMin: test ? pos(cfg.testMaxMin) : 0, stuck, everySec: pos(cfg.everySec) || 30, state, ...(fail ? { fail, pass: re(cfg.pass) ? cfg.pass : '', ...(storm ? { storm: { fails: storm.fails, withinMin: storm.withinMin } } : {}), ...(early ? { early } : {}), ...(first ? { first } : {}) } : {}) };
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
  const rules = w.stuck.map((s) => ({ re: new RegExp(s.line), ms: s.maxMin * 60000 }));
  // A log that was there before the run is read from where it ended then.
  const before = new Map(resultFiles([w.log], { maxFiles: 50 }).filter((f) => f.mtimeMs < t0).map((f) => [f.file, f.size]));
  let file = null; let off = 0; let carry = ''; let dec = null; let cur = null; let last = '';
  const reset = (at = 0) => { off = at; carry = ''; dec = new StringDecoder('utf8'); cur = null; for (const r of rules) Object.assign(r, { tok: null, first: 0, seen: 0, line: '' }); };
  const onLine = (line, now) => {
    if (!line.trim()) return;
    last = line;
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
  return {
    look(now = Date.now()) {
      const f = resultFiles([w.log], { sinceMs: t0, maxFiles: 1 })[0];
      if (!f) return null;
      if (f.file !== file) { file = f.file; first = first || now; reset(Math.min(before.get(f.file) ?? 0, f.size)); }
      if (f.size < off) reset();
      if (f.size === off) return null;
      const fd = fs.openSync(f.file, 'r');
      try {
        const b = Buffer.alloc(4 * 1024 * 1024);
        while (off < f.size) {
          const n = fs.readSync(fd, b, 0, Math.min(b.length, f.size - off), off);
          if (n <= 0) break;
          off += n;
          const lines = (carry + dec.write(b.subarray(0, n))).split(/\r?\n/);
          carry = lines.pop().slice(-65536);
          for (const l of lines) onLine(l, now);
        }
      } finally { fs.closeSync(fd); }
      if (w.state && cur) writeJsonQuiet(w.state, { test: cur.test, since: cur.since, at: now });
      const c = counted();
      const ends = endsRun(w.storm, failed.size, now - first) ? { ...hit('storm', now - first, last), fails: failed.size, tests: [...failed].slice(0, 200) }
        : endsRun(w.early, c.length, 0) ? { ...hit('early', now - t0, last), test: c[0], fails: c.length, tests: c.slice(0, 200) } : null;
      if (!told && c.length) { told = true; tellFirst(w.first, c[0], Math.round((now - t0) / 600) / 100, Boolean(ends)); }
      if (ends) return ends;
      if (cur && w.testMaxMin && now - cur.since > w.testMaxMin * 60000) return hit('test', now - cur.since, last);
      for (const r of rules) if (r.tok !== null && r.seen === now && now - r.first >= r.ms) return hit('stuck', now - r.first, r.line);
      return null;
    },
  };
}
