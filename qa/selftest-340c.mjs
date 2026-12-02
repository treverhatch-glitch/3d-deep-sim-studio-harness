/**
 * qa/selftest-340c.mjs — 3.40 (c): the overlap scheduler judges a pair only among runs of one scope, on medians, past a
 * floor (c1-c5); a land run's hold for other heavy work follows the p90 of what its kind measured (c6-c9).
 * In-process, on stand-in roots with seeded engine-ram.json and sample files; the machine is pinned.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of, pinnedMachine } from './kit.mjs';

export async function selftest340C({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340c-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const RC = await imp('run-cost.mjs');
  const HJ = await imp('heavy-jobs.mjs');
  const { ramFile } = await imp('engine-ram.mjs');
  let n = 0;
  const mkRoot = () => { const r = path.join(T, `r${++n}`); fs.mkdirSync(path.join(r, '.studio'), { recursive: true }); fs.mkdirSync(path.join(r, 'studio'), { recursive: true }); return r; };
  const now = Date.now();
  const rec = (kind, scope, minutes, w) => ({ id: `${kind}-${scope}-${minutes}-${++n}`, at: now - 3 * 3600000 - n, gb: 5, cpu: 5, minutes, when: 'middle', code: 0, ...(scope ? { scope } : {}), ...(w ? { with: [w] } : {}) });
  const seed = (root, kinds, pairs = {}) => fs.writeFileSync(ramFile(root), JSON.stringify({ unity: { kinds, pairs } }));
  // One ended sampled run of `kind` lasting `min` minutes, beside a run of `other` (the pair folding sees them overlap).
  const sampled = (root, kind, other, min) => {
    const d = path.join(root, '.studio', 'engine', 'unity-samples');
    fs.mkdirSync(d, { recursive: true });
    const end = now - 1000;
    const file = (k, pid, from) => fs.writeFileSync(path.join(d, `${pid}-${k.replace(/\W+/g, '_')}.csv`), `# ${JSON.stringify({ at: from, pid, kind: k, engine: 'unity', scope: 'whole' })}\nt,a\n${from + 1000},1,1,1,1,1,1,1\n# end ${JSON.stringify({ at: end, code: 0 })}\n`);
    file(kind, 900001, end - min * 60000);
    file(other, 900002, end - min * 60000 - 60000);
  };
  const fold = (root) => { const ev = []; const e = RC.foldRuns(root, 'unity', { now, emit: (x) => ev.push(x) }); return { e, ev }; };
  const K = 'land no-rules play-full';
  const J = (x) => JSON.stringify(x).slice(0, 1500);

  // c1: three by-name runs of 0.7 min alone and whole runs of 72 min beside: different scopes, no ban.
  const r1 = mkRoot();
  seed(r1, { [K]: [...[0.7, 0.7, 0.7].map((m) => rec(K, 'named', m)), rec(K, 'whole', 72, 'rules x'), rec(K, 'whole', 72, 'rules x')] });
  sampled(r1, K, 'rules x', 72);
  const f1 = fold(r1);
  await guard('3.40 (c1) three by-name runs of 0.7 min alone and whole runs of 72 min beside are never compared: no pair is stopped (fails before: "10785% slower" banned it)', () => [!Object.keys(f1.e.pairs).length && !f1.ev.some((x) => x.type === 'machine.overlap_stopped'), J(f1.e.pairs)]);

  // c2: two short kinds are never judged, however they compare.
  const r2 = mkRoot();
  seed(r2, { compile: [...[0.4, 0.4, 0.4].map((m) => rec('compile', 'whole', m)), rec('compile', 'whole', 0.9, 'compile'), rec('compile', 'whole', 0.9, 'compile')] });
  sampled(r2, 'compile', 'compile', 0.9);
  const f2 = fold(r2);
  await guard('3.40 (c2) compile at 0.9 min beside compile against 0.4 min alone is under machine.pairMinMin (2): not judged (fails before: "100% slower" banned it)', () => [!Object.keys(f2.e.pairs).length, J(f2.e.pairs)]);

  // c3: a real slowdown among runs of one scope is still stopped, with the event and the medians in it.
  const r3 = mkRoot();
  seed(r3, { [K]: [...[20, 20, 20].map((m) => rec(K, 'whole', m)), rec(K, 'whole', 30, 'rules x'), rec(K, 'whole', 30, 'rules x')] });
  sampled(r3, K, 'rules x', 30);
  const f3 = fold(r3);
  const p3 = Object.values(f3.e.pairs)[0];
  await guard('3.40 (c3) medians of 30 min beside and 20 min alone (3 runs each, one scope) still stop the pair: one machine.overlap_stopped naming the medians', () => [Object.keys(f3.e.pairs).length === 1 && p3.v === 2 && /median of 30 min/.test(p3.why) && f3.ev.filter((x) => x.type === 'machine.overlap_stopped').length === 1, J({ p3, ev: f3.ev.map((x) => x.type) })]);

  // c4: one outlier does not stop a pair (the median).
  const r4 = mkRoot();
  seed(r4, { [K]: [...[20, 20, 20].map((m) => rec(K, 'whole', m)), rec(K, 'whole', 20, 'rules x'), rec(K, 'whole', 21, 'rules x')] });
  sampled(r4, K, 'rules x', 100);
  const f4 = fold(r4);
  await guard('3.40 (c4) beside runs of 20, 21 and one outlier of 100 min against 20 min alone: the median is 21, no pair is stopped (fails before: the mean of 47 stopped it)', () => [!Object.keys(f4.e.pairs).length, J(f4.e.pairs)]);

  // c5: pairs stopped under the old rule start again once, with one event for all of them.
  const r5 = mkRoot();
  seed(r5, {}, { 'a + b': { stoppedAt: now, why: 'old' }, 'c + d': { stoppedAt: now, why: 'old' }, 'e + f': { stoppedAt: now, why: 'new', v: 2 } });
  const f5 = fold(r5);
  const f5b = fold(r5);
  const re = f5.ev.filter((x) => x.type === 'machine.overlap_restarted');
  await guard('3.40 (c5) two pairs stopped under the old rule are started again once, with ONE machine.overlap_restarted event (count 2); the pair stopped under the new rule stays and a second read adds no event', () => [re.length === 1 && re[0].meta.count === 2 && Object.keys(f5.e.pairs).join() === 'e + f' && !f5b.ev.length, J({ ev: f5.ev, pairs: f5.e.pairs, again: f5b.ev })]);

  // C2: what a land holds for others.
  const profile = { ram: { totalGb: 31.8 } };
  const env = { ...process.env, ...pinnedMachine(), STUDIO_UNITY_MIN_FREE_GB: '8' };
  const gbRuns = (list) => list.map((gb) => ({ ...rec(K, 'whole', 30), gb }));
  const hold = (gbs) => { const r = mkRoot(); seed(r, { [K]: gbRuns(gbs) }); return { r, h: HJ.engineHold('unity', { root: r, env, kind: K, profile }) }; };
  const twelve = [...Array(10).fill(12), 15.5, 15.5];
  const c6 = hold(twelve);
  // the train-first check of another heavy job: a train runs, 20 GB free, a 6 GB job would leave 14 (under 15.5, over 8)
  const r6 = c6.r;
  fs.writeFileSync(path.join(r6, 'studio', 'game.json'), JSON.stringify({ engines: { unity: {} } }));
  fs.mkdirSync(path.join(r6, '.studio', 'train'), { recursive: true });
  fs.writeFileSync(path.join(r6, '.studio', 'train', 'unity-queue.json'), JSON.stringify([{ task: 't1', branch: 'b' }]));
  const sh = HJ.studioHold(r6, { kind: 'job', ramGb: 6, whileLand: 'run' }, { env: { ...env, STUDIO_TEST_FREEMEM_MB: '20000' }, profile });
  await guard('3.40 (c6) a kind with 12 samples whose p90 is 15.5: the engine hold is 15.5 GB (the message says "15.5 GB measured, p90 of 12 runs") and another heavy job that would leave 14 GB is held (fails before: 8)', () => [c6.h.gb === 15.5 && c6.h.measured && /15\.5 GB measured, p90 of 12 runs/.test(c6.h.from) && sh?.area === 'train' && /15\.5 GB measured/.test(sh.why), J({ h: c6.h, sh })]);
  const c7 = hold([12, 12, 15.5]);
  await guard('3.40 (c7) a kind with 3 samples keeps the configured floor (8 GB), not measured', () => [c7.h.gb === 8 && !c7.h.measured, J(c7.h)]);
  const c8 = hold([...Array(10).fill(29), 40, 40]);
  await guard('3.40 (c8) a p90 above the machine RAM less the reserve (31.8 - 4 = 27.8 GB) is capped there, and the message says so', () => [c8.h.gb === 27.8 && /capped/.test(c8.h.from), J(c8.h)]);
  const c9 = HJ.engineHold('unity', { root: c6.r, env: { ...env, STUDIO_UNITY_MIN_FREE_GB: '8' }, kind: K, profile });
  const ET = await imp('engine-tracks.mjs');
  const own = ET.engineFloor('unity', { root: c6.r, env, kind: K });
  await guard('3.40 (c9) the land command\'s own wait (engineFloor, which the land heavy floor uses) stays 8 GB while the hold is 15.5', () => [own.gb === 8 && c9.gb === 15.5, J({ own, c9 })]);
}
