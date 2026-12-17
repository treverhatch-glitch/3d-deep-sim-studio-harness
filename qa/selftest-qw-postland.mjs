/**
 * qa/selftest-qw-postland.mjs: the post-land check pins each red on one unit (N3), and the unverified stack's size
 * follows the owner's ladder (N6). The recorded 8-landing stack is read from studio/handoff/replay/post-land-stack-1217.json;
 * the bisect is replayed for every place a red's cause could sit. Pure, apart from a throwaway git repo for the lane
 * prefixes and a scratch studio under tmpRoot for the ladder state.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const imp = (dir, f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
const J = (x) => JSON.stringify(x).slice(0, 1200);

/** Runs the verify loop's steps on a made-up oracle: test t is red at position k when k >= culprit[t]. */
function replay(tp, { n, bisectOk, culprit, maxSteps = 40 }) {
  const results = [];
  for (let i = 0; i < maxSteps; i += 1) {
    const s = tp.verifyStep({ n, results, bisectOk });
    if (s.step !== 'run') return { s, results };
    const failures = Object.keys(culprit).filter((t) => s.k >= culprit[t]);
    results.push({ k: s.k, status: failures.length ? 'red' : 'pass', failures, redStages: failures.length ? ['play-rest'] : [] });
  }
  return { s: { step: 'loop' }, results };
}

async function n3Replay({ dir, report, root }) {
  const B = await imp(dir, 'bisect-units.mjs');
  const tp = await imp(dir, 'two-phase-state.mjs');
  const fx = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'handoff', 'replay', 'post-land-stack-1217.json'), 'utf8'));
  const st = { entries: fx.entries };
  const today = st.entries.every((e) => e.bisect);
  const plan = B.bisectPlan(st);
  const L = plan.lanes;
  const kinds = L.reduce((m, u) => ({ ...m, [u.kind]: (m[u.kind] || 0) + 1 }), {});
  const land = L.filter((u) => u.kind === 'landing');
  report('QW-N3: the recorded stack is cut into units: 49 lanes, the non-separable landing as one unit, 3 gaps, a base',
    !today && Boolean(plan.bisectOk) && L.length === fx.expect.units && kinds.lane === fx.expect.separableLanes && kinds.gap === fx.expect.gaps
      && land.length === 1 && land[0].train === fx.expect.nonSeparable[0].train && land[0].tasks.join() === fx.expect.nonSeparable[0].tasks.join()
      && land[0].prefix === fx.entries[2].to && land[0].before === fx.entries[2].from && L[-1]?.kind === 'base' && L[-1].prefix === fx.entries[0].from,
    J({ today, kinds, n: L.length, land }));
  const [t1, t2, t3] = fx.check.reds;
  const base = fx.expect.pins[t3].unit === 'base' ? -1 : null;
  const n = L.length;
  let bad = [];
  let worst = 0;
  let combos = 0;
  for (let c1 = -1; c1 < n; c1 += 1) {
    for (let c2 = -1; c2 < n; c2 += 1) {
      combos += 1;
      const culprit = { [t1]: c1, [t2]: c2, [t3]: base };
      const { s, results } = replay(tp, { n, bisectOk: plan.bisectOk, culprit });
      worst = Math.max(worst, results.length);
      const pins = B.pinsOf({ n, results: [{ k: n, status: 'red', failures: fx.check.reds }, ...results], base: true });
      const ok = s.step === 'guilty' && fx.check.reds.every((t) => pins.find((p) => p.test === t)?.k === culprit[t]);
      if (!ok && bad.length < 3) bad.push({ c1, c2, s, pins });
    }
  }
  report(`QW-N3: replay of check ${fx.check.train}: every red is pinned to exactly the unit that caused it, for all ${combos} placements`,
    bad.length === 0, J({ bad, worst }));
  report('QW-N3: the pre-existing red is pinned to the base, never to the oldest lane', (() => {
    const { s, results } = replay(tp, { n, bisectOk: plan.bisectOk, culprit: { [t3]: -1 } });
    const all = [{ k: n, status: 'red', failures: [t3] }, ...results];
    const pins = B.pinsOf({ n, results: all, base: true });
    return s.step === 'guilty' && s.k === -1 && pins[0].k === -1 && B.revertTarget(L, pins, s.k).k === null;
  })(), '');
  const viaLanding = replay(tp, { n, bisectOk: plan.bisectOk, culprit: { [t1]: L.indexOf(land[0]), [t3]: -1 } });
  const pinsL = B.pinsOf({ n, results: [{ k: n, status: 'red', failures: [t1, t3] }, ...viaLanding.results], base: true });
  const tgt = B.revertTarget(L, pinsL, viaLanding.s.k);
  report('QW-N3: a red caused inside the non-separable landing is reverted as that one landing (from..to), not a lane of it',
    tgt.unit === land[0] && tgt.unit.prefix === fx.entries[2].to && tgt.unit.before === fx.entries[2].from, J({ s: viaLanding.s, tgt: tgt.k }));
  const old = tp.verifyStep({ n: 50, results: [{ k: 50, status: 'red', failures: fx.check.reds }], bisectOk: today });
  report('QW-N3: with the recorded bisect flags as they are, the check of today (all entries bisectable) refuses; the units go on',
    old.step === 'nobisect' && tp.verifyStep({ n, results: [{ k: n, status: 'red', failures: fx.check.reds }], bisectOk: plan.bisectOk }).step === 'run',
    J(old));
  return { B, tp, fx };
}

