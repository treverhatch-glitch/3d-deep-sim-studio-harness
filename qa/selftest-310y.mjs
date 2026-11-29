/**
 * qa/selftest-310y.mjs — 3.10 (y): the pure parts of the train bench (scripts/bench-train.mjs). The seeded arrivals are the
 * same for a seed and keep the profile's gaps and folders; the report's numbers from a fixed event list (two trains,
 * one red); the kept shards read from a train's log; the side-by-side table's difference column. The bench's runs
 * themselves (a studio, real trains) are not run here: docs/BENCH.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest310Y({ dir, report }) {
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
}
