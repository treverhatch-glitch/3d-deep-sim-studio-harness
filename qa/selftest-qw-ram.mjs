/**
 * qa/selftest-qw-ram.mjs — the RAM trace (ram-trace.mjs), the per-stage land reserve (stage-reserve.mjs), the launch
 * guard for new agents during a land run (machine-headroom.mjs headroomGuard) and the second gate's admission
 * (gate-admit.mjs). Recorded data: studio/handoff/replay/ram-samples-1217.json (three sample files from the studio PC,
 * the 27.8 GB reserve, the 28 of 31.8 GB moment). [ram] lines were never kept in a log: the lines here are stand-ins
 * built in the format the evidence states. Pure, or files under tmpRoot; no real machine is read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const imp = (dir, f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
const sig = () => { const seen = []; const fn = (name, meta) => { seen.push({ name, meta }); return { name, meta }; }; return { seen, fn }; };

export async function selftest({ dir, report, tmpRoot, root }) {
  const base = root || process.env.UNIT_ROOT;
  const fx = JSON.parse(fs.readFileSync(path.join(base, 'studio', 'handoff', 'replay', 'ram-samples-1217.json'), 'utf8'));
  const rt = await imp(dir, 'ram-trace.mjs');
  const sr = await imp(dir, 'stage-reserve.mjs');
  const mh = await imp(dir, 'machine-headroom.mjs');
  const ga = await imp(dir, 'gate-admit.mjs');
  const studio = path.join(tmpRoot, 'qw-ram');
  const samples = path.join(studio, '.studio', 'engine', 'unity-samples');
  fs.mkdirSync(samples, { recursive: true });
  for (const f of fx.files) fs.writeFileSync(path.join(samples, f.name), f.text);
  await traceChecks({ dir, report, rt, fx, studio, samples });
  const trace = rt.readRamTrace(studio, 'unity');
  await reserveChecks({ dir, report, sr, fx, trace, studio });
  guardChecks({ report, sr, mh, fx, trace });
  await platformChecks({ dir, report, mh, ga, trace, studio });
  await gateChecks({ dir, report, ga, fx, trace, studio, tmpRoot });
}

async function traceChecks({ dir, report, rt, fx, studio, samples }) {
  const s = sig();
  const lines = ['GroupA', 'GroupB', 'GroupC', 'GroupD', 'GroupE']
    .map((g, i) => `[ram] seconds=${30 * (i + 1)} rssGb=${(1 + i * 0.25).toFixed(2)} group=${g}`);
  const w = rt.writeRamTrace(studio, 'unity', { train: 'TR0', lines, defaultStage: 'rules', deps: { signal: s.fn } });
  const file = path.join(studio, '.studio', 'engine', 'unity-ram-trace.json');
  const t = JSON.parse(fs.readFileSync(file, 'utf8'));
  const e = fx.expect;
  report('QW-U1217g: the three recorded sample files persist into unity-ram-trace.json (play: 155 samples, p90 11.55, max 12.32 GB)',
    w.ok && t.stages.play?.samples === e.playSamples && t.stages.play.p90 === e.playP90Gb && t.stages.play.max === e.playMaxGb
      && Object.keys(t.stages.play.groups).length === 2, JSON.stringify(t.stages.play || t).slice(0, 600));
  report('QW-U1217g: [ram] lines (stand-ins in the recorded format) persist per stage and per group with p50/p90/max',
    t.stages.rules?.samples === 5 && t.stages.rules.groups.GroupA?.max === 1 && t.stages.rules.p90 === 2,
    JSON.stringify(t.stages.rules || {}));
  const { recycleDefaults } = await imp(dir, 'test-recycle.mjs');
  const rows = Array.isArray(t?.rows) ? t.rows : [];
  const d = recycleDefaults({ trace: rows, totalRamGb: 31.8, headroom: null });
  report('QW-U1217g: the trace is read by train-extra.mjs as it reads it today (rows -> recycleDefaults: from the trace, not MISSING)',
    d.missing === false && d.from === 'trace', JSON.stringify(d));
  const ev = s.seen.find((x) => x.name === 'ram_trace_written');
  report('QW-U1217g: ram_trace_written { engine, train, stages, samples, file }',
    ev && ev.meta.engine === 'unity' && ev.meta.train === 'TR0' && ev.meta.stages.join() === 'play,rules'
      && ev.meta.samples === 160 && ev.meta.file === '.studio/engine/unity-ram-trace.json', JSON.stringify(ev));
  fs.writeFileSync(path.join(samples, '9999-bad.csv'), 'no meta here\n1,2,3\n');
  const s2 = sig();
  rt.writeRamTrace(studio, 'unity', { train: 'TR0', lines: ['[ram] group=X unityGb=abc', '[ram] stage=play unityGb=3.5 totalGb=20'],
    deps: { signal: s2.fn } });
  const m = s2.seen[0]?.meta;
  const t2 = rt.readRamTrace(studio, 'unity');
  report('QW-U1217g: a malformed line and a malformed file are counted in the signal, the rest is kept (earlier lines of the train too)',
    m?.malformed.lines === 1 && m.malformed.files === 1 && m.malformed.rows === 2 && t2.stages.rules.samples === 5
      && t2.stages.play.samples === 156, JSON.stringify({ m, play: t2.stages.play?.samples }));
  fs.rmSync(path.join(samples, '9999-bad.csv'));
  const te = await imp(dir, 'train-extra.mjs');
  const calls = [];
  const px = { root: studio, engine: 'unity', id: 'T1', s: { cfg: {} }, log: () => {} };
  te.traceAfterLand(px, { ramLines: ['[ram] stage=play unityGb=9 totalGb=20'] }, (...a) => { calls.push(a); return { ok: true }; });
  te.traceAfterLand({ ...px, s: { cfg: { ramTrace: false } } }, {}, (...a) => { calls.push(a); return { ok: true }; });
  report('QW-U1217g: each land run writes the trace with its [ram] lines; engines.<x>.ramTrace false writes none',
    calls.length === 1 && calls[0][2].lines.length === 1 && calls[0][2].train === 'T1', JSON.stringify(calls));
  const got = rt.ramLinesOf('a\r\n[ram] seconds=1 rssGb=2 group=G\r\nb');
  report('QW-U1217g: ramLinesOf picks a run output\'s [ram] lines for its result', got.ramLines?.length === 1 && !rt.ramLinesOf('x').ramLines,
    JSON.stringify(got));
}

async function reserveChecks({ dir, report, sr, fx, trace, studio }) {
  const full = fx.reserve.fullLandGb;
  const narrowPart = sr.stageReserve({ stage: 'narrow', trace, fullGb: full, partGb: fx.reserve.narrowPartGb });
  const narrowNone = sr.stageReserve({ stage: 'narrow', trace: null, fullGb: full });
  report('QW-H1216c: a narrowing step reserves its measured part (1 GB -> 2 GB), unmeasured 4 GB: both below the 27.8 GB land reserve',
    narrowPart.reserveGb === 2 && narrowPart.source === 'measured' && narrowNone.reserveGb === 4 && narrowNone.reserveGb < full,
    JSON.stringify({ narrowPart, narrowNone }));
  const unmeasured = ['compile', 'edit', 'play', 'build'].map((stage) => sr.stageReserve({ stage, trace: null, fullGb: full }));
  report('QW-H1216c: an unmeasured stage that starts an editor keeps the full 27.8 GB land figure',
    unmeasured.every((r) => r.reserveGb === full && r.source === 'fallback'), JSON.stringify(unmeasured));
  const play = sr.stageReserve({ stage: 'play', trace, fullGb: full });
  report('QW-H1216c: a measured land stage reserves p90 x 1.15 rounded up (11.55 GB -> 14 GB)',
    play.reserveGb === fx.expect.playReserveGb && play.p90Gb === fx.expect.playP90Gb && play.source === 'measured', JSON.stringify(play));
  const fb = sr.stageReserve({ stage: 'compile', trace: null, fullGb: full, cfg: { reserve: { fallbackGb: { compile: 9 } } } });
  report('QW-H1216c: engines.<x>.reserve.fallbackGb sets a stage\'s unmeasured reserve', fb.reserveGb === 9, JSON.stringify(fb));
  const s = sig();
  const lock = { id: 'TR1', stage: 'overseer window', reserveStage: 'narrow', partGb: 1 };
  const a = sr.trainStageGb(studio, 'unity', lock, full, { signal: s.fn, cfg: {}, trace });
  sr.trainStageGb(studio, 'unity', lock, full, { signal: s.fn, cfg: {}, trace });
  const b = sr.trainStageGb(studio, 'unity', { id: 'TR1', stage: 'land' }, full, { signal: s.fn, cfg: {}, trace });
  const ow = sr.trainStageGb(studio, 'unity', { id: 'TR1', stage: 'overseer window' }, full, { signal: s.fn, cfg: {}, trace });
  const off = sr.trainStageGb(studio, 'unity', lock, full, { signal: s.fn, cfg: { reserve: { perStage: false } }, trace });
  report('QW-H1216c: a narrowing marked on the lock holds its part (2 GB); unmarked stages (land, overseer window) and perStage false hold 27.8 GB',
    a === 2 && b === full && ow === full && off === full, JSON.stringify({ a, b, ow, off }));
  report('QW-H1216c: stage_reserve_gb { engine, train, stage, reserveGb, p90Gb, source } once per stage change',
    s.seen.length === 3 && s.seen[0].meta.stage === 'narrow' && s.seen[0].meta.source === 'measured' && s.seen[1].meta.stage === 'land'
      && s.seen[1].meta.reserveGb === full && s.seen[1].meta.train === 'TR1' && s.seen[2].meta.stage === 'overseer window', JSON.stringify(s.seen));
  const te = await imp(dir, 'train-extra.mjs');
  const got = [];
  const up = te.stageUpdate((x) => got.push(x));
  up({ reserveStage: 'narrow', partGb: 1 });
  up({ stage: 'land', now: 'the land run' });
  up({ stage: 'rules check', reserveStage: 'narrow' });
  report('QW-H1216c: a new train stage clears the narrowing marker (back to the full figure) unless it sets one itself',
    got[0].reserveStage === 'narrow' && got[1].reserveStage === null && got[1].partGb === null && got[2].reserveStage === 'narrow',
    JSON.stringify(got.map((x) => ({ r: x.reserveStage, p: x.partGb }))));
  const hb = await imp(dir, 'heavy-budget.mjs');
  const r2 = path.join(path.dirname(studio), 'qw-ram-locks');
  fs.mkdirSync(path.join(r2, '.studio', 'locks'), { recursive: true });
  fs.mkdirSync(path.join(r2, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(r2, 'studio', 'game.json'), JSON.stringify({ engines: { unity: {} } }));
  fs.writeFileSync(path.join(r2, '.studio', 'locks', 'unity-train.lock'), JSON.stringify({ engine: 'unity', id: 'TR2', pid: process.pid,
    at: Date.now(), ramGb: full, stage: 'overseer window', reserveStage: 'narrow' }));
  const er = hb.engineTrainReserve(r2, [], { env: {} });
  fs.writeFileSync(path.join(r2, '.studio', 'locks', 'unity-train.lock'), JSON.stringify({ engine: 'unity', id: 'TR2', pid: process.pid,
    at: Date.now(), ramGb: full, stage: 'overseer window' }));
  const erU = hb.engineTrainReserve(r2, [], { env: {} });
  report('QW-H1216c: an unmarked overseer window keeps the full land reserve (an editor may start right after it)', erU.gb === full, JSON.stringify(erU));
  fs.writeFileSync(path.join(r2, '.studio', 'locks', 'unity-train.lock'), JSON.stringify({ engine: 'unity', id: 'TR2', pid: process.pid,
    at: Date.now(), ramGb: full, stage: 'overseer window', reserveStage: 'narrow' }));
  fs.writeFileSync(path.join(r2, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { reserve: { perStage: false } } } }));
  const er0 = hb.engineTrainReserve(r2, [], { env: {} });
  report('QW-H1216c: the builders\' reserve (engineTrainReserve) during a marked narrowing is the narrow figure, not 27.8 GB; the kill-switch restores it',
    er.gb === 4 && er.gb < full && er0.gb === full, JSON.stringify({ er, er0 }));
}

function guardChecks({ report, sr, mh, fx, trace }) {
  const stage = { stage: 'play', reserveGb: sr.stageReserve({ stage: 'play', trace, fullGb: fx.reserve.fullLandGb }).reserveGb };
  const at28 = { availRamGb: Math.round((fx.guard.totalGb - fx.guard.usedGb) * 10) / 10, commitHeadroomGb: fx.guard.commitHeadroomGb };
  const g1 = mh.headroomGuard({ headroom: at28, stage, sessionGb: 0.6 });
  const g2 = mh.headroomGuard({ headroom: { ...at28, commitHeadroomGb: 40 }, stage, sessionGb: 0.6 });
  report('QW-guard: at the recorded 28 of 31.8 GB during a land run a new agent is refused (commit unknown, and with commit room too)',
    !g1.ok && !g2.ok && g2.reason === 'low_ram' && /3\.8 GB/.test(g2.why), JSON.stringify({ g1, g2 }));
  const f = fx.files.find((x) => x.name.includes('play-full')).text.split('\n').find((l) => l.startsWith(String(fx.expect.admitRowT))).split(',');
  const real = { availRamGb: Number(f[1]), commitHeadroomGb: Number(f[3]) - Number(f[2]) };
  const ok = mh.headroomGuard({ headroom: real, stage, sessionGb: 0.6 });
  report('QW-guard: with real headroom (a recorded row: 18.3 GB free, 50.1 GB commit) the agent may start',
    ok.ok && ok.reason === 'fits', JSON.stringify({ real, ok }));
  report('QW-guard: no land run live: the guard does not hold anyone', mh.headroomGuard({ headroom: {}, stage: null }).ok, '');
  const s = sig();
  const st = {};
  for (const h of [at28, at28, { ...at28, commitHeadroomGb: 40 }]) sr.guardLaunch({ headroom: h, stage, sessionGb: 0.6, state: st, deps: { signal: s.fn } });
  report('QW-guard: headroom_guard { ok, why, availGb, commitGb, stage } once per reason change',
    s.seen.length === 2 && s.seen[0].meta.why === 'unknown_commit' && s.seen[1].meta.why === 'low_ram'
      && s.seen[1].meta.stage === 'play' && s.seen[0].meta.availGb === 3.8, JSON.stringify(s.seen));
}

async function gateChecks({ dir, report, ga, fx, trace, studio, tmpRoot }) {
  const g1dir = path.join(tmpRoot, 'gate-1');
  const g2dir = path.join(tmpRoot, 'gate-2');
  for (const d of [g1dir, g2dir]) fs.mkdirSync(path.join(d, 'Library'), { recursive: true });
  const cfg = { land: 'land {branch}', cwd: g1dir, gateWorktree: g1dir, cacheDir: 'Library', gates: [{ land: 'land2 {branch}', cwd: g2dir, gateWorktree: g2dir }] };
  const peak = fx.files[0].text.split('\n').find((l) => l.startsWith(String(fx.expect.peakRowT))).split(',');
  const low = { availRamGb: Number(peak[1]), commitHeadroomGb: Number(peak[3]) - Number(peak[2]) };
  const s = sig();
  const run = (headroom, extra = {}) => ga.gate2Now(studio, 'unity', { deps: { cfg, headroom, trace, signal: s.fn, ...extra } });
  const a = run(low);
  report('QW-N10: under low RAM (a recorded row: 6.4 GB free beside a land run) gate 2 stays idle and logs gate2_idle_reason',
    !a.admit && a.reason === 'low_ram' && s.seen[0]?.name === 'gate2_idle_reason' && s.seen[0].meta.neededGb === 15.6
      && s.seen[0].meta.freeRamGb === 6.4 && s.seen[0].meta.engine === 'unity', JSON.stringify({ a, seen: s.seen }));
  const b = run({ availRamGb: 30, commitHeadroomGb: 5 });
  const c = run({ availRamGb: null, commitHeadroomGb: 30, missing: ['availRamGb'] });
  const d = run({ availRamGb: 30, commitHeadroomGb: null });
  report('QW-N10: under low commit, unknown RAM and unknown commit gate 2 stays idle, each reason logged once',
    b.reason === 'low_commit' && c.reason === 'unknown_ram' && d.reason === 'unknown_commit' && !b.admit && !c.admit && !d.admit
      && s.seen.map((x) => x.meta.reason).join() === 'low_ram,low_commit,unknown_ram,unknown_commit', JSON.stringify(s.seen.map((x) => x.meta)));
  run({ availRamGb: 30, commitHeadroomGb: null });
  report('QW-N10: the same reason twice is logged once', s.seen.length === 4, String(s.seen.length));
  const ok = run({ availRamGb: 16, commitHeadroomGb: 16 });
  const dflt = ga.gate2Admit({ headroom: { availRamGb: 13.9, commitHeadroomGb: 30 }, cfg, trace: null });
  report('QW-N10: admitted only when both cover the second editor (measured p90 11.55 + 4 GB floor); the unmeasured default is 10 + 4',
    ok.admit && ok.reason === 'admitted' && !dflt.admit && dflt.neededGb === 14, JSON.stringify({ ok, dflt }));
  const re = ga.gate2Recheck(studio, 'unity', { deps: { cfg, trace, signal: s.fn, recheck: low } });
  const eg = await imp(dir, 'engine-gates.mjs');
  const child = await eg.runGateChild({ root: studio, engine: 'unity', gate: 2, args: [], env: {}, admit: () => re });
  report('QW-N10: the read right before the second editor starts can still refuse, and then no process starts',
    !re.admit && re.reason === 'low_ram' && child.status === 'not-run' && child.idle === 'low_ram', JSON.stringify({ re, child }));
  const pu = eg.parallelUse({ state: { on: true }, cfg, probeOk: true, admit: { slots: 2, freeGb: 40, needGb: 16 }, gate2: re, env: {} });
  const pu0 = eg.parallelUse({ state: { on: true }, cfg, probeOk: true, admit: { slots: 2, freeGb: 40, needGb: 16 }, env: {} });
  report('QW-N10: the train\'s two-gate decision refuses with gate 2 idle and is unchanged without it', !pu.ok && /gate 2 idle \(low_ram\)/.test(pu.why) && pu0.ok,
    JSON.stringify({ pu, pu0 }));
  const caches = ga.gateCaches(cfg);
  const shared = ga.gate2Admit({ headroom: { availRamGb: 40, commitHeadroomGb: 40 }, cfg: { ...cfg, gates: [{ ...cfg.gates[0], cwd: g1dir, gateWorktree: path.join(g1dir, 'sub') }] }, trace });
  report('QW-N10: the two gates\' cache folders differ; a gate 2 nested in gate 1\'s folder is refused',
    caches.length === 2 && caches[0].cache !== caches[1].cache && caches[1].cache === path.join(g2dir, 'Library') && shared.reason === 'shared_cache',
    JSON.stringify({ caches, shared }));
  const wc = await imp(dir, 'worktree-cache.mjs');
  const wcfg = { sharedPaths: ['Library'], pruneGlobs: ['Library'], activeLockFile: 'owner.pid' };
  const orphans = await wc.orphanCaches({ root: studio, cfg: wcfg, worktrees: [g1dir, g2dir], deps: { gates: [g2dir], alive: () => false } });
  const seeded = wc.seedWorktreeCache({ root: studio, worktree: g2dir, cfg: wcfg, deps: { gates: [g2dir] } });
  report('QW-N10: gate 2\'s cache is never pruned as an orphan nor seeded from another copy',
    orphans.length === 1 && orphans[0].worktree === g1dir && seeded.linked.length === 0 && /own cache/.test(seeded.skipped[0]?.why || ''),
    JSON.stringify({ orphans, seeded }));
  const pick = ga.gate2Pick([{ kind: 'train', lanes: 1, id: 't' }, { kind: 'media', id: 'm' }, { kind: 'post-land', id: 'p' }], { runningLanes: 2 });
  const pick2 = ga.gate2Pick([{ kind: 'train', lanes: 8, id: 'big' }, { kind: 'media', id: 'm' }], { runningLanes: 2 });
  report('QW-N10: use order: a post-land check, then a media build, then two small trains', pick?.id === 'p' && pick2?.id === 'm', JSON.stringify({ pick, pick2 }));
  const sl = await imp(dir, 'slot2.mjs');
  const unset = sl.pipelineCfg(studio, {});
  const set = sl.pipelineCfg(studio, { suspendCmd: ['x', '{pid}'], resumeCmd: ['y', '{pid}'] });
  const same = ga.gate2Admit({ headroom: low, cfg: { ...cfg, pipeline: { suspendCmd: ['x'] } }, trace }).reason === a.reason;
  report('QW-N10: the owner-held suspend lane is untouched: unset stays null, set is read as set, gate 2 does not depend on it',
    unset.suspendCmd === null && set.suspendCmd.join() === 'x,{pid}' && same, JSON.stringify({ unset: unset.suspendCmd, set: set.suspendCmd }));
  const f0 = ga.gate2For(studio, 'unity', { land: 'x' }, {});
  const fOff = ga.gate2For(studio, 'unity', cfg, { STUDIO_MACHINE_SCAN: 'off' });
  const fOff2 = ga.gate2For(studio, 'unity', { ...cfg, gate2: false }, { STUDIO_MACHINE_SCAN: 'off' });
  const fOn = ga.gate2For(studio, 'unity', cfg, {}, { deps: { headroom: low, trace, signal: () => null } });
  report('QW-N10: the callers\' form: no second gate or no machine scan asks nothing (null); gate2 false refuses; else the admission',
    f0 === null && fOff === null && fOff2?.reason === 'off' && fOn?.reason === 'low_ram', JSON.stringify({ f0, fOff, fOff2, fOn }));
  const off = ga.gate2Admit({ headroom: { availRamGb: 40, commitHeadroomGb: 40 }, cfg: { ...cfg, gate2: false }, trace });
  report('QW-N10: engines.<x>.gate2 false keeps gate 2 idle (off)', !off.admit && off.reason === 'off', JSON.stringify(off));
}

async function platformChecks({ dir, report, mh, ga, trace, studio }) {
  const stage = { stage: 'narrow', reserveGb: 4 };
  const noCommit = { availRamGb: 20, commitHeadroomGb: null };
  const w = mh.headroomGuard({ headroom: noCommit, stage, platform: 'win32' });
  const gw = ga.gate2Admit({ headroom: { availRamGb: 40, commitHeadroomGb: null }, cfg: {}, trace, platform: 'win32' });
  const cw = mh.memoryCovers({ headroom: noCommit, needGb: 5, platform: 'win32' });
  report('QW-platform: on win32 an unknown commit figure is "no" (guard, gate 2, the shared rule)',
    !w.ok && w.reason === 'unknown_commit' && cw.reason === 'unknown_commit' && (gw.reason === 'unknown_commit' || gw.reason === 'no_gate'),
    JSON.stringify({ w, cw, gw }));
  const g1 = path.join(path.dirname(studio), 'p-gate-1');
  const g2 = path.join(path.dirname(studio), 'p-gate-2');
  const cfg = { land: 'l', cwd: g1, gateWorktree: g1, gates: [{ land: 'l2', cwd: g2, gateWorktree: g2 }] };
  const l = mh.headroomGuard({ headroom: noCommit, stage, platform: 'linux' });
  const lLow = mh.headroomGuard({ headroom: { availRamGb: 3, commitHeadroomGb: null }, stage, platform: 'linux' });
  const lNoRam = mh.headroomGuard({ headroom: { availRamGb: null, commitHeadroomGb: 50 }, stage, platform: 'linux' });
  const gl = ga.gate2Admit({ headroom: { availRamGb: 40, commitHeadroomGb: null }, cfg, trace, platform: 'linux' });
  const gwin = ga.gate2Admit({ headroom: { availRamGb: 40, commitHeadroomGb: null }, cfg, trace, platform: 'win32' });
  report('QW-platform: on linux an unknown commit figure is not applicable: measured RAM decides; unknown RAM still refuses',
    l.ok && lLow.reason === 'low_ram' && lNoRam.reason === 'unknown_ram' && gl.admit && gwin.reason === 'unknown_commit',
    JSON.stringify({ l, lLow, lNoRam, gl, gwin }));
  const live = JSON.stringify({ freeGb: 20, commitUsedGb: 10, commitLimitGb: 50 });
  const hl = mh.machineHeadroom({ probe: (o) => mh.defaultProbe({ ...o, platform: 'linux' }), env: { STUDIO_TEST_LIVE_MEM: live } });
  const hw = mh.machineHeadroom({ probe: (o) => mh.defaultProbe({ ...o, platform: 'win32' }), env: { STUDIO_TEST_LIVE_MEM: live } });
  const jq = await import(pathToFileURL(path.join(dir, 'harness', 'job-queue.mjs')).href);
  const job = { id: 'j1', kind: 'media', after: [], needGb: 6, state: 'queued' };
  const jl = jq.waitWhy(studio, job, [job], { env: {}, probe: () => ({ availGb: 30, commitApplies: false }) });
  const jw = jq.waitWhy(studio, job, [job], { env: {}, probe: () => ({ availGb: 30 }) });
  report('QW-platform: the real probe marks commit as a measure on win32 only; the job queue follows the same rule',
    hl.commitApplies === false && mh.memoryCovers({ headroom: hl, needGb: 10 }).ok && hw.commitApplies === true && hw.commitHeadroomGb === 40
      && jl === '' && /MISSING TELEMETRY: commitHeadroomGb unknown/.test(jw), JSON.stringify({ hl, hw, jl, jw }));
}
