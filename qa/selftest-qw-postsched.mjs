/**
 * qa/selftest-qw-postsched.mjs: a due post-land check gives way to a priority train once (N2), and a red post-land
 * check still builds and starts the tour (N4a). The decision core is pure; the tick runs on a throwaway git repo under
 * tmpRoot with a stand-in land run. The recorded 12-17 situation is studio/handoff/replay/post-land-wait-1217.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const imp = (dir, f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, env: GIT_ENV, encoding: 'utf8', windowsHide: true });
const noLadder = async () => ({});
const P = { 'T-1894': 'P0', 'T-1925': 'P2', A: 'P1', B: 'P0', C: 'P3' };

/** One preemptGate call on the copy dir with stand-in lookups. */
function gateWith(S, dir, { stack, queue, tip = 'tip0', cfg = {}, verify = null, signals = [], ladder = noLadder, now = 0 }) {
  const st = { entries: Array.from({ length: stack }, (_, i) => ({ train: `t${i}`, lanes: [] })), verify };
  const tp = { maxUnverified: 8 };
  const due = { due: true, why: 'test' };
  const deps = { queue, priorityOf: (t) => P[t], isHeld: () => false, signal: (n, m) => signals.push([n, m]), loadLadder: ladder,
    now: () => now };
  return S.preemptGate({ root: dir, engine: 'unity', cfg: { twoPhase: { on: true, ...cfg } }, tp, st, due, tip, deps });
}

async function replay({ dir, report, root }) {
  const S = await imp(dir, 'post-land-schedule.mjs');
  const fx = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'handoff', 'replay', 'post-land-wait-1217.json'), 'utf8'));
  const t0 = Date.parse(fx.check.start);
  const checkMs = Date.parse(fx.check.end) - t0;
  const queue = fx.queue.map((q) => ({ task: q.task, ...(q.alone ? { alone: true } : {}) }));
  fs.rmSync(S.preemptFile(dir, 'unity'), { force: true });
  const signals = [];
  // The gate is one machine: each tick either runs the check or one train, then the next tick comes.
  let t = t0;
  let boards = null;
  let checkAt = null;
  for (let tick = 0; tick < 3 && checkAt === null; tick += 1) {
    const g = await gateWith(S, dir, { stack: fx.check.stack + (boards ? 1 : 0), queue: boards ? [] : queue, tip: fx.check.tip, signals,
      now: t });
    if (g.preempt) { boards = t; t += fx.trainMs; } else checkAt = t;
  }
  const iso = (x) => (x === null ? null : new Date(x).toISOString());
  const recordedWait = (Date.parse(fx.queue[0].boardedAt) - t0) / 60000;
  report(`QW-N2: replay 12-17: ${fx.expect.priorityTask} boards at the check's start, not ${Math.round(recordedWait)} min later`,
    iso(boards) === fx.expect.replayBoardsAt && recordedWait >= fx.expect.recordedWaitMin, `${iso(boards)} vs ${fx.expect.replayBoardsAt}`);
  report('QW-N2: replay 12-17: the check runs in the next gap, after that one train',
    iso(checkAt) === fx.expect.replayCheckStartsAt && checkAt - t0 < checkMs + fx.trainMs, `${iso(checkAt)}`);
  const sig = signals.find(([n]) => n === 'post_land_preempted')?.[1] || {};
  const keys = ['engine', 'check', 'by', 'waitedTrains', 'stack', 'limit'].every((k) => k in sig);
  report('QW-N2: post_land_preempted carries engine, check, by, waitedTrains, stack, limit',
    signals.length === 1 && keys && sig.by.join() === fx.expect.priorityTask && sig.waitedTrains === fx.expect.replayWaitedTrains,
    JSON.stringify(signals));
}

