/**
 * harness/train-shadow.mjs — 3.40 (s): the queue core (harness/queue-core.mjs) in shadow beside both live trains. Each
 * hook runs after the live decision is made, on a JSON copy of its inputs, inside try/catch; nothing it returns is
 * read by a train. Per train: one `train.shadow` event and one line in .studio/train/shadow.jsonl (newest 2,000).
 * STUDIO_TRAIN_SHADOW=off (default on): every hook returns at once. `npm run task -- train shadow [--days N]` reads
 * the lines (shadowText); the digest has one line (shadowDigestLine). docs/WORK-ORGANIZATION.md has the coverage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { appendLine, writeAtomic } from './fsafe.mjs';
import { switchOf } from './helpers.mjs';
import * as queueCore from './queue-core.mjs';

export const shadowOn = switchOf('STUDIO_TRAIN_SHADOW');
/** The most lanes, results and trace events the shadow considers; above it a decision is "not compared: too large". */
export const SHADOW_CAP = { lanes: 24, results: 80, events: 600 };
const file = (root) => path.join(root, '.studio', 'train', 'shadow.jsonl');
const runs = new Map();
const cut = (v) => { const t = JSON.stringify(v) ?? 'undefined'; return t.length > 300 ? `${t.slice(0, 297)}...` : t; };
const copy = (v) => JSON.parse(JSON.stringify(v ?? null));
const sorted = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));

function runOf(id) {
  const k = String(id);
  if (!runs.has(k)) { runs.set(k, { compared: 0, matched: 0, mismatches: [], notCompared: [], skipped: 0, failed: false, ms: 0, trace: null }); if (runs.size > 16) runs.delete(runs.keys().next().value); }
  return runs.get(k);
}
const notCompared = (r, point, why) => { r.skipped += 1; if (r.notCompared.length < 5) r.notCompared.push({ point, why: String(why).slice(0, 300) }); };

/** Ask the core (ask() returns [live, core] as plain data) and record the answer; never throws. */
function compare(r, point, ask) {
  try {
    const [live, core] = ask();
    r.compared += 1;
    if (sorted(live) === sorted(core)) r.matched += 1;
    else if (r.mismatches.length < 5) r.mismatches.push({ point, live: cut(live), core: cut(core) });
  } catch (e) {
    r.failed = true;
    notCompared(r, point, `shadow failed: ${e?.message || e}`);
  }
}

/** Engine train: after `st = nextStep(args)`. Closures become data: flaky as names, timeoutRetry per failure list. */
export function engineShadow(id, args, st, core = queueCore) {
  if (!shadowOn()) return;
  const r = runOf(id);
  const t0 = performance.now();
  try {
    const results = args.results || [];
    if ((args.lanes || []).length > SHADOW_CAP.lanes || results.length > SHADOW_CAP.results) { notCompared(r, 'engine.next', 'not compared: too large'); return; }
    if (args.guilty) { notCompared(r, 'engine.next', 'not compared: STUDIO_GUILTY_LANE (the core does not know it)'); return; }
    const odd = Object.keys(args).filter((k) => typeof args[k] === 'function' && !['flaky', 'timeoutRetry'].includes(k));
    if (odd.length) { notCompared(r, 'engine.next', `not compared: ${odd.join(', ')} is a function`); return; }
    const lists = results.map((x) => [...new Set(Array.isArray(x.failures) ? x.failures : [])]);
    const flaky = [...new Set(lists.flat())].filter((n) => Boolean(args.flaky?.(n)));
    const timeoutOk = Object.fromEntries(lists.map((F) => [JSON.stringify(F), Boolean(args.timeoutRetry?.(F))]));
    const { flaky: _f, timeoutRetry: _t, ...plain } = args;
    const input = copy({ ...plain, results: results.map(({ r: _r, ...x }) => x), flaky, timeoutOk });
    const live = { ...st, ...(st.red ? { red: results.indexOf(st.red) } : {}) };
    compare(r, 'engine.next', () => { const ci = copy(input); const c = core.engineNext(ci); return [copy(live), copy({ ...c, ...(c?.red ? { red: ci.results.indexOf(c.red) } : {}) })]; });
  } catch (e) { r.failed = true; notCompared(r, 'engine.next', `shadow failed: ${e?.message || e}`); } finally { r.ms += performance.now() - t0; }
}

/** Studio train: the run-alone pick, once it is made (ready: the lanes before it, group: after it). */
export function studioPick(id, ready, group, core = queueCore) {
  if (!shadowOn() || ready.length < 2) return;
  const r = runOf(id);
  const t0 = performance.now();
  if (ready.length > SHADOW_CAP.lanes) { notCompared(r, 'studio.alone', 'not compared: too large'); return; }
  compare(r, 'studio.alone', () => {
    const input = copy(ready.map((l) => ({ task: l.task, own: Boolean(l.own), alone: Boolean(l.runAlone?.yes) })));
    return [{ group: group.map((l) => l.task), out: ready.filter((l) => !group.includes(l)).map((l) => l.task) }, core.studioAlone(input)];
  });
  r.ms += performance.now() - t0;
}

