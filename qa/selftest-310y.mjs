/**
 * qa/selftest-310y.mjs — 3.10 (y): the pure parts of the train bench (scripts/bench-train.mjs). The seeded arrivals are the
 * same for a seed and keep the profile's gaps and folders; the report's numbers from a fixed event list (two trains,
 * one red); the kept shards read from a train's log; the side-by-side table's difference column. The bench's runs
 * themselves (a studio, real trains) are not run here: docs/BENCH.md.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest310Y({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const load = async () => import(pathToFileURL(path.join(dir, 'scripts', 'bench-train.mjs')).href);
  const busy = JSON.parse(fs.readFileSync(path.join(dir, 'qa', 'bench', 'busy-day.json'), 'utf8'));

  await guard('3.10 (y1) the bench\'s arrivals are the same for a seed, differ for another, keep the profile\'s 15 to 60 minute gaps and put each lane in its class\'s folders (fails before this fix: there was no bench, so no arrival list)', async () => {
    const { arrivals } = await load();
    const a = arrivals(busy, { seed: 7 }); const b = arrivals(busy, { seed: 7 }); const c = arrivals(busy, { seed: 8 });
    const gaps = a.map((l, i) => l.at - (i ? a[i - 1].at : 0));
    const inClass = a.every((l) => busy.classes.find((k) => k.name === l.cls)?.paths.includes(l.folder));
    return [JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) !== JSON.stringify(c) && gaps.every((g) => g >= 14.9 && g <= 60.1) && a.length >= 30 && a.length <= 70 && inClass && a.at(-1).at <= 24 * 60,
      JSON.stringify({ n: a.length, gaps: gaps.slice(0, 5), inClass, last: a.at(-1) })];
  });

  // Two trains at 1000 ms per simulated minute: A lands T-1 and T-2; B hands T-3 back and lands T-4.
  const s = (sec) => new Date(sec * 1000).toISOString();
  const e = (type, sec, extra = {}) => ({ type: `task.train.x.${type}`, ts: s(sec), ...extra });
  const events = [
    e('queued', 0, { task: 'T-1' }), e('queued', 10, { task: 'T-2' }), e('start', 15), e('queued', 20, { task: 'T-3' }), e('queued', 30, { task: 'T-4' }),
    e('landed', 75, { meta: { lanes: ['T-1', 'T-2'] } }), e('done', 80, { meta: { landed: ['T-1', 'T-2'], dropped: [] } }),
    e('start', 90), e('dropped', 120, { task: 'T-3' }), e('landed', 150, { meta: { lanes: ['T-4'] } }), e('done', 160, { meta: { landed: ['T-4'], dropped: ['T-3'] } }),
    { type: 'task.train.y.done', ts: s(170), meta: { landed: ['T-9'] } },
  ];
  const runs = [{ kind: 'rules', start: 20000, end: 70000 }, { kind: 'land', start: 95000, end: 145000 }, { kind: 'rules', start: 100000, end: 140000 }];

  await guard('3.10 (y2) the bench report from a fixed event list: 2 trains of 2 lanes, 3 landed, 1 handed back, the waits (median 75, worst 120 min), green 65 and red 70 min, 27 landed a day, overhead 17.5 s a train (fails before this fix: there was no bench, nothing measured the train as a whole)', async () => {
    const { summarize } = await load();
    const r = summarize({ events, runs, kept: 4, engine: 'x', scale: 1000, t0: 0, t1: 160000, version: '9.9.9' });
    const want = { version: '9.9.9', trains: 2, lanesPerTrain: [2, 2], lanesAvg: 2, landed: 3, handedBack: 1, stillQueued: 0, landedPerDay: 27, greenTrainMin: 65, redTrainMin: 70,
      waitMedianMin: 75, waitWorstMin: 120, shardsRun: 2, shardsKept: 4, simMin: 160, realSec: 160, overheadSecPerTrain: 17.5 };
    return [JSON.stringify(r) === JSON.stringify(want), JSON.stringify(r)];
  });

  await guard('3.10 (y3) the kept shards are read from the train\'s log: kept shard lines, kept parts of a check again and greens from the check ahead (fails before this fix: there was no bench)', async () => {
    const { keptIn } = await load();
    const log = '[engine-rules] x: rules shard Fees. pass kept for 1234567890 (this tree): not run again\n[engine-rules] x: rules shard Rest. pass kept for 1234567890 (this tree): not run again\n'
      + '[unity-train] t: land run, part 1 of 2: checked again on its tree: 2 of 3 parts kept, 1 re-run (0.6 min): green\n[unity-train] t: rules check: green (1 run(s), 42 s); 3 shard green(s) came from the check ahead of train u\n';
    return [keptIn(log) === 7 && keptIn('') === 0, String(keptIn(log))];
  });

  await guard('3.10 (y4) two results print side by side with the second minus the first (fails before this fix: there was no bench)', async () => {
    const { table } = await load();
    const t = table([{ version: '2.99.0', landed: 24, lanesPerTrain: [1, 2] }, { version: '3.0.0', landed: 31, lanesPerTrain: [3] }]);
    const row = t.split('\n').find((l) => l.startsWith('landed  ') || l.startsWith('landed '));
    return [/24\s+31\s+\+7$/.test(row || '') && /2\.99\.0\s+3\.0\.0/.test(t) && /1 2\s+3/.test(t), t];
  });

  // 3.20 (b): the breakdown by step and the scenarios, from the stand-ins themselves (small scale, seconds).
  await guard('3.20 (b1) the breakdown gives each train\'s minutes by step (first check, re-check after a drop, narrowing, compile, land full and by name, harness) and they sum to the train\'s time within a minute (fails before this change: the report had no steps)', async () => {
    const { breakdown, STEPS } = await load();
    const ev = [e('start', 0), e('done', 100, { meta: { landed: ['T-1', 'T-2'], dropped: ['T-3'] } })];
    const r = (kind, a, b, lanes, extra = {}) => ({ kind, start: a * 1000, end: b * 1000, lanes, ...extra });
    const runs = [r('rules', 1, 11, [1, 2, 3]), r('rules', 5, 15, [1, 2, 3]), r('rules', 16, 20, [3], { names: true }), r('compile', 20, 25, [1, 2, 3]), r('land', 26, 50, [1, 2, 3]),
      r('byname', 51, 55, [1, 2, 3], { names: true }), r('rules', 56, 66, [1, 2]), r('land', 67, 90, [1, 2])];
    const b = breakdown({ events: ev, runs, engine: 'x', scale: 1000, laneOf: { 'T-1': 1, 'T-2': 2, 'T-3': 3 } });
    const t = b.trainSteps[0];
    const sum = [...STEPS, 'harness'].reduce((x, k) => x + t[k], 0);
    return [Math.abs(sum - t.min) < 1 && t.rulesFirst === 14 && t.rulesNarrow === 4 && t.rulesRecheck === 10 && t.compile === 5 && t.landFull === 47 && t.landByName === 4 && b.landRunsByName === 1 && b.landRunsFull === 2, JSON.stringify(t)];
  });

  const bench = await load();
  const T = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), 'bench-standin-'));
  const R = path.join(T, 'engine');
  const cfgFile = path.join(T, 'bench.json');
  const base = { scale: 1, seed: 3, minutes: { shards: { 'Rest.': [0, 0] }, compile: [0, 0], land: [0, 0] }, runs: path.join(T, 'runs.jsonl'), pids: path.join(T, 'pids.txt'), clock: path.join(T, 'clock.json'), draws: path.join(T, 'draws.txt') };
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: R, encoding: 'utf8', windowsHide: true });
  fs.mkdirSync(R, { recursive: true }); git('init', '-q', '-b', 'main');
  bench.writeStandIns(R, cfgFile);
  const lane = (n, extra = '') => { fs.mkdirSync(path.join(R, 'Game'), { recursive: true }); fs.writeFileSync(path.join(R, 'Game', `lane-${n}.txt`), `lane ${n}\n${extra}`); };
  const sh = (script, args, scen, env = {}) => {
    fs.writeFileSync(cfgFile, JSON.stringify({ ...base, scen }));
    const clean = { ...process.env }; for (const k of Object.keys(clean)) if (/^STUDIO_/.test(k)) delete clean[k];
    const r = spawnSync(process.execPath, [path.join(R, 'tools', script), ...args], { cwd: R, env: { ...clean, ...env }, encoding: 'utf8', windowsHide: true });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const land = (scen, env) => sh('land.mjs', [R, 'main'], scen, env);
  lane(1); lane(2, 'BENCH-CLASH 1\n'); git('add', '-A'); git('commit', '-qm', 'lanes');

  await guard('3.20 (b2) targetRedAt: the target is red on its own test in every land run from that hour until targetFixedAt, also by name on the target alone; a quarantine list leaves it out and the stand-in says so (fails before this change: a land run was red only for a red lane)', async () => {
    fs.writeFileSync(base.clock, JSON.stringify({ t0: Date.now() }));
    const on = { targetRedAt: 0 }; const off = { targetRedAt: 0, targetFixedAt: 0 };
    const a = land(on, {}); const n = land(on, { STUDIO_LAND_PROBE: '1', STUDIO_LAND_RETRY: '1', STUDIO_LAND_RETRY_TESTS: 'Target.broken' });
    const q = land(on, { STUDIO_QUARANTINE: 'Target.broken' }); const f = land(off, {});
    return [a.status === 1 && /Failed Target\.broken \[/.test(a.out) && n.status === 1 && /\[land-probe\] honoured/.test(n.out) && q.status === 0 && /\[quarantine\] honoured/.test(q.out) && f.status === 0, `${a.status}/${n.status}/${q.status}/${f.status} ${n.out.slice(-120)}`];
  });

  await guard('3.20 (b3) timeoutFlake: a full land run and a rules check fail the test by a time-limit message the default patterns read, a run by name passes it (fails before this change: no run failed by a time limit)', async () => {
    const scen = { timeoutFlake: { test: 'Flaky.timing', rate: 1 } };
    const a = land(scen, {}); const n = land(scen, { STUDIO_LAND_PROBE: '1', STUDIO_LAND_RETRY_TESTS: 'Flaky.timing' });
    const ru = sh('rules.mjs', ['Rest.'], scen); const rn = sh('rules.mjs', ['Flaky.timing'], scen);
    const { engineTimeouts } = await import(pathToFileURL(path.join(dir, 'harness', 'timeout-rerun.mjs')).href);
    const seen = engineTimeouts(a.out, ['Flaky.timing']).length === 1 && engineTimeouts(ru.out, ['Flaky.timing']).length === 1;
    return [a.status === 1 && n.status === 0 && ru.status === 1 && rn.status === 0 && seen, `${a.status}/${n.status}/${ru.status}/${rn.status} ${seen}`];
  });

  await guard('3.20 (b4) clashPairs: the compile of a tree with both lanes of a pair fails and names the later lane\'s file, also at the queue door; one lane alone and the done-time check pass (fails before this change: the door compile passed at once)', async () => {
    lane(1, 'BENCH-CLASH 1\n');
    const both = sh('quick.mjs', [], {}, { STUDIO_ENGINE_REPO: R });
    const only = land({}, { STUDIO_LAND_ONLY: 'compile' });
    const doorDir = path.join(T, 'compile-queue-T-9-abc'); fs.mkdirSync(doorDir, { recursive: true });
    fs.mkdirSync(path.join(doorDir, 'Game'), { recursive: true }); fs.writeFileSync(path.join(doorDir, 'Game', 'lane-1.txt'), 'lane 1\nBENCH-CLASH 1\n'); fs.writeFileSync(path.join(doorDir, 'Game', 'lane-2.txt'), 'lane 2\nBENCH-CLASH 1\n');
    const door = spawnSync(process.execPath, [path.join(R, 'tools', 'quick.mjs')], { cwd: doorDir, env: { ...process.env, STUDIO_ENGINE_REPO: R }, encoding: 'utf8', windowsHide: true });
    fs.rmSync(path.join(doorDir, 'Game', 'lane-2.txt'));
    const solo = spawnSync(process.execPath, [path.join(R, 'tools', 'quick.mjs')], { cwd: doorDir, env: { ...process.env, STUDIO_ENGINE_REPO: R }, encoding: 'utf8', windowsHide: true });
    const own = sh('quick.mjs', [], {});
    const { arrivals } = bench;
    const pairs = arrivals({ ...busy, clashPairs: 3 }, { seed: 2 }).filter((l) => l.clash);
    return [both.status === 1 && /Game\/lane-2\.txt\(3,1\): error CS/.test(both.out) && only.status === 1 && door.status === 1 && solo.status === 0 && own.status === 0 && pairs.length === 6 && pairs.every((l, i) => !i || i % 2 === 0 || l.clash === pairs[i - 1].clash), `${both.status}/${only.status}/${door.status}/${solo.status}/${own.status} ${pairs.length}`];
  });
  fs.rmSync(T, { recursive: true, force: true });
}
