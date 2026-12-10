#!/usr/bin/env node
/**
 * harness/rules-size.mjs — 3.70 (f): the rules check sized to the machine, and its long parts named.
 *   autoSplitMax   rules.focus.splitMax unset (or "auto"): parts at once = min(threads - 2, (free RAM - the floor) / a
 *                  part's RAM), never under 1. The part's RAM is its measured peak (run-cost.mjs partMemory), else
 *                  rules.focus.splitGb, else 4 GB. STUDIO_MACHINE_SCAN=off: the machine is not read, so 1 (as before).
 *   poleReport     after a split check: a part over a third of the wall time (or over twice the median part) is a
 *                  long pole: one line, one engine.rules.long_pole event, and a proposed split into N parts of about
 *                  equal cost from the per-class test times (engines.<x>.rules.times). It proposes only: the game's
 *                  config (studio/game.json) is the owner's and is never written here.
 *   node harness/rules-size.mjs --plan [--engine <x>]   (npm run engine -- rules --plan) the same from the usual times.
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './fsafe.mjs';
import { engineFileOf, flagOf } from './helpers.mjs';
import { ramCheck } from './ram.mjs';
import { scanOff } from './machine.mjs';
import { emitEvent } from './event.mjs';

const timesFile = engineFileOf('times.json');
const rulesFile = engineFileOf('rules.json');
const r1 = (x) => Math.round(x * 10) / 10;
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const secs = (s) => (s >= 600 ? `${Math.round(s)} s (${r1(s / 60)} min)` : `${r1(s)} s`);

/** The machine now: { threads, freeGb } (free RAM by the harness's reader, ram.mjs; null when unknown). */
export function machineNow(env = process.env) {
  const threads = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  let freeGb = null;
  try {
    const r = ramCheck({}, { ...env, STUDIO_RAM_FLOOR_GB: '0.1' });
    freeGb = Number.isFinite(r.freeGb) ? r.freeGb : null;
  } catch { freeGb = null; }
  return { threads, freeGb };
}

/** { max, why }: how many rules parts at once when rules.focus.splitMax is not set. machine: { threads, freeGb } (tests). */
export function autoSplitMax({ env = process.env, gb = 4, floorGb = 3, machine = undefined } = {}) {
  const head = 'rules.focus.splitMax is not set';
  if (machine === undefined && scanOff(env)) return { max: 1, why: `${head} and the machine is not read (STUDIO_MACHINE_SCAN=off): 1` };
  const m = machine || machineNow(env);
  const threads = Math.max(1, Math.floor(Number(m.threads) || 1));
  if (!Number.isFinite(Number(m.freeGb)) || m.freeGb === null) return { max: 1, why: `${head} and free RAM is not known: one at a time` };
  const byCpu = Math.max(1, threads - 2);
  const byRam = Math.floor((Number(m.freeGb) - floorGb) / Math.max(0.1, gb));
  const max = Math.max(1, Math.min(byCpu, byRam));
  const ram = `(${r1(Number(m.freeGb))} GB free - ${floorGb} GB floor) / ${gb} GB a part = ${Math.max(0, byRam)}`;
  return { max, why: `${head}: from the machine, the smaller of ${threads} threads - 2 = ${byCpu} and ${ram}, at least 1` };
}

/** The parts that hold the check up: over a third of the wall time, or over twice the median part. Longest first. */
export function longPoles(parts, wallSec) {
  const timed = (parts || []).filter((p) => p && Number(p.seconds) > 0);
  if ((parts || []).length < 2 || !timed.length) return [];
  const med = timed.length >= 3 ? median(timed.map((p) => Number(p.seconds))) : 0;
  return timed.filter((p) => p.seconds > wallSec / 3 || (med > 0 && p.seconds > 2 * med))
    .sort((a, b) => b.seconds - a.seconds || String(a.filter).localeCompare(String(b.filter)))
    .map((p) => ({ filter: p.filter, seconds: p.seconds, share: wallSec > 0 ? Math.round((100 * p.seconds) / wallSec) : null,
      why: p.seconds > wallSec / 3 ? 'over a third of the wall time' : `over twice the median part (${secs(med)})` }));
}

