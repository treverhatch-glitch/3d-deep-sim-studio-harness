/**
 * harness/gate-admit.mjs — when the second engine gate (engines.<x>.gates, engine-gates.mjs) may start an editor.
 * It is admitted only when MEASURED free RAM and commit headroom (where it is a measure: machine-headroom.mjs
 * memoryCovers) each cover a second editor (its trace p90, else gate2.neededGb, 10) plus gate2.safetyFloorGb (4).
 * Otherwise gate 2 stays idle and says why: the gate2_idle_reason signal, once per reason change.
 * The figures are read again right before the editor starts (gate2Recheck; the first read can be minutes old).
 * The two gates never share an engine cache (gateCaches, sharedCache). Use order: a post-land check beside a train,
 * then a media build or tour, then two small trains (gate2Pick). engines.<x>.gate2 false: gate 2 is never admitted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { signal as realSignal } from './signals.mjs';
import { readRamTrace, traceP90 } from './ram-trace.mjs';
import { machineHeadroom, memoryCovers } from './machine-headroom.mjs';
import { scanOff } from './machine.mjs';
import { gateConfig, secondGate } from './engine-gates.mjs';
import { measureTree } from './lane-disk.mjs';
import { admissionDecision } from './pipelines/lane-hardware/core.mjs';

export const GATE2 = Object.freeze({ neededGb: 10, safetyFloorGb: 4, smallTrainLanes: 3, minSamples: 5 });
export const GATE2_ORDER = Object.freeze(['post-land', 'media', 'train']);
const stateFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-gate2.json`);
const fin = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const g1 = (x) => (x === null ? null : Math.round(x * 10) / 10);

/** engines.<x>.gate2 over the defaults: { on, neededGb, safetyFloorGb, smallTrainLanes, cacheDir }. */
export function gate2Cfg(cfg = {}) {
  const g = cfg?.gate2 && typeof cfg.gate2 === 'object' ? cfg.gate2 : {};
  const n = (k) => (Number(g[k]) > 0 ? Number(g[k]) : GATE2[k]);
  const cacheDir = typeof cfg?.cacheDir === 'string' && cfg.cacheDir.trim() ? cfg.cacheDir.trim() : null;
  return { on: cfg?.gate2 !== false && g.enabled !== false, neededGb: n('neededGb'), safetyFloorGb: n('safetyFloorGb'),
    smallTrainLanes: n('smallTrainLanes'), cacheDir };
}

/** A second editor's need: the larger measured p90 of the trace's play and edit stages (5+ samples), else the default. */
export function editorNeedGb(trace, cfg = {}) {
  const c = gate2Cfg(cfg);
  const m = [traceP90(trace, 'play'), traceP90(trace, 'edit')].filter((x) => x && x.samples >= GATE2.minSamples);
  const p90 = m.length ? Math.max(...m.map((x) => x.p90)) : null;
  return p90 === null ? { gb: c.neededGb, source: 'default' } : { gb: p90, source: 'measured' };
}

/** Each gate's folder and engine cache: [{ gate, folder, cache }] (cache: folder/engines.<x>.cacheDir, else the folder). */
export function gateCaches(cfg = {}) {
  const c = gate2Cfg(cfg);
  const out = [];
  for (const k of [1, 2]) {
    const g = gateConfig(cfg, k);
    const folder = g ? g.gateWorktree || g.cwd || null : null;
    if (folder) out.push({ gate: k, folder: path.resolve(folder), cache: path.resolve(folder, c.cacheDir || '.') });
  }
  return out;
}