async function bounds({ dir, report }) {
  const S = await imp(dir, 'post-land-schedule.mjs');
  const fresh = () => fs.rmSync(S.preemptFile(dir, 'unity'), { force: true });
  fresh();
  const a = await gateWith(S, dir, { stack: 8, queue: [{ task: 'A' }] });
  const b = await gateWith(S, dir, { stack: 9, queue: [{ task: 'B' }] });
  report('QW-N2: a second priority train does not pre-empt again: the check runs (maxPreempt 1)',
    a.preempt && !b.preempt && b.decision.action === 'check' && !fs.existsSync(S.preemptFile(dir, 'unity')), JSON.stringify(b.decision));
  fresh();
  const full = await gateWith(S, dir, { stack: 9, queue: [{ task: 'A' }] });
  const shrunk = await gateWith(S, dir, { stack: 8, queue: [{ task: 'A' }], ladder: async () => ({ liveMaxUnverified: () => 6 }) });
  report('QW-N2: a stack at its size limit (limit + maxPreempt, or over a ladder limit that shrank) is never pre-empted',
    !full.preempt && !shrunk.preempt && shrunk.limit === 6 && shrunk.source === 'post-land ladder', JSON.stringify([full.decision, shrunk]));
  const viaTp = await S.liveLimit(dir, 'unity', { maxUnverified: 8 }, { cfg: {}, load: async () => ({ liveTwoPhase: () => ({ maxUnverified: 12 }) }) });
  const miss = await S.liveLimit(dir, 'unity', { maxUnverified: 8 }, { load: async () => { throw Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' }); } });
  report('QW-N2: the live limit comes from the ladder module (liveMaxUnverified or liveTwoPhase), else twoPhase.maxUnverified',
    viaTp.limit === 12 && miss.limit === 8 && miss.source === 'twoPhase.maxUnverified', JSON.stringify([viaTp, miss]));
  fresh();
  const none = await gateWith(S, dir, { stack: 8, queue: [{ task: 'C' }, { task: 'T-1925', alone: true }] });
  report('QW-N2: no priority lane: today\'s order (the check runs)', !none.preempt && none.decision.why === 'no priority lane waits');
  const off = await gateWith(S, dir, { stack: 8, queue: [{ task: 'A' }], cfg: { preempt: false } });
  report('QW-N2: twoPhase.preempt false: today\'s order', !off.preempt && /preempt is false/.test(off.decision.why));
  const started = await gateWith(S, dir, { stack: 8, queue: [{ task: 'A' }], verify: { tip: 'tip0', results: [{ k: 8, status: 'red' }] } });
  report('QW-N2: a check that already started is never cut', !started.preempt && /never cut/.test(started.decision.why));
  const tagged = await gateWith(S, dir, { stack: 8, queue: [{ task: 'C', tag: 'csharp' }], cfg: { preemptTags: ['csharp'] } });
  fresh();
  report('QW-N2: a lane with a tag in twoPhase.preemptTags counts as priority', tagged.preempt && tagged.decision.by[0] === 'C');
  const side = S.decidePostLand({ due: { due: true }, stack: 8, limit: 8, lanes: [{ task: 'A' }], secondGateFree: true });
  report('QW-N2: a free second gate: side by side, nothing is pre-empted (the lead joins the gates)', side.action === 'side-by-side');
  const t = S.stageTimes([{ label: 'tip', kind: 'post-land', ms: 1000, stages: [{ name: 'play-headless', seconds: 1 }] },
    { label: 'build', kind: 'build', ms: 500, stages: [{ name: 'build', seconds: 0.5 }] }]);
  report('QW-N2: stageTimes sums wall time and seconds per stage', t.wallMs === 1500 && t.stages.build === 0.5 && t.runs === 2);
}

/** A small engine repo: base, then the landed tip. */
function repoOf(tmpRoot, name) {
  const repo = path.join(tmpRoot, `postsched-${name}-${process.pid}`);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (text, m) => {
    fs.writeFileSync(path.join(repo, 'a.txt'), text);
    git(repo, 'add', 'a.txt');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', m);
  };
  commit('base\n', 'base');
  const base = git(repo, 'rev-parse', 'main').stdout.trim();
  commit('landed\n', 'landed');
  return { repo, base, tip: git(repo, 'rev-parse', 'main').stdout.trim() };
}

/** A two-phase tick: one unverified landing (base -> tip, not separable) deferring build and play-rest. */
async function tick({ dir, r, cfg, land, queue = [], name, fresh = true }) {
  const TP = await imp(dir, 'two-phase.mjs');
  if (fresh) {
    const st = { entries: [{ train: 'tr', at: '2026-12-17T00:00:00Z', from: r.base, to: r.tip, deferred: ['build', 'play-rest'],
      lanes: [{ task: 'L1', head: r.tip }], bisect: false }], hold: null, verify: null, pending: null, playRestAck: true, history: [] };
    fs.mkdirSync(path.dirname(TP.stateFile(dir, 'unity')), { recursive: true });
    fs.writeFileSync(TP.stateFile(dir, 'unity'), JSON.stringify(st));
    fs.rmSync(path.join(dir, '.studio', 'engine', 'unity-post-land-preempt.json'), { force: true });
    fs.rmSync(path.join(dir, '.studio', 'engine', 'unity-ladder.json'), { force: true });
  }
  const tours = [];
  const sched = { queue, priorityOf: (t) => P[t], isHeld: () => false, signal: () => {}, loadLadder: noLadder };
  const deps = { land, schedule: sched, afterLandStart: (a) => { tours.push(a); return { started: true }; } };
  const out = await TP.twoPhaseTick({ root: dir, engine: 'unity', cfg: { twoPhase: { on: true, maxUnverified: 1, revert: 'propose', ...cfg } },
    repo: r.repo, target: 'main', queued: queue.length, id: `ps-${name}`, deps, refPrefix: 'unity-train/' });
  return { out, tours, st: TP.readState(dir, 'unity') };
}

/**
 * The stand-in land run. calls gets "tip", "base" or "build" per run. Play runs: the tip is red; the base is red when
 * baseRed; a run listed in infraOn gives no answer. A Play-skipped run is the build (green unless build is "red").
 */
const stand = (r, calls, { buildLine = '', build = 'pass', baseRed = false, infraOn = [] } = {}) => async ({ env, branch }) => {
  const at = git(r.repo, 'rev-parse', branch).stdout.trim();
  const who = env.STUDIO_PLAY_MODE !== 'full' ? 'build' : at === r.tip ? 'tip' : 'base';
  calls.push(who);
  if (infraOn.includes(who)) return { status: 'error', why: 'stand-in: the engine did not start', report: null, ms: 10 };
  if (who === 'build') {
    return { status: build === 'pass' ? 'pass' : 'red', text: `[post-land] ${build === 'pass' ? 'green' : 'red'}\n`, report: null, ms: 1000,
      stages: [{ name: 'build', seconds: 1 }] };
  }
  const red = who === 'tip' || baseRed;
  return { status: red ? 'red' : 'pass', text: `[post-land] ${red ? 'red' : 'green'}\n${red ? buildLine : ''}`, report: null,
    failures: red ? ['T.One'] : [], ms: 3000, stages: [{ name: 'play-headless', seconds: 2 }, { name: 'play-graphics', seconds: 1 }] };
};

async function ticks({ dir, tmpRoot, report }) {
  const E = await imp(dir, 'event.mjs');
  const events = () => { try { return fs.readFileSync(E.getEventPaths().primary, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const endOf = (id) => events().filter((e) => e.meta?.kind === 'check-end' && e.meta?.train === id).at(-1)?.meta || null;
  let calls = [];
  const r0 = repoOf(tmpRoot, 'pre');
  const pre = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls), queue: [{ task: 'A' }], name: 'pre' });
  report('QW-N2: the tick: a due check with a P1 lane queued lets the train go and runs no land run',
    pre.out.go === true && pre.out.preempted?.action === 'preempt' && calls.length === 0, JSON.stringify([pre.out, calls]));
  calls = [];
  const plain = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls), queue: [{ task: 'C' }], name: 'plain' });
  report('QW-N2: the tick with no priority lane runs the check first (today\'s order)', calls[0] === 'tip' && !plain.out.preempted);
  // A: the tip red, the base green, the landing's own run red: pinned and proposed for revert; one build after those runs.
  calls = [];
  const a = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls), name: 'pinned' });
  const res = a.st.verify?.results || [];
  report('QW-N4a: pinned landing: tip, base check, the landing\'s run, then one build (after the verdict\'s runs), then the tour',
    calls.join() === 'tip,base,tip,build' && a.tours.length === 1 && a.tours[0].to === r0.tip && a.tours[0].tasks.includes('L1'),
    JSON.stringify([calls, a.tours.length]));
  report('QW-N4a: the check is still reported red: the train is held and the build is no verdict',
    a.out.go === false && a.st.hold?.kind === 'revert-proposed' && res.length === 3 && res.filter((x) => x.status === 'red').length === 2
      && res.find((x) => x.k === -1)?.status === 'pass', JSON.stringify([a.out, a.st.hold?.kind, res]));
  const end = endOf('ps-pinned');
  report('QW-N2: the check\'s end event logs wall time per stage: tip play stages, base, bisect, build apart',
    end?.stages?.['play-headless'] === 2 && end.stages['play-graphics'] === 1 && end.stages.base === 3 && end.stages.bisect === 3
      && end.stages.build === 1 && end.wallMs === 10000, JSON.stringify(end));
  // B: the base is red too: pinned outside the landings, still one build and the tour.
  calls = [];
  const b = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls, { baseRed: true }), name: 'outside' });
  report('QW-N4a: pinned outside (red on the base): one build after the runs, the tour, the train held',
    calls.join() === 'tip,base,build' && b.tours.length === 1 && b.out.go === false && /outside/.test(b.st.hold?.kind || ''),
    JSON.stringify([calls, b.st.hold?.kind]));
  calls = [];
  const old = await tick({ dir, r: r0, cfg: { baseCheck: false }, land: stand(r0, calls), name: 'nobase' });
  report('QW-N4a: baseCheck false: the shorter old sequence (tip, then the build), still red and held',
    calls.join() === 'tip,tip,build' && old.tours.length === 1 && old.out.go === false, JSON.stringify(calls));
  calls = [];
  const said = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls, { buildLine: '[post-land] build green\n' }), name: 'said' });
  report('QW-N4a: a land script that built on red itself is not built again; the tour starts',
    calls.join() === 'tip,base,tip' && said.tours.length === 1, JSON.stringify(calls));
  calls = [];
  const off = await tick({ dir, r: r0, cfg: { buildOnRed: false }, land: stand(r0, calls), name: 'off' });
  report('QW-N4a: twoPhase.buildOnRed false: no build, no tour (today\'s order)', calls.join() === 'tip,base,tip' && off.tours.length === 0);
  calls = [];
  const bred = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls, { build: 'red' }), name: 'bred' });
  report('QW-N4a: a red build starts no tour', calls.join() === 'tip,base,tip,build' && bred.tours.length === 0);
  // An open check (the base run gave no answer) builds nothing; the next train finishes it and builds once.
  calls = [];
  const o1 = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls, { infraOn: ['base'] }), name: 'open1' });
  const first = calls.join();
  const o2 = await tick({ dir, r: r0, cfg: {}, land: stand(r0, calls), name: 'open2', fresh: false });
  report('QW-N4a: a check left open by a run with no answer builds nothing; it builds once when it ends red',
    first === 'tip,base' && o1.tours.length === 0 && o1.out.go === false && calls.join() === 'tip,base,base,tip,build'
      && o2.tours.length === 1,
    JSON.stringify([first, calls]));
  const S = await imp(dir, 'post-land-schedule.mjs');
  const t = S.stageTimes([{ kind: 'bisect', ms: 2000, stages: [{ name: 'play-headless', seconds: 2 }] }, { kind: 'post-land', ms: 1000,
    stages: [{ name: 'play-headless', seconds: 1 }] }]);
  report('QW-N2: a bisect run counts under "bisect", not under the play stages it ran', t.stages.bisect === 2 && t.stages['play-headless'] === 1);
  report('QW-N4a: a build that passed beside a red play is kept as a pass, not a failed build',
    S.buildOutcome({ status: 'red', said: S.buildSaid('[post-land] red\n[post-land] build green\n') }) === 'pass'
      && S.buildOutcome({ status: 'red', said: null }) === 'fail' && S.buildOutcome({ infra: true, status: 'red' }) === 'crash');
}

export async function selftest({ dir, report, tmpRoot, root }) {
  const r = root || process.env.UNIT_ROOT;
  await replay({ dir, report, root: r });
  await bounds({ dir, report });
  await ticks({ dir, tmpRoot, report });
}