/** Studio train: the batch that rides (in order) and the policy; from here on the train's events are its trace. */
export function studioBatch(id, ready, { mode, landPrefix, oneLane, depInfo }) {
  if (!shadowOn()) return;
  try {
    const tasks = ready.map((l) => l.task);
    const after = Object.fromEntries(tasks.map((t) => [t, (depInfo?.map?.get(t) || []).filter((d) => tasks.includes(d) && !depInfo.done?.has(d))]));
    runOf(id).trace = copy({ lanes: tasks, queued: ready.filter((l) => l.fromQueue).map((l) => l.task), after, mode, landPrefix, oneLane: Boolean(oneLane), events: [] });
  } catch {}
}

/** Studio train: every task.train.* event after the batch (harness/train.mjs ev). */
export function studioTap(id, type, msg, extra = {}) {
  try {
    const t = runs.get(String(id))?.trace;
    if (!t) return;
    if (t.events.length >= SHADOW_CAP.events) t.big = true;
    else t.events.push(copy({ type, task: extra.task || null, msg: type === 'deferred' ? String(msg).slice(0, 400) : '', meta: extra.meta || {} }));
  } catch {}
}

// The only events a train the core can judge emits after its batch; any other one is a path it does not model.
const MODELLED = new Set(['red', 'bisect', 'bisect_round', 'recheck', 'dropped', 'deferred', 'prefix_landed', 'landed', 'done']);
// The deferrals the core makes: behind an early-landed green prefix, an --after lane whose lane left, or together-red.
const DEFER_MODELLED = /landed early as a green prefix|\(--after\), which is not in this train any more|passes alone but not together/;
const meets = (g, H) => (g || []).some((t) => H.has(t));

/** The live train's outcome and the oracle it implies: { input, live } or { why } (not comparable). */
export function liveOutcome(t) {
  const B = t.lanes;
  const H = new Set();
  let lastRed = null; let bisected = false; let done = null;
  const back = [];
  for (const e of t.events) {
    if (!MODELLED.has(e.type)) return { why: `not comparable: the train took a path the core does not model (${e.type})` };
    const m = e.meta || {};
    if (e.type === 'red') { lastRed = m.lanes || []; bisected = false; }
    if (e.type === 'bisect') {
      bisected = true;
      if (m.culprit) H.add(m.culprit);
      for (const a of m.alone || []) if (!a.ok) H.add(a.task);
    }
    if (e.type === 'dropped' && B.includes(e.task)) {
      if (!H.has(e.task) && !bisected && lastRed?.length === 1 && lastRed[0] === e.task) H.add(e.task);
      if (!H.has(e.task)) return { why: `not comparable: ${e.task} was handed back for another cause (${m.cause || '?'})` };
      back.push(e.task);
    }
    if (e.type === 'deferred' && B.includes(e.task) && !DEFER_MODELLED.test(e.msg)) return { why: `not comparable: ${e.task} was deferred for a reason the core does not model` };
    if (e.type === 'done') done = m;
  }
  if (!done) return { why: 'not comparable: the train recorded no end' };
  for (const e of t.events) {
    const m = e.meta || {};
    const bad = (e.type === 'red' && !meets(m.lanes, H)) || (e.type === 'bisect' && (m.steps || []).some((s) => Boolean(s.ok) === meets(s.prefix, H)))
      || (e.type === 'bisect' && (m.alone || []).some((a) => Boolean(a.ok) === H.has(a.task))) || (e.type === 'prefix_landed' && meets(m.lanes, H));
    if (bad) return { why: `not comparable: the results contradict "red exactly when a blamed lane rides" (${e.type}: flaky, or lanes red only together)` };
  }
  const live = { landed: (done.landed || []).filter((x) => B.includes(x)), back, deferred: (done.deferred || []).filter((x) => B.includes(x)), left: [] };
  const ended = [...live.landed, ...live.back, ...live.deferred];
  const lost = B.filter((x) => ended.filter((y) => y === x).length !== 1);
  if (lost.length) return { why: `not comparable: ${lost.join(', ')} has no single end in this train` };
  const { events: _e, big: _b, ...rest } = t;
  return { input: { ...rest, red: [...H] }, live, checks: (done.verifies || 0) + (done.rechecks || 0) };
}

const ends = (o) => ({ landed: [...o.landed].sort(), back: [...o.back].sort(), deferred: [...o.deferred].sort(), left: [...(o.left || [])].sort() });