/** The bisect of today, kept as the reference for a stack whose landings are all separable. */
function refStep(n, results) {
  if (!results.length) return { step: 'run', k: n };
  const tips = results.filter((x) => x.k === n);
  if (tips.at(-1)?.status === 'pass' && results.at(-1) === tips.at(-1)) return { step: 'green' };
  let lo = -1;
  let hi = n;
  for (const r of results) { if (r.k <= lo || r.k >= hi) continue; if (r.status === 'pass') lo = r.k; else hi = r.k; }
  const runs = results.filter((x) => x.k !== n).length;
  if (hi - lo <= 1) return hi !== n ? { step: 'guilty', k: hi } : tips.length < 2 ? { step: 'run', k: n } : { step: 'outside' };
  if (runs >= Math.ceil(Math.log2(n + 1)) + 1) return { step: 'capped' };
  return { step: 'run', k: Math.floor((lo + hi) / 2) };
}

async function n3Separable({ report, B, tp, fx }) {
  // Landings 4..6 of the record: separable, each landed on the one before (no gap between them).
  const chained = fx.entries.slice(3, 6);
  const plan = B.bisectPlan({ entries: chained }, { twoPhase: { baseCheck: false } });
  const flat = chained.flatMap((e) => e.lanes);
  const same = plan.lanes.length === flat.length && plan.lanes.every((u, i) => u.task === flat[i].task && u.prefix === flat[i].prefix);
  const n = plan.lanes.length;
  const diff = [];
  for (let c = 0; c <= n; c += 1) {
    const a = []; const b = [];
    for (let i = 0; i < 20; i += 1) {
      const s = tp.verifyStep({ n, results: a, bisectOk: plan.bisectOk });
      const r = refStep(n, b);
      if (JSON.stringify([s.step, s.k]) !== JSON.stringify([r.step, r.k])) { diff.push({ c, s, r }); break; }
      if (s.step !== 'run') break;
      const red = s.k >= c;
      a.push({ k: s.k, status: red ? 'red' : 'pass' });
      b.push({ k: s.k, status: red ? 'red' : 'pass' });
    }
  }
  report(`QW-N3: a stack of separable landings only (${chained.length} landings, ${n} lanes) bisects step for step as before`,
    same && plan.bisectOk === true && diff.length === 0 && chained.every((e, i) => e.bisect && (!i || chained[i - 1].to === e.from)), J({ same, diff: diff.slice(0, 2), n }));
}

