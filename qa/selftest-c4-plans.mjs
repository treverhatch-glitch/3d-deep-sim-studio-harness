// qa/selftest-c4-plans.mjs: checks harness/test-recycle.mjs and harness/lane-groups.mjs directly (the C4 plans).
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftestC4Plans({ dir, report }) {
  const rec = await import(pathToFileURL(path.join(dir, 'harness', 'test-recycle.mjs')).href);
  const grp = await import(pathToFileURL(path.join(dir, 'harness', 'lane-groups.mjs')).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const check = (name, fn) => {
    try {
      const [ok, detail] = fn();
      report(name, !!ok, detail ?? '');
    } catch (e) {
      report(name, false, e?.stack || String(e));
    }
  };
  const names = (n, p) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
  const allKept = (run, gs) => same(Object.keys(run.results), gs) && gs.every((g) => run.results[g] === 'kept');

  // ---- recycle ----
  const g9 = names(9, 'g');
  check('C4 recycle: a trace creeping 1.5 GB per group from 6 GB recycles once at the cap, keeping every result', () => {
    const run = rec.recycleRun({ groups: g9, rssAfter: (_, s) => 6 + 1.5 * (s - 1), k: 25, capGb: 14 });
    const ok = same(run.order, g9) && same(run.recycles, [{ after: 'g7', why: 'rss cap' }]) && allKept(run, g9);
    return [ok, JSON.stringify(run)];
  });

  const g10 = names(10, 'g');
  check('C4 recycle: RSS flat at 5 GB with K 4 recycles after groups 4 and 8 (k groups)', () => {
    const run = rec.recycleRun({ groups: g10, rssAfter: () => 5, k: 4, capGb: 14 });
    const want = [{ after: 'g4', why: 'k groups' }, { after: 'g8', why: 'k groups' }];
    return [same(run.recycles, want) && same(run.order, g10) && allKept(run, g10), JSON.stringify(run)];
  });

  check('C4 recycle: commit headroom 6 recycles with commit charge even when RSS is low', () => {
    const step = rec.recycleStep({ done: 3, sinceRecycle: 3, rssGb: 4, commitHeadroomGb: 6, k: 25, capGb: 14 });
    const run = rec.recycleRun({
      groups: ['a', 'b'],
      rssAfter: () => 4,
      commitAfter: (g) => (g === 'a' ? 6 : 20),
      k: 25,
      capGb: 14,
    });
    const ok = step.recycle === true && step.why === 'commit charge'
      && same(run.recycles, [{ after: 'a', why: 'commit charge' }]);
    return [ok, JSON.stringify({ step, run })];
  });

  check('C4 recycle: a missing RSS never trips the cap rule', () => {
    const a = rec.recycleStep({ done: 3, sinceRecycle: 3, rssGb: undefined, k: 25, capGb: 1 });
    const b = rec.recycleStep({ done: 3, sinceRecycle: 3, commitHeadroomGb: 20, k: 25, capGb: 1 });
    const run = rec.recycleRun({ groups: ['a', 'b', 'c'], rssAfter: () => undefined, k: 25, capGb: 1 });
    return [a.recycle === false && b.recycle === false && run.recycles.length === 0, JSON.stringify({ a, b, run })];
  });

  const creep8 = Array.from({ length: 8 }, (_, i) => ({ group: `g${i + 1}`, rssGb: 6 + 1.5 * i }));
  check('C4 recycle: defaults from a trace give from trace, cap min(0.6 total, base + 8) and K in 5..200', () => {
    const big = rec.recycleDefaults({ trace: creep8, totalRamGb: 64, headroom: { availRamGb: 40 } });
    const small = rec.recycleDefaults({ trace: creep8, totalRamGb: 16 });
    const ok = big.from === 'trace' && big.missing === false && big.capGb === 14
      && big.k >= 5 && big.k <= 200 && small.capGb === 9.6 && small.k >= 5 && small.k <= 200;
    return [ok, JSON.stringify({ big, small })];
  });

  check('C4 recycle: defaults without a trace give missing true and half the available RAM as the cap', () => {
    const a = rec.recycleDefaults({ trace: [], totalRamGb: 16, headroom: { availRamGb: 10 } });
    const b = rec.recycleDefaults({ totalRamGb: 16, headroom: { availRamGb: 10 } });
    const ok = a.missing === true && a.from === 'headroom' && a.capGb === 5 && b.missing === true && b.capGb === 5;
    return [ok, JSON.stringify({ a, b })];
  });

  check('C4 recycle: recycleHint returns the two runner settings as strings', () => {
    const h = rec.recycleHint({ k: 6, capGb: 14 });
    return [same(h, { recycle: { after: 6, rssGb: 14 } }), JSON.stringify(h)];
  });

  // ---- lane groups ----
  check('C4 groups: footprintOf takes the first matching entry, substitutes $1, skips an invalid regex, adds observed', () => {
    const map = [
      { match: '(', filter: 'never' },
      { match: '^game/(\\w+)/', filter: 'tests-$1' },
      { match: '^game/', filter: 'all' },
      { match: 'shared', filter: 'shared-a;shared-b' },
    ];
    const observed = { 'game/combat/': ['obs-1'], 'shared/': ['obs-2'] };
    const fp1 = grp.footprintOf({ files: ['game/combat/x.js', 'docs/readme.md'], map, observed });
    const fp2 = grp.footprintOf({ files: ['shared/core.js'], map, observed });
    const ok = same(fp1, ['*', 'obs-1', 'tests-combat']) && same(fp2, ['obs-2', 'shared-a', 'shared-b']);
    return [ok, JSON.stringify({ fp1, fp2 })];
  });

  const lanesABCD = [
    { task: 'A', footprint: ['x'] },
    { task: 'B', footprint: ['x', 'y'] },
    { task: 'C', footprint: ['y'] },
    { task: 'D', footprint: ['z'] },
  ];
  check('C4 groups: lanes A {x}, B {x,y}, C {y} form one group and D {z} another', () => {
    const g = grp.groupLanes({ lanes: lanesABCD });
    const abc = g.groups.find((x) => x.lanes.includes('A'));
    const ok = g.groups.length === 2 && same(abc.lanes, ['A', 'B', 'C']) && same(abc.tokens, ['x', 'y'])
      && same(g.groups.find((x) => x.lanes.includes('D')).lanes, ['D']);
    return [ok, JSON.stringify(g)];
  });

  check('C4 groups: a lane with * is alone even though it could overlap', () => {
    const g = grp.groupLanes({ lanes: [{ task: 'E', footprint: ['*', 'x'] }, { task: 'F', footprint: ['x'] }] });
    const e = g.groups.find((x) => x.lanes.includes('E'));
    return [g.groups.length === 2 && same(e.lanes, ['E']) && same(g.order, ['E', 'F']), JSON.stringify(g)];
  });

  const failLanes = [
    { task: 'big', footprint: ['b1'] },
    { task: 'big2', footprint: ['b1', 'b2'] },
    { task: 'solo', footprint: ['s'] },
    { task: 'unk', footprint: ['*'] },
    { task: 'hot', footprint: ['h'] },
  ];
  check('C4 groups: fail-first order puts risk, then unknown, then smaller, then queue order, and order is a permutation', () => {
    const g = grp.groupLanes({ lanes: failLanes, risk: { hot: 3 } });
    const ok = same(g.order, ['hot', 'unk', 'solo', 'big', 'big2'])
      && same([...g.order].sort(), failLanes.map((l) => l.task).sort());
    return [ok, JSON.stringify(g)];
  });

  const lanesABC = [
    { task: 'A', footprint: ['a'] },
    { task: 'B', footprint: ['b'] },
    { task: 'C', footprint: ['c'] },
  ];
  check('C4 groups: firstRedMinutes is 60 with the red lane last, and 20 once groupLanes puts it first', () => {
    const g0 = grp.groupLanes({ lanes: lanesABC });
    const r0 = grp.firstRedMinutes({ order: g0.order, redTasks: ['C'], minutesPerGroup: () => 20, groups: g0.groups });
    const g1 = grp.groupLanes({ lanes: lanesABC, risk: { C: 3 } });
    const r1 = grp.firstRedMinutes({ order: g1.order, redTasks: ['C'], minutesPerGroup: () => 20, groups: g1.groups });
    const none = grp.firstRedMinutes({ order: g0.order, redTasks: ['Q'], minutesPerGroup: () => 20, groups: g0.groups });
    return [r0.minutes === 60 && r1.minutes === 20 && none.minutes === null, JSON.stringify({ r0, r1, none })];
  });

  check('C4 groups: the same input twice, and object keys in another order, give the same groups and order', () => {
    const inA = {
      lanes: [
        { task: 'A', footprint: ['x', 'y'] },
        { task: 'B', footprint: ['y'] },
        { task: 'C', footprint: ['*'] },
        { task: 'D', footprint: ['z'] },
      ],
      risk: { D: 2, A: 0 },
    };
    const inB = {
      risk: { A: 0, D: 2 },
      lanes: [
        { footprint: ['y', 'x'], task: 'A' },
        { footprint: ['y'], task: 'B' },
        { footprint: ['*'], task: 'C' },
        { footprint: ['z'], task: 'D' },
      ],
    };
    const a1 = grp.groupLanes(inA);
    const a2 = grp.groupLanes(inA);
    const b = grp.groupLanes(inB);
    return [same(a1, a2) && same(a1, b), JSON.stringify({ a1, b })];
  });

  // footprintOwners: a suspicion for the alone-proof, only where the footprint is specific
  {
    const lanes = [{ task: 'L1', footprint: ['CargoTests', 'Smoke'] }, { task: 'L2', footprint: ['*'] }, { task: 'L3', footprint: ['Game.Ui.MenuTests'] }];
    const o = grp.footprintOwners({ tests: ['Game.Play.CargoTests.Loads(3)', 'Game.Ui.MenuTests.Opens', 'Game.Other.Nope.X'], lanes });
    const many = grp.footprintOwners({ tests: ['A.T.m'], lanes: ['a', 'b', 'c', 'd'].map((t) => ({ task: t, footprint: ['T'] })) });
    report('C4 groups: a failing test nobody owns is suspected of the lanes whose footprint holds its class; an unknown footprint and a test too many lanes touch name nobody',
      JSON.stringify(o) === JSON.stringify({ 'Game.Play.CargoTests.Loads(3)': ['L1'], 'Game.Ui.MenuTests.Opens': ['L3'] }) && Object.keys(many).length === 0, JSON.stringify({ o, many }));
  }

  return undefined;
}