const classOf = (name) => String(name).replace(/\(.*$/s, '').replace(/\.[^.]*$/, '') || String(name);

/** A part's per-class seconds from the recorded test times: its runs alone first, else its filter's word in the class names. */
export function classTimes(root, engine, filter) {
  const runs = (readJson(timesFile(root, engine), null)?.runs || []).filter((r) => Array.isArray(r?.tests) && r.tests.length);
  const sum = (tests) => {
    const m = new Map();
    for (const [n, s] of tests) m.set(classOf(n), (m.get(classOf(n)) || 0) + Number(s || 0));
    return m;
  };
  const alone = runs.filter((r) => String(r.command) === String(filter)).pop();
  if (alone) return { classes: sum(alone.tests), source: 'the recorded test times of a run of this part alone' };
  const word = String(filter).replace(/^.*?[=~]/, '').trim().toLowerCase();
  const mixed = runs.filter((r) => String(r.command).split('+').includes(String(filter))).pop();
  if (!mixed || word.length < 3) return null;
  const mine = mixed.tests.filter(([n]) => classOf(n).toLowerCase().includes(word));
  if (!mine.length) return null;
  return { classes: sum(mine), source: `the recorded test times of the whole check, the classes whose names hold "${word}"` };
}

/** A proposed split of `filter` into about `n` parts of equal cost (longest class first, each to the lightest part). */
export function splitProposal(root, engine, filter, n) {
  const ct = classTimes(root, engine, filter);
  if (!ct) {
    return { need: `per-class times are needed: set engines.${engine}.rules.times to the result file the test command writes `
      + '(dotnet test: --logger trx), and run this part alone once (rules.focus.splitMax 1, or a run of the check with only it changed): '
      + 'its times are then recorded' };
  }
  const list = [...ct.classes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (list.length < 2) return { need: `${filter} is one class (${list[0]?.[0] || '?'}): it cannot be split by class` };
  const bins = Array.from({ length: Math.max(2, Math.min(n, list.length)) }, () => ({ classes: [], seconds: 0 }));
  for (const [c, s] of list) {
    const b = bins.reduce((x, y) => (y.seconds < x.seconds ? y : x));
    b.classes.push(c);
    b.seconds = r1(b.seconds + s);
  }
  return { n: bins.length, bins, source: ct.source };
}

/** One pole's words: its time and the proposal (or what is needed for one). */
function poleText(p, engine) {
  const pr = p.proposal;
  const more = (b) => (b.classes.length > 6 ? ` and ${b.classes.length - 6} more` : '');
  const bin = (b) => `[${b.classes.slice(0, 6).join(', ')}${more(b)}] ${secs(b.seconds)}`;
  const how = pr ? `proposed split into ${pr.n} parts of about equal cost, from ${pr.source}: ${pr.bins.map(bin).join('; ')}` : p.need;
  const share = p.share !== null ? `, ${p.share}% of the wall time` : '';
  return `long pole: ${p.filter} took ${secs(p.seconds)} (${p.why}${share}); ${how} (a proposal: engines.${engine}.rules is the owner's)`;
}

/** The poles of `parts` [{ filter, seconds }] in `wallSec`, each with a proposal sized against the check's balance. */
export function polesOf(root, engine, parts, wallSec, atOnce = 1) {
  const timed = parts.filter((p) => Number(p?.seconds) > 0).map((p) => Number(p.seconds));
  const target = Math.max(median(timed), timed.reduce((a, x) => a + x, 0) / Math.max(1, atOnce), 1);
  return longPoles(parts, wallSec).map((p) => {
    const pr = splitProposal(root, engine, p.filter, Math.ceil(p.seconds / target));
    return pr.need ? { ...p, need: pr.need } : { ...p, proposal: pr };
  });
}

/** After a split check: { line, poles } and one engine.rules.long_pole event when a part held it up. Never throws. */
export function poleReport({ root, engine, parts, wallSec, atOnce = 1, train = '', emit = emitEvent }) {
  try {
    const poles = polesOf(root, engine, parts, wallSec, atOnce);
    if (!poles.length) return { line: '', poles };
    const named = poles.slice(0, 3).map((p) => poleText(p, engine)).join(' | ');
    const line = `the parts took ${secs(wallSec)} of wall time, up to ${atOnce} at once; ${named}`;
    try {
      const meta = { engine, train: train || null, wallSec: r1(wallSec), atOnce, poles: poles.slice(0, 10) };
      const msg = `${engine} rules check: ${line}`.slice(0, 600);
      emit({ type: 'engine.rules.long_pole', agent: `${engine}-train`, track: `engine:${engine}`, status: 'warn', msg, meta });
    } catch { /* said in the line */ }
    return { line, poles };
  } catch (e) { return { line: '', poles: [], error: String(e?.message || e) }; }
}

/** `rules --plan`: the parts at once and why, the start order, the estimated wall time and the long poles. */
export async function planLines(root, engine, { env = process.env } = {}) {
  const focus = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.rules?.focus || {};
  const stats = readJson(rulesFile(root, engine), null)?.partStats || {};
  const usual = (st) => median((st?.runs || (st?.seconds ? [st.seconds] : [])).filter((x) => x > 0));
  const parts = Object.entries(stats).map(([filter, st]) => ({ filter, seconds: usual(st) }));
  const { partMemory } = await import('./run-cost.mjs');
  const { splitPlan } = await import('./rules-parts.mjs');
  const plan = splitPlan(focus, { env, memory: parts.length ? partMemory(root, engine, parts.map((p) => p.filter)) : null });
  const L = [`[engine-rules] ${engine} rules check plan (nothing is run): ${plan.why}`];
  if (!parts.length) {
    L.push('  no part has a recorded time yet: they start in their listed order; long poles are named after a run');
    return L;
  }
  const order = parts.slice().sort((a, b) => b.seconds - a.seconds || a.filter.localeCompare(b.filter));
  const sum = parts.reduce((a, p) => a + p.seconds, 0);
  const wall = Math.max(order[0].seconds, sum / plan.max);
  const first = order.slice(0, 8).map((p) => `${p.filter} ${secs(p.seconds)}`).join(', ');
  const rest = order.length > 8 ? `, and ${order.length - 8} more` : '';
  L.push(`  ${parts.length} part(s) with a usual time; start order, longest first (no record: before these): ${first}${rest}`);
  L.push(`  estimated wall time: about ${secs(wall)} (${plan.max} at once)`);
  const poles = polesOf(root, engine, parts, wall, plan.max);
  for (const p of poles) L.push(`  ${poleText(p, engine)}`);
  if (!poles.length) L.push('  no long pole: no part is over a third of the wall time or twice the median part');
  L.push(`  (a proposal only: studio/game.json is not changed)`);
  return L;
}

async function cli(argv) {
  const engine = flagOf(argv)('engine') || 'unity';
  const { mainRoot } = await import('./worktree.mjs');
  for (const l of await planLines(mainRoot(), engine)) console.log(l);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`[rules-size] ${e?.stack || e}`); process.exit(1); });
}