function gitRepo(tmpRoot) {
  const R = path.join(tmpRoot, 'lone');
  fs.mkdirSync(R, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = (...a) => String(spawnSync('git', a, { cwd: R, env, encoding: 'utf8', windowsHide: true }).stdout || '').trim();
  const put = (f, t) => fs.writeFileSync(path.join(R, f), t);
  g('init', '-q', '-b', 'main'); g('config', 'core.autocrlf', 'false');
  put('a.txt', 'a\n'); g('add', '-A'); g('commit', '-q', '-m', 'base');
  g('checkout', '-q', '-b', 'lane');
  put('l.txt', 'lane\n'); g('add', '-A'); g('commit', '-q', '-m', 'lane work');
  const head = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'main');
  put('b.txt', 'later main\n'); g('add', '-A'); g('commit', '-q', '-m', 'main moved on');
  const from = g('rev-parse', 'HEAD');
  g('merge', '-q', '--no-ff', '-m', 'land the lone lane', 'lane');
  const merge = g('rev-parse', 'HEAD');
  put('rec.txt', 'record\n'); g('add', '-A'); g('commit', '-q', '-m', 'land record');
  return { R, from, to: g('rev-parse', 'HEAD'), head, merge };
}

async function n3Prefixes({ dir, report, tmpRoot }) {
  const G = await imp(dir, 'two-phase-git.mjs');
  const { R, from, to, head, merge } = gitRepo(tmpRoot);
  const c = G.chainPrefixes(R, { from, to, lanes: [{ task: 'T-1', head, branch: 'lane' }] });
  report('QW-N3: a lone lane behind the target, merged by the land script itself, keeps its prefix (the merge) at land time',
    c.prefixes?.length === 1 && c.prefixes[0].prefix === merge && c.prefixes[0].before === from && c.merge === merge, J(c));
  const lost = G.chainPrefixes(R, { from, to, lanes: [{ task: 'T-2', head: from.replace(/./, (x) => (x === 'a' ? 'b' : 'a')) }] });
  report('QW-N3: where a landing still cannot be cut, the reason is recorded', lost.prefixes === null && /T-2/.test(lost.why || ''), J(lost));
}

async function n3Signals({ dir, report, B, fx }) {
  const R = await imp(dir, 'two-phase-revert.mjs');
  const plan = B.bisectPlan({ entries: fx.entries });
  const n = plan.lanes.length;
  const t3 = fx.check.reds[2];
  const results = [{ k: n, status: 'red', failures: [t3] }, { k: 26, status: 'red', failures: [t3] }, { k: 12, status: 'red', failures: [t3] },
    { k: 5, status: 'red', failures: [t3] }, { k: 2, status: 'red', failures: [t3] }, { k: 0, status: 'red', failures: [t3] }, { k: -1, status: 'red', failures: [t3] }];
  const st = { entries: fx.entries, verify: { tip: fx.check.tip, results }, hold: null, pending: null, history: [] };
  const seen = [];
  const deps = { signal: (name, meta) => seen.push({ name, meta }) };
  const cfg = { twoPhase: { on: true, maxUnverified: 8 } };
  const v = await R.revertLane({ root: dir, engine: 'unity', repo: dir, target: 'main', st, tp: { maxUnverified: 8 }, lanes: plan.lanes, k: -1,
    tests: [t3], id: fx.check.train, log: () => {}, deps, refPrefix: 'x/', env: {}, cfg });
  const pin = seen.find((x) => x.name === 'bisect_unit_pinned');
  const lad = seen.find((x) => x.name === 'ladder_step');
  report('QW-N3: signal bisect_unit_pinned { engine, check, unit, separable, lanes, tests } for the base pin; no lane reverted; held',
    v.go === false && st.hold?.kind === 'pinned-outside' && pin && pin.meta.engine === 'unity' && pin.meta.check === fx.check.train
      && /^base /.test(pin.meta.unit) && pin.meta.separable === false && Array.isArray(pin.meta.lanes) && pin.meta.tests[0] === t3,
    J({ v, hold: st.hold, seen }));
  report('QW-N3/N6: a red pinned outside every landing steps the ladder as unpinned (8 -> 6)', lad?.meta.verdict === 'red_unpinned' && lad.meta.to === 6, J(lad));
}