const realOf = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (a, b) => { const r = path.relative(b, a); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** Why the two gates' caches or folders overlap (the same, one inside the other, or a link into the other), or null. */
export function sharedCache(cfg = {}, { real = realOf } = {}) {
  const [a, b] = gateCaches(cfg);
  if (!a || !b) return null;
  const [ra, rb] = [real(a.cache), real(b.cache)];
  if (inside(ra, rb) || inside(rb, ra)) return `gate 2's engine cache ${b.cache} is gate 1's (${a.cache}): each gate needs its own`;
  const [fa, fb] = [real(a.folder), real(b.folder)];
  if (inside(fa, fb) || inside(fb, fa)) return `gate 2's folder ${b.folder} and gate 1's (${a.folder}) are nested: each needs its own copy`;
  return null;
}

/**
 * The admission, pure: { admit, reason, why, freeRamGb, commitHeadroomGb, neededGb }. reason is one of off, no_gate,
 * shared_cache, unknown_ram, unknown_commit, low_ram, low_commit, admitted.
 */
export function gate2Admit({ headroom = {}, cfg = {}, trace = null, real, platform } = {}) {
  const c = gate2Cfg(cfg);
  const need = editorNeedGb(trace, cfg);
  const neededGb = g1(need.gb + c.safetyFloorGb);
  const freeRamGb = fin(headroom.availRamGb);
  const commitHeadroomGb = fin(headroom.commitHeadroomGb);
  const out = (admit, reason, why) => ({ admit, reason, why, freeRamGb: g1(freeRamGb), commitHeadroomGb: g1(commitHeadroomGb), neededGb });
  const sum = `a second editor ${g1(need.gb)} GB (${need.source}) + the ${c.safetyFloorGb} GB floor = ${neededGb} GB`;
  if (!c.on) return out(false, 'off', 'gate 2 is off (studio/game.json engines.<x>.gate2 false)');
  const sg = secondGate(cfg);
  if (!sg.ok) return out(false, 'no_gate', sg.why);
  const sc = sharedCache(cfg, real ? { real } : {});
  if (sc) return out(false, 'shared_cache', sc);
  const m = memoryCovers({ headroom, needGb: neededGb, platform });
  if (!m.ok) return out(false, m.reason, `${m.why}: gate 2 stays idle (needs ${sum})`);
  return out(true, 'admitted', `${m.why}: ${sum}`);
}

/**
 * The next job for gate 2 from candidates [{ kind: 'post-land' | 'media' | 'train', lanes?, id }], by the use order; a
 * train only when it and the train on gate 1 (runningLanes) are both small (smallTrainLanes). null: none fits.
 */
export function gate2Pick(cands = [], { cfg = {}, runningLanes = null } = {}) {
  const small = gate2Cfg(cfg).smallTrainLanes;
  const ok = (x) => x.kind !== 'train' || (Number(x.lanes) <= small && Number.isFinite(runningLanes) && runningLanes <= small);
  for (const kind of GATE2_ORDER) {
    const hit = cands.find((x) => x?.kind === kind && ok(x));
    if (hit) return hit;
  }
  return null;
}

/** Writes gate2_idle_reason when the reason differs from the last one recorded; an admission clears the record. */
function sayIdle(root, engine, a, deps) {
  const file = stateFile(root, engine);
  const last = readJson(file, null);
  if ((last?.reason || null) === (a.admit ? null : a.reason)) return;
  try { writeJson(file, { reason: a.admit ? null : a.reason, at: new Date(deps.now ?? Date.now()).toISOString() }); } catch (e) {
    (deps.warn || ((m) => process.stderr.write(`${m}\n`)))(`[gate-admit] ${file} could not be written: ${e.message}`);
  }
  if (a.admit) return;
  (deps.signal || realSignal)('gate2_idle_reason', { engine, reason: a.reason, freeRamGb: a.freeRamGb,
    commitHeadroomGb: a.commitHeadroomGb, neededGb: a.neededGb }, { track: `engine:${engine}`, msg: a.why });
}

/**
 * The machine's own word on a second gate (pipelines/lane-hardware/core.mjs): 10 GB of free RAM, and disk for gate 2's copy when it
 * has no engine cache yet (gate 1's cache is measured for its size). Null when it admits, else gate2Admit's refusal shape.
 */
function machineRefusal(root, engine, { cfg, env, admitted, admission = admissionDecision }) {
  const [one, two] = [1, 2].map((k) => gateCaches(cfg).find((g) => g.gate === k));
  const fresh = !two || !fs.existsSync(two.cache);
  const m = fresh && one && fs.existsSync(one.cache) ? measureTree(one.cache, Date.now() + 5000) : null;
  const d = admission({ kind: 'second-gate', root, env, key: engine, silent: true, newWorktrees: fresh ? 1 : 0,
    measuredLibraryGb: m ? m.bytes / 1024 ** 3 : null });
  return d.ok ? null : { ...admitted, admit: false, reason: d.reason, why: `${d.why}: gate 2 stays idle`, freeRamGb: g1(d.freeRamGb) };
}

/**
 * Gate 2's admission now for `engine`: the live headroom (fresh: read again, no cached probe), the trace and the
 * engine's config, then the machine's own floors (left out when the headroom is given). deps: { headroom, probe, cfg, trace,
 * signal, warn, now, real, admission }. Same shape as gate2Admit.
 */
export function gate2Now(root, engine, { env = process.env, fresh = false, deps = {} } = {}) {
  const cfg = deps.cfg || readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine] || {};
  const headroom = deps.headroom || machineHeadroom({ env, fresh, ...(deps.probe ? { probe: deps.probe } : {}) });
  const trace = deps.trace !== undefined ? deps.trace : readRamTrace(root, engine);
  const fits = gate2Admit({ headroom, cfg, trace, real: deps.real, platform: deps.platform });
  const a = (fits.admit && !deps.headroom && machineRefusal(root, engine, { cfg, env, admitted: fits, admission: deps.admission })) || fits;
  sayIdle(root, engine, a, deps);
  return a;
}

/** The read right before gate 2's editor starts: gate2Now with a fresh headroom (deps.recheck replaces it in tests). */
export const gate2Recheck = (root, engine, o = {}) => gate2Now(root, engine, {
  ...o, fresh: true, deps: { ...(o.deps || {}), headroom: o.deps?.recheck || undefined } });

/** Every configured gate folder of every engine in studio/game.json (resolved), for the cache hygiene. */
export function gateFolders(root, engines = null) {
  const all = engines || readJson(path.join(root, 'studio', 'game.json'), null)?.engines || {};
  const out = new Set();
  for (const cfg of Object.values(all)) {
    if (!cfg || typeof cfg !== 'object') continue;
    for (const g of gateCaches(cfg)) out.add(g.folder);
  }
  return [...out];
}

/**
 * For the train's two-gate callers (parallelUse's gate2, runGateChild's admit with fresh): null (no change) when no
 * second gate is configured, or with no live memory read (STUDIO_MACHINE_SCAN=off, or a stand-in STUDIO_TEST_MACHINE
 * without STUDIO_TEST_LIVE_MEM): the heavy budget alone decides, said once on stderr. Else gate2Now. gate2 false refuses.
 */
let saidScanOff = false;
export function gate2For(root, engine, cfg = null, env = process.env, { fresh = false, deps = {} } = {}) {
  const c = cfg || readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine] || {};
  if (!secondGate(c).ok) return null;
  if (scanOff(env) || (env.STUDIO_TEST_MACHINE && !env.STUDIO_TEST_LIVE_MEM)) {
    const say = '[gate-admit] no live memory read (machine scan off, or a stand-in machine): gate 2 is not asked for measured headroom\n';
    if (!saidScanOff) process.stderr.write(say);
    saidScanOff = true;
    return gate2Cfg(c).on ? null : gate2Admit({ cfg: c });
  }
  return gate2Now(root, engine, { env, fresh, deps: { cfg: c, ...deps } });
}