/** After a train ended (outside its lock): the studio outcome compared, then the event and the line. Never throws. */
export function shadowFlush(root, id, { track, core = queueCore } = {}) {
  try {
    const r = runs.get(String(id));
    if (!r || !shadowOn()) return null;
    runs.delete(String(id));
    const t = r.trace;
    if (t) {
      const t0 = performance.now();
      if (t.lanes.length > SHADOW_CAP.lanes || t.big) notCompared(r, 'studio.end', 'not compared: too large');
      else {
        let lo = null;
        try { lo = liveOutcome(t); } catch (e) { lo = { why: `shadow failed: ${e?.message || e}` }; r.failed = true; }
        if (lo.why) notCompared(r, 'studio.end', lo.why);
        else { let cc = null; compare(r, 'studio.end', () => { const c = core.studioEnd(copy(lo.input)); cc = c?.checks ?? null; return [ends(lo.live), ends(c)]; }); r.checks = { live: lo.checks, core: cc }; }
      }
      r.ms += performance.now() - t0;
    }
    const rec = { ts: new Date().toISOString(), train: String(id), track, compared: r.compared, matched: r.matched, mismatched: r.compared - r.matched, skipped: r.skipped, mismatches: r.mismatches, notCompared: r.notCompared, ...(r.failed ? { failed: true } : {}), ...(r.checks ? { checks: r.checks } : {}), ms: Math.round(r.ms * 100) / 100 };
    emitEvent({ type: 'train.shadow', agent: 'train', status: r.failed || rec.mismatched ? 'warn' : 'ok', msg: `train ${id}: shadow (${track}) ${r.failed ? 'failed; ' : ''}${rec.matched}/${rec.compared} decisions matched the queue core, ${rec.skipped} not compared`, meta: { ...rec, ts: undefined } });
    const f = file(root);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    appendLine(f, JSON.stringify(rec));
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    if (lines.length > 2000) writeAtomic(f, `${lines.slice(-1000).join('\n')}\n`);
    return rec;
  } catch { return null; }
}

/** The shadow lines of the last `days` days, by day (UTC) and track, and the run of clean days up to now. */
export function shadowSummary(root, { days = 7, now = Date.now() } = {}) {
  let recs = [];
  try { recs = fs.readFileSync(file(root), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x?.ts); } catch {}
  const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
  const window = Array.from({ length: Math.max(1, days) }, (_, i) => dayOf(now - i * 86400000));
  recs = recs.filter((x) => window.includes(x.ts.slice(0, 10)));
  const rows = [];
  for (const d of window.slice().reverse()) for (const track of [...new Set(recs.filter((x) => x.ts.startsWith(d)).map((x) => x.track))].sort()) {
    const rs = recs.filter((x) => x.ts.startsWith(d) && x.track === track);
    const sum = (k) => rs.reduce((a, x) => a + (Number(x[k]) || 0), 0);
    rows.push({ day: d, track, trains: rs.length, compared: sum('compared'), matched: sum('matched'), mismatched: sum('mismatched'), skipped: sum('skipped') });
  }
  // A clean day: at least one decision compared and none differed. A day with no train is skipped; any other day ends the run.
  let clean = 0; let empty = 0;
  for (const d of window) {
    const rs = rows.filter((x) => x.day === d);
    if (!rs.length) { empty += 1; continue; }
    if (rs.some((x) => x.mismatched) || !rs.some((x) => x.compared)) break;
    clean += 1;
  }
  const newest = recs.filter((x) => x.mismatches?.length).slice(-5).reverse();
  return { rows, clean, empty, newest };
}

export function shadowText(root, opts = {}) {
  const s = shadowSummary(root, opts);
  const head = 'day         track     trains  compared  matched  mismatches  not comparable';
  const body = s.rows.map((x) => `${x.day}  ${x.track.padEnd(8)}  ${String(x.trains).padStart(6)}  ${String(x.compared).padStart(8)}  ${String(x.matched).padStart(7)}  ${String(x.mismatched).padStart(10)}  ${String(x.skipped).padStart(14)}`);
  const mm = s.newest.flatMap((x) => [`${x.ts} train ${x.train} (${x.track}):`, ...x.mismatches.map((m) => `  ${m.point}\n    live: ${m.live}\n    core: ${m.core}`)]);
  return [`Queue core in shadow, last ${opts.days || 7} day(s) (.studio/train/shadow.jsonl):`, ...(body.length ? [head, ...body] : ['no train was recorded']), `clean days in a row: ${s.clean} (${s.empty} day(s) with no train skipped)`, ...(mm.length ? ['newest mismatches:', ...mm] : [])].join('\n');
}

/** The digest's line: '' when no train was recorded in 7 days. */
export function shadowDigestLine(root, now = Date.now()) {
  const s = shadowSummary(root, { days: 7, now });
  if (!s.rows.length) return '';
  const n = (k) => s.rows.reduce((a, x) => a + x[k], 0);
  return `Queue core in shadow (7 days): clean days in a row: ${s.clean}; ${n('compared')} decisions compared, ${n('mismatched')} mismatches, ${n('skipped')} not comparable (npm run task -- train shadow).`;
}