function studio(tmpRoot, name, twoPhase) {
  const r = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(r, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(r, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { twoPhase } } }));
  return r;
}

async function n6Ladder({ dir, report, tmpRoot }) {
  const P = await imp(dir, 'post-land-ladder.mjs');
  const tp = await imp(dir, 'two-phase-state.mjs');
  const seen = [];
  const deps = { signal: (name, meta) => seen.push({ name, meta }), now: Date.parse('2026-12-17T12:00:00Z') };
  const one = (verdict, tpc = { on: true, maxUnverified: 8 }) => {
    const r = studio(tmpRoot, `l-${verdict}-${seen.length}`, tpc);
    return P.ladderStep({ root: r, engine: 'unity', verdict, check: 'c1', trains: ['t1', 't2'], deps });
  };
  const cases = { green: [8, 10], red_pinned: [8, 8], red_unpinned: [8, 6], infra: [8, 8] };
  for (const [v, [a, b]] of Object.entries(cases)) {
    const r = one(v);
    report(`QW-N6: ${v} ${a} -> ${b}`, r.ok && r.from === a && r.to === b, J(r));
  }
  const rm = studio(tmpRoot, 'missed', { on: true, maxUnverified: 8 });
  const m = P.ladderCommand(rm, { engine: 'unity', missed: 'snow too dark on the next day', by: 'patch', deps });
  const mNoBy = P.ladderCommand(rm, { engine: 'unity', missed: 'x', deps });
  report('QW-N6: missed 8 -> 6 through `train ladder --missed <what> --by <who>`; without --by it is refused',
    m.ok && P.readLadder(rm, 'unity').size === 6 && !mNoBy.ok && P.readLadder(rm, 'unity').steps.at(-1).what === 'snow too dark on the next day', J({ m, mNoBy }));
  const sig = seen.find((x) => x.name === 'ladder_step')?.meta || {};
  report('QW-N6: signal ladder_step { engine, from, to, delta, verdict, check, trains, by }',
    ['engine', 'from', 'to', 'delta', 'verdict', 'check', 'trains', 'by'].every((k) => k in sig) && sig.trains.join() === 't1,t2', J(sig));
  const rc = studio(tmpRoot, 'cap', { on: true, maxUnverified: 8 });
  const ups = Array.from({ length: 8 }, () => P.ladderStep({ root: rc, engine: 'unity', verdict: 'green', deps }).to);
  report('QW-N6: greens climb 8, 10 ... and stop at the cap of 20', ups.join() === '10,12,14,16,18,20,20,20', ups.join());
  const rf = studio(tmpRoot, 'floor', { on: true, maxUnverified: 3 });
  const downs = Array.from({ length: 3 }, () => P.ladderStep({ root: rf, engine: 'unity', verdict: 'red_unpinned', deps }).to);
  report('QW-N6: unpinned reds step down to the floor of 2 and stay there', downs.join() === '2,2,2', downs.join());
  const ro = studio(tmpRoot, 'owner', { on: true, maxUnverified: 8 });
  P.ladderStep({ root: ro, engine: 'unity', verdict: 'green', deps });
  fs.writeFileSync(path.join(ro, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { twoPhase: { on: true, maxUnverified: 12 } } } }));
  const after = P.readLadder(ro, 'unity');
  const live = P.liveTwoPhase(ro, 'unity', { twoPhase: { on: true, maxUnverified: 12 } });
  const st2 = P.ladderStep({ root: ro, engine: 'unity', verdict: 'green', deps });
  const steps = P.readLadder(ro, 'unity').steps.map((s) => `${s.verdict}:${s.from}->${s.to}`);
  report('QW-N6: the owner\'s edit of maxUnverified (8 -> 12) restarts the ladder from 12; the restart is a logged step',
    after.size === 12 && live.maxUnverified === 12 && st2.from === 12 && st2.to === 14 && steps.join() === 'green:8->10,restart:10->12,green:12->14', J({ after, steps }));
  const rx = studio(tmpRoot, 'off', { on: true, maxUnverified: 8, ladder: false });
  const offStep = P.ladderStep({ root: rx, engine: 'unity', verdict: 'green', deps });
  const offLive = P.liveTwoPhase(rx, 'unity', { twoPhase: { on: true, maxUnverified: 8, ladder: false } });
  const offOn = P.liveTwoPhase(rx, 'unity', { twoPhase: { on: true, maxUnverified: 8, ladder: { on: false } } });
  report('QW-N6: ladder: false (or on: false) keeps the fixed size and writes nothing',
    !offStep.ok && offLive.maxUnverified === 8 && offOn.maxUnverified === 8 && !fs.existsSync(P.ladderFile(rx, 'unity')), J({ offStep, offLive }));
  const v12 = tp.twoPhaseOf({ twoPhase: { on: true, maxUnverified: 12 } });
  const v20 = tp.twoPhaseOf({ twoPhase: { on: true, maxUnverified: 20 } });
  const v21 = tp.twoPhaseOf({ twoPhase: { on: true, maxUnverified: 21 } });
  report('QW-N6: maxUnverified 12 and 20 are honoured; 21 is refused with a note (not a silent 1)',
    v12.maxUnverified === 12 && v20.maxUnverified === 20 && v21.maxUnverified === 20 && v12.notes.length === 0 && v21.notes.some((x) => /21/.test(x) && /20/.test(x)),
    J({ v12, v20, v21 }));
  const rl = studio(tmpRoot, 'line', { on: true, maxUnverified: 8 });
  const empty = P.ladderLine(rl, 'unity');
  P.ladderStep({ root: rl, engine: 'unity', verdict: 'green', check: 'c9', deps });
  const line = P.ladderLine(rl, 'unity');
  report('QW-N6: ladderLine for Studio Status names the size, the start and the last step', empty === '' && /: 10 landing/.test(line) && /start 8/.test(line) && /green \+2/.test(line), line);
  const R = await imp(dir, 'two-phase-revert.mjs');
  const rh = studio(tmpRoot, 'hold', { on: true, maxUnverified: 8 });
  const st = { entries: [{ train: 'a' }, { train: 'b' }], hold: null, verify: null, pending: null, history: [] };
  R.holdTrains(rh, 'unity', st, { kind: 'nobisect', tip: 'abc', why: 'x' }, { cfg: { twoPhase: { on: true, maxUnverified: 8 } }, check: 'c7', deps });
  R.holdTrains(rh, 'unity', st, { kind: 'revert-proposed', tip: 'abc', why: 'y' }, { cfg: { twoPhase: { on: true, maxUnverified: 8 } }, check: 'c8', deps, ladder: false });
  const hs = P.readLadder(rh, 'unity').steps;
  report('QW-N6: a hold that ends a check is its verdict (nobisect: unpinned, -2); a revert\'s own hold is not counted twice',
    hs.length === 1 && hs[0].verdict === 'red_unpinned' && hs[0].to === 6 && hs[0].trains.join() === 'a,b', J(hs));
}

export async function selftest({ dir, report, tmpRoot, root }) {
  const at = root || process.env.UNIT_ROOT;
  const ctx = await n3Replay({ dir, report, root: at });
  await n3Separable({ report, ...ctx });
  await n3Prefixes({ dir, report, tmpRoot });
  await n3Signals({ dir, report, ...ctx });
  await n6Ladder({ dir, report, tmpRoot });
}
