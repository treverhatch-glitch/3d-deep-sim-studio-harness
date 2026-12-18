/**
 * qa/selftest-qw-shaping.mjs: train shaping by priority (N5), a left-out lane held (H-1216d), a lone overlapping lane
 * held (LIB-008) and stale lanes merged with the target (U-1216a). Pure, except the stale-lane runner, which uses a
 * throwaway git repo under tmpRoot. The recorded queue is read from studio/handoff/replay/queue-075747.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const imp = (dir, f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true });

async function priority({ dir, report, root }) {
  const B = await imp(dir, 'batch-shape.mjs');
  const fx = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'handoff', 'replay', 'queue-075747.json'), 'utf8'));
  const now = Date.parse(fx.now);
  const select = (q, o = {}) => ({ lanes: q.slice(0, o.max > 0 ? o.max : q.length), total: q.length, held: [], why: 'plain' });
  const queued = fx.queue.map((task) => ({ task }));
  const queuedAt = Object.fromEntries(fx.queue.map((t) => [t, fx.facts[t].queuedAt]));
  const withAt = queued.map((e) => ({ ...e, at: queuedAt[e.task] }));
  const seen = [];
  const r = B.shapePick(select, withAt, { cfg: {}, opts: { max: fx.cap }, now, events: Object.entries(fx.facts).flatMap(([t, f]) => Array.from({ length: f.handBacks }, () => ({ type: 'task.train.unity.dropped', task: t }))),
    changedOf: () => ['x'], engine: 'unity', signal: (n, m) => seen.push([n, m]),
    rankOf: (t) => ({ priority: fx.facts[t].priority, unblocks: fx.facts[t].unblocks }) });
  const ids = (x) => x.lanes.map((l) => l.task);
  report('QW-N5: the recorded 075747 queue: the priority lane is in the pick', ids(r).includes(fx.expect.mustInclude), JSON.stringify(ids(r)));
  report('QW-N5: the lone lane does not ride first or alone', ids(r)[0] !== fx.expect.mustNotRideFirst && ids(r).length > 1, JSON.stringify(ids(r)));
  const off = B.shapePick(select, withAt, { cfg: { batchPriority: false }, opts: { max: fx.cap }, now, events: Object.entries(fx.facts).flatMap(([t, f]) => Array.from({ length: f.handBacks }, () => ({ type: 'task.train.unity.dropped', task: t }))),
    changedOf: () => ['x'], rankOf: (t) => ({ priority: fx.facts[t].priority, unblocks: fx.facts[t].unblocks }) });
  report('QW-N5: engines.<x>.batchPriority false gives the old pick (the lone lane alone)', JSON.stringify(ids(off)) === JSON.stringify(fx.expect.oldPick), JSON.stringify(ids(off)));
  const sg = seen.find(([n]) => n === 'priority_pick')?.[1];
  report('QW-N5: the priority_pick signal names the engine, the taken lanes and the deferred lone lane',
    sg?.engine === 'unity' && sg.taken.includes('T-1894') && sg.ridesAloneDeferred.join() === 'T-1925' && Boolean(sg.why), JSON.stringify(sg));
  const f = (x = {}) => ({ changed: ['a'], handBacks: 0, queuedAt: now - 3600000, ...x });
  const o = B.shapeBatch({ queue: ['L1', 'L2', 'L3'], cap: 2, now, facts: { L1: f({ priority: 3 }), L2: f({ priority: 1, unblocks: 1 }), L3: f({ priority: 1, unblocks: 4 }) } });
  report('QW-N5: priority first, then chain-breaker weight, then FIFO', o.batch.join() === 'L2,L3', JSON.stringify(o));
  const tie = B.shapeBatch({ queue: ['L1', 'L2'], cap: 1, now, facts: { L1: f({ priority: 2, queuedAt: now - 1000 }), L2: f({ priority: 2, queuedAt: now - 99999 }) } });
  report('QW-N5: equal rank goes by wait time', tie.batch.join() === 'L2', JSON.stringify(tie));
  const st = B.shapeBatch({ queue: ['R', 'P'], now, facts: { R: f({ handBacks: 2, queuedAt: now - 50 * 3600000 }), P: f({ priority: 1 }) } });
  report('QW-N5: the starvation rule still puts a starved lone lane first', st.kind === 'starved' && st.batch.includes('R'), JSON.stringify(st));
}

async function leftOut({ dir, report, tmpRoot }) {
  const H = await imp(dir, 'train-hold.mjs');
  const root = path.join(tmpRoot, 'lo');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const holds = {};
  const hold = async (task, o) => { holds[task] = { trainHold: { by: 'unity-train', why: o.why } }; fs.writeFileSync(path.join(root, 'studio', 'task-holds.json'), JSON.stringify({ tasks: holds })); return ''; };
  const seen = [];
  const r = await H.holdLeftOut(root, 'unity', { train: 'T1', lanes: [{ task: 'T-9', head: 'abc' }], why: 'timeout culprit' }, { hold, signal: (n, m) => seen.push([n, m]) });
  report('QW-H1216d: a lane the narrowing left out is held like an own-tests-red lane', r.held.join() === 'T-9' && /left out by the narrowing/.test(holds['T-9']?.trainHold?.why || ''), JSON.stringify(r));
  report('QW-H1216d: left_out_held carries engine, train, task and why', seen[0]?.[0] === 'left_out_held' && seen[0][1].task === 'T-9' && seen[0][1].train === 'T1' && seen[0][1].engine === 'unity' && Boolean(seen[0][1].why), JSON.stringify(seen));
  const again = await H.holdLeftOut(root, 'unity', { train: 'T1', lanes: [{ task: 'T-9' }] }, { hold, signal: (n) => seen.push(n) });
  report('QW-H1216d: a lane already held is not held twice', again.held.length === 0 && seen.length === 1, JSON.stringify(again));
  const R = await imp(dir, 'train-restart.mjs');
  const running = ['T-1', 'T-9', 'T-2'];
  const batch = R.restartBatch({ running, held: H.restartHeld({ root, running, held: ['T-1'] }), queued: running });
  report('QW-H1216d: the restart batch excludes the left-out lane as well as the decided one', batch.join() === 'T-2', JSON.stringify(batch));
  const old = R.restartBatch({ running, held: ['T-1'], queued: running });
  report('QW-H1216d: without the left-out hold the restart took it back (the bug)', old.includes('T-9'), JSON.stringify(old));
}

async function lone({ dir, report }) {
  const L = await imp(dir, 'lone-overlap.mjs');
  const files = { A: ['Assets/X/Foo.cs', 'Assets/X/Bar.cs'], B: ['Assets/Y/Baz.cs'], C: ['Assets/Z/Q.cs'] };
  const seen = [];
  const one = L.loneOverlapHold({ tests: ['N.Cls.T1', 'N.Cls.T2'], lanes: ['A', 'B', 'C'], owners: { 'N.Cls.T1': ['A'], 'N.Cls.T2': [] }, paths: { 'N.Cls.T2': ['Assets/X/Foo.cs'] }, files },
    { engine: 'unity', train: 'T1' }, { signal: (n, m) => seen.push([n, m]) });
  report('QW-LIB008: exactly one overlapping lane is held', one?.lane === 'A', JSON.stringify(one));
  const m = seen[0]?.[1] || {};
  report('QW-LIB008: lone_overlap_held carries engine, train, task, tests and files', seen[0]?.[0] === 'lone_overlap_held' && m.engine === 'unity' && m.train === 'T1'
    && m.task === 'A' && m.tests.length === 2 && m.files.includes('Assets/X/Foo.cs'), JSON.stringify(seen));
  const two = L.loneOverlap({ tests: ['N.Cls.T1'], lanes: ['A', 'B'], owners: { 'N.Cls.T1': ['A', 'B'] }, files });
  report('QW-LIB008: two overlapping lanes: nobody is held', two === null);
  const none = L.loneOverlap({ tests: ['N.Cls.T1'], lanes: ['A', 'B'], owners: { 'N.Cls.T1': [] }, paths: { 'N.Cls.T1': ['Assets/Nope.cs'] }, files });
  report('QW-LIB008: no overlapping lane: nobody is held', none === null);
  const off = L.loneOverlap({ tests: ['N.Cls.T1'], lanes: ['A'], owners: { 'N.Cls.T1': ['A'] }, files, on: false });
  report('QW-LIB008: engines.<x>.loneOverlapHold false gives nobody', off === null);
}

async function stale({ dir, report, tmpRoot }) {
  const S = await imp(dir, 'stale-lane.mjs');
  const now = Date.parse('2026-12-17T12:00:00Z');
  const at = (h) => new Date(now - h * 3600000).toISOString();
  const plan = S.staleLanePlan({ queued: [{ task: 'OLD', at: at(30) }, { task: 'NEW', at: at(2) }, { task: 'NOAT' }], now, maxAgeH: 24 });
  report('QW-U1216a: a 30 h lane is planned for a merge, a 2 h lane is left alone', plan.merge.map((x) => x.task).join() === 'OLD' && plan.merge[0].ageH === 30 && plan.keep.includes('NEW'), JSON.stringify(plan));
  report('QW-U1216a: staleLaneHours false or 0 is off, default is 24', S.staleLanePlan({ queued: [{ task: 'OLD', at: at(30) }], now, maxAgeH: S.staleLaneHoursOf({ staleLaneHours: false }) }).merge.length === 0
    && S.staleLaneHoursOf({}) === 24 && S.staleLaneHoursOf({ staleLaneHours: 0 }) === 0 && S.staleLaneHoursOf({ staleLaneHours: 6 }) === 6);
  const base = path.join(tmpRoot, 'stale');
  const main = path.join(base, 'main');
  fs.mkdirSync(main, { recursive: true });
  const g = (cwd, ...a) => sh(cwd, ...a);
  g(main, 'init', '-q', '-b', 'main'); g(main, 'config', 'user.name', 't'); g(main, 'config', 'user.email', 't@example.invalid'); g(main, 'config', 'core.autocrlf', 'false');
  const put = (cwd, f, t) => { fs.writeFileSync(path.join(cwd, f), t); g(cwd, 'add', '-A'); g(cwd, 'commit', '-q', '-m', f); };
  put(main, 'shared.txt', 'one\n');
  const lane = (name) => { const wt = path.join(base, name); g(main, 'worktree', 'add', '-q', '-b', name, wt); g(wt, 'config', 'user.name', 't'); g(wt, 'config', 'user.email', 't@example.invalid'); return wt; };
  const clean = lane('clean'); const bad = lane('bad'); const red = lane('red');
  put(clean, 'clean.txt', 'c\n'); put(bad, 'shared.txt', 'lane\n'); put(red, 'red.txt', 'r\n');
  put(main, 'shared.txt', 'main\n'); put(main, 'main-only.txt', 'm\n');
  const seen = [];
  const deps = (ok) => ({ signal: (n, m) => seen.push([n, m]), compileCheck: () => ({ ok, why: 'CS0103 in A.cs' }) });
  const run = (wt, task, d) => S.runStaleLane({ lane: { task, worktree: wt, at: '2026-12-16T00:00:00.000Z' }, target: 'main', mainRoot: main, engine: 'unity' }, d);
  const c = run(clean, 'CLEAN', deps(true));
  report('QW-U1216a: a clean merge is merged and compile-checked', c.ok && c.merged && c.result === 'merged' && fs.existsSync(path.join(clean, 'main-only.txt')), JSON.stringify(c));
  const k = run(bad, 'BAD', deps(true));
  report('QW-U1216a: a conflict is handed back with the file list and the lane is left as it was', !k.ok && k.result === 'conflict' && k.conflicts.join() === 'shared.txt'
    && g(bad, 'status', '--porcelain').stdout.trim() === '' && g(bad, 'log', '--oneline').stdout.split('\n').filter(Boolean).length === 2, JSON.stringify(k));
  const rd = run(red, 'RED', deps(false));
  report('QW-U1216a: a compile-red merge is undone and reported', !rd.ok && rd.result === 'compile-red' && !fs.existsSync(path.join(red, 'main-only.txt')) && /CS0103/.test(rd.why), JSON.stringify(rd));
  const refused = run(main, 'MAIN', deps(true));
  report('QW-U1216a: the main checkout is never merged into', !refused.ok && refused.result === 'refused' && !seen.some(([, m]) => m.task === 'MAIN'), JSON.stringify(refused));
  report('QW-U1216a: stale_lane_rebased carries engine, task, since (when it was queued; no age, which would differ between two runs of one batch), result and conflicts',
    seen.map(([n, m]) => `${n}:${m.result}`).join() === 'stale_lane_rebased:merged,stale_lane_rebased:conflict,stale_lane_rebased:compile-red'
    && seen[1][1].conflicts.join() === 'shared.txt' && seen[0][1].engine === 'unity' && seen[0][1].since === '2026-12-16T00:00:00.000Z' && !('ageH' in seen[0][1]) && seen[0][1].task === 'CLEAN', JSON.stringify(seen));
}

export async function selftest(ctx) {
  const root = ctx.root || process.env.UNIT_ROOT;
  await priority({ ...ctx, root });
  await leftOut(ctx);
  await lone(ctx);
  await stale(ctx);
}
