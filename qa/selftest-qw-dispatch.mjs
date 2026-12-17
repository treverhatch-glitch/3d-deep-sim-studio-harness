// Quick Wins v2, builders never idle: a chain-breaker in a train holds only its waiters, a lane-less task is parked
// (and laned at `task add` from a test it names), and a task queued for or riding in a train starts no session.
// The replay board comes from studio/handoff/replay/dispatch-1217.json (the studio PC's 17 Dec log).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ON = { chainScoped: true, autoLane: true, parkLaneless: true, refuseQueued: true };
const git = (cwd, ...a) => spawnSync('git', a, {
  cwd, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' },
});

/** The Line Producer's facts for the replay board (fixture.board), plus overrides. */
function replayFacts(fx, over = {}) {
  const b = fx.board;
  const row = (id, state, extra = {}) => ({ id, title: id, role: 'builder', priority: 'P1', meta: {}, type: 'change', failed: 0, started: false, state, ...extra });
  const tasks = [];
  const holds = {};
  const inTrain = {};
  for (const c of b.chainBreakers) {
    tasks.push(row(c.task, 'blocked', { block: { kind: 'held', why: c.why, fix: '' } }));
    inTrain[c.task] = 'a train';
    for (const w of c.waiting) { tasks.push(row(w, 'blocked', { block: { kind: 'chain', why: `waits for ${c.task}`, fix: '' } })); holds[w] = { after: [c.task] }; }
  }
  for (const id of b.readyLaned) tasks.push(row(id, 'ready'));
  for (const l of b.laneless) tasks.push(row(l.id, 'ready', { title: l.title, meta: { track: l.track } }));
  return {
    now: Date.parse('2026-12-17T07:57:57Z'), tasks, holds, done: new Set(), sessions: [],
    pace: { maxAgents: b.pace, perRole: { builder: b.pace }, label: 'replay' }, rig: { known: false, why: 'replay' },
    models: {}, share: 0, chainMin: 3, expansionMin: 0, sliceOpen: null, extraBlocked: [], dangling: [], inTrain, fixed: [],
    lanes: { unscoped: b.laneless.map((l) => ({ task: l.id, why: 'no lane', fix: '' })) }, ...over,
  };
}

/** A stand-in engine repository holding the fixture's test file, and a studio root whose game.json points at it. */
function standIn(tmpRoot, fx, engine) {
  const repo = path.join(tmpRoot, 'engine-repo');
  const tf = fx.board.testFile;
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); };
  write(tf.path, `public class ${tf.cls} {\n  [Test] public void ${tf.method}() {}\n}\n`);
  write(path.posix.join(path.posix.dirname(tf.path), 'Other.cs'), `// uses ${tf.cls}\nclass Other {}\n`);
  write('Assets/Game/Kerb/Kerb.cs', 'class KerbRules {}\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'stand-in', '--no-verify');
  const studio = path.join(tmpRoot, 'studio-root');
  fs.mkdirSync(path.join(studio, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(studio, 'studio', 'game.json'), JSON.stringify({ engines: { [engine]: { folder: repo } } }));
  return { repo, studio };
}

export async function selftest({ dir, report, tmpRoot, root }) {
  const imp = (rel) => import(pathToFileURL(path.join(dir, 'harness', rel)).href);
  const fx = JSON.parse(fs.readFileSync(path.join(root || process.env.UNIT_ROOT, 'studio', 'handoff', 'replay', 'dispatch-1217.json'), 'utf8'));
  const ex = fx.expect;
  const lp = await imp('line-producer.mjs');
  const dg = await imp('dispatch-guard.mjs');
  const al = await imp('auto-lane.mjs');
  const lpx = await imp('line-producer-extra.mjs');
  const engine = fx.board.laneless[0].track.replace(/^engine:/, '');

  // ---- U-1217h: a chain-breaker in a train holds only its waiters ----
  const p = lp.linePlan(replayFacts(fx));
  report('QW-U1217h: replay 12-17: every laned ready task is dispatched while two chain-breakers wait in the train',
    ex.dispatched.every((id) => p.order.includes(id)), JSON.stringify(p.order));
  report('QW-U1217h: replay 12-17: a chain-breaker in a train no longer makes the plan "blocked" (no can\'t-start reason)',
    !p.reasons.some((r) => /^chain-breaker /.test(r)) === !ex.planBlockedByChainBreaker, JSON.stringify(p.reasons));
  report('QW-U1217h: replay 12-17: each waiter carries blocked_by_chain_breaker:<its chain-breaker>',
    Object.entries(ex.chainWait).every(([id, cb]) => p.skipWhy?.[id] === `blocked_by_chain_breaker:${cb}`), JSON.stringify(p.skipWhy));
  {
    const f = replayFacts(fx);
    const w = f.tasks.find((t) => t.id === fx.board.chainBreakers[0].waiting[0]);
    Object.assign(w, { state: 'ready' }); delete w.block;
    const q = lp.linePlan(f);
    report('QW-U1217h: a ready waiter of a queued chain-breaker is skipped with its reason; the unrelated ready work still dispatches',
      !q.order.includes(w.id) && q.skip.includes(w.id) && q.skipWhy[w.id] === `blocked_by_chain_breaker:${fx.board.chainBreakers[0].task}`
        && ex.dispatched.every((id) => q.order.includes(id)), JSON.stringify({ order: q.order, skip: q.skip }));
    const off = lp.linePlan({ ...replayFacts(fx), dispatch: { ...ON, chainScoped: false } });
    report('QW-U1217h: kill-switch dispatch.chainScoped=false gives the old plan (the can\'t-start reasons, no chain reason per waiter)',
      off.reasons.filter((r) => /^chain-breaker /.test(r)).length === fx.board.chainBreakers.length
        && !Object.values(off.skipWhy || {}).some((x) => /^blocked_by_chain_breaker/.test(x)), JSON.stringify(off.reasons));
  }

  // ---- N1: lane-less tasks are parked, and laned at task add ----
  report('QW-N1: replay 12-17: the three lane-less tasks are parked (parked_laneless) and the line still fills',
    ex.parked.every((id) => p.skipWhy?.[id] === 'parked_laneless' && !p.order.includes(id)) && ex.dispatched.every((id) => p.order.includes(id)),
    JSON.stringify({ skip: p.skip, why: p.skipWhy }));
  {
    const base = { tasks: [{ id: 'T-901', role: 'builder', priority: 'P1', meta: {}, type: 'change', state: 'running' }, { id: 'T-902', role: 'builder', priority: 'P1', meta: {}, type: 'change', state: 'ready' }],
      sessions: [{ role: 'builder', task: 'T-901', running: true }], lanes: { unscoped: [{ task: 'T-902', why: 'no lane', fix: '' }] },
      pace: { maxAgents: 1, perRole: { builder: 1 }, label: 'one' } };
    const f = (o) => ({ ...replayFacts(fx), inTrain: {}, holds: {}, ...base, ...o });
    const one = lp.linePlan(f({}));
    report('QW-N1: a lane-less web task is parked while a builder runs, also at a pace of one builder (the old rule needed two slots)',
      one.skip.includes('T-902') && one.skipWhy['T-902'] === 'parked_laneless', JSON.stringify({ order: one.order, skip: one.skip }));
    const old = lp.linePlan(f({ dispatch: { ...ON, parkLaneless: false } }));
    report('QW-N1: kill-switch dispatch.parkLaneless=false gives the old skip (at a pace of one it is not skipped)',
      !old.skip.includes('T-902') && old.order.includes('T-902'), JSON.stringify(old.skip));
    const alone = lp.linePlan(f({ tasks: [base.tasks[1]], sessions: [], pace: { maxAgents: 3, perRole: { builder: 3 }, label: 'three' } }));
    report('QW-N1: a lane-less web task that is the only builder work with nothing running is not parked (the line is not left empty)',
      alone.order.includes('T-902'), JSON.stringify(alone));
  }
  {
    const file = path.join(tmpRoot, 'guard-state.json');
    const sigs = [];
    const sig = (name, meta) => sigs.push({ name, ...meta });
    const plan = (ids) => ({ skipWhy: Object.fromEntries(ids.map((id) => [id, 'parked_laneless'])) });
    lpx.guardSignals(plan(['T-911']), { file, signal: sig });
    lpx.guardSignals(plan(['T-911']), { file, signal: sig });
    lpx.guardSignals(plan([]), { file, signal: sig });
    lpx.guardSignals(plan(['T-911']), { file, signal: sig });
    report('QW-N1: parked_laneless is said once per task per state change, not every pass (park, pass, unpark, park again: 2 signals)',
      sigs.length === 2 && sigs.every((s) => s.name === 'parked_laneless' && s.task === 'T-911'), JSON.stringify(sigs));
  }
  {
    const { studio } = standIn(tmpRoot, fx, engine);
    const lt = (await imp('lane-infer.mjs'));
    const t81 = fx.board.laneless.find((l) => l.id === fx.board.testFile.task);
    const eng = lt.engineLaneFromText(t81.title, engine, { root: studio });
    const flags = {};
    const logs = [];
    const sigs = [];
    const r = al.autoLaneAtAdd({ text: t81.title, engine, root: studio, flags, inf: null, eng, deps: { cfg: ON, log: (m) => logs.push(m), signal: (n, m) => sigs.push({ n, ...m }) } });
    al.reportAutoLane({ id: t81.id });
    report('QW-N1: task add with a test name in the title gets that test\'s file as its lane (git grep in the track\'s stand-in repo)',
      flags.lane === ex.autoLane[t81.id] && r.source === 'test' && eng?.lane === null, JSON.stringify({ flags, r, eng }));
    report('QW-N1: task add says which source gave the lane, and one auto_lane_resolved signal names the task, lane and source',
      logs.some((m) => /source: test/.test(m)) && sigs.length === 1 && sigs[0].n === 'auto_lane_resolved' && sigs[0].task === t81.id
        && sigs[0].lane === flags.lane && sigs[0].source === 'test', JSON.stringify({ logs, sigs }));
    const f2 = {};
    const l2 = [];
    al.autoLaneAtAdd({ text: 'Fix the flicker on screen', engine, root: studio, flags: f2, deps: { cfg: ON, log: (m) => l2.push(m) } });
    report('QW-N1: task add that cannot find a lane sets none and warns clearly that the task is parked',
      !f2.lane && l2.some((m) => /^WARNING: no lane/.test(m) && /parked/.test(m)), JSON.stringify(l2));
    const f3 = {};
    al.autoLaneAtAdd({ text: 'Tune the Kerb system timing', engine, root: studio, flags: f3, deps: { cfg: ON, log: () => {} } });
    report('QW-N1: task add laned from the folder of the system it names', f3.lane === 'Assets/Game/Kerb', JSON.stringify(f3));
    const f4 = {};
    const out = [];
    al.autoLaneAtAdd({ text: t81.title, engine, root: studio, flags: f4, eng, deps: { cfg: { ...ON, autoLane: false }, out: (m) => out.push(m), log: () => {} } });
    report('QW-N1: kill-switch dispatch.autoLane=false gives the old result (no lane, the old note)',
      !f4.lane && out.length === 1 && /^--lane not given and none guessed/.test(out[0]), JSON.stringify({ f4, out }));
    const lpl = await imp('lane-plan.mjs');
    const inf = lpl.inferTaskLane({ id: t81.id, title: t81.title, meta: { track: t81.track }, root: studio, autoLane: {} });
    report('QW-N1: the Line Producer\'s lane pass lanes a test-named task already on the board the same way',
      inf?.lane === ex.autoLane[t81.id] && inf.from.includes('test'), JSON.stringify(inf));
  }

  // ---- U-1217l: no session on a task queued for or riding in a train ----
  {
    const state = path.join(tmpRoot, 'state');
    const rq = fx.board.queuedRestart;
    const rd = fx.board.riding;
    fs.mkdirSync(path.join(state, 'train'), { recursive: true });
    fs.mkdirSync(path.join(state, 'locks'), { recursive: true });
    fs.writeFileSync(path.join(state, 'train', `${engine}-queue.json`), JSON.stringify([{ task: rq.task, branch: rq.branch, at: '2026-12-17T04:26:41Z' }, { task: 'T-921', branch: 'b/921' }]));
    fs.writeFileSync(path.join(state, 'locks', `${engine}-train.lock`), JSON.stringify({ pid: process.pid, id: rd.train, lanes: [rd.task] }));
    const place = (t) => dg.trainPlace(t, { stateDir: state });
    const sigs = [];
    const deps = (events = []) => ({ cfg: ON, place, events, signal: (n, m) => sigs.push({ n, ...m }) });
    const q1 = dg.queuedRefusal({ task: rq.task, agent: rq.agent, deps: deps() });
    const q2 = dg.queuedRefusal({ task: rd.task, agent: 'porter-x', deps: deps() });
    report('QW-U1217l: a start on a task queued for a train is refused with a reason (replay: the refresh that restarted a queued task)',
      q1?.where === ex.refused[rq.task] && /queued for the next train/.test(q1.why), JSON.stringify(q1));
    report('QW-U1217l: a start on a task riding in a running train is refused with a reason naming the train',
      q2?.where === ex.refused[rd.task] && q2.why.includes(rd.train), JSON.stringify(q2));
    dg.queuedRefusal({ task: rq.task, agent: rq.agent, deps: deps() });
    report('QW-U1217l: refused_already_queued carries task, where, train and agent, once per task, place and train',
      sigs.length === 2 && sigs[0].n === 'refused_already_queued' && sigs[0].task === rq.task && sigs[0].where === 'queued' && sigs[0].agent === rq.agent
        && sigs[1].train === rd.train, JSON.stringify(sigs));
    const back = [{ type: `task.train.${engine}.queued`, task: 'T-921' }, { type: 'task.paused', task: 'T-921', msg: 'Handed back T-921: red', meta: { handBackCause: 'own-tests' } }];
    const ran = [{ type: `task.train.${engine}.queued`, task: 'T-921' }, { type: 'task.paused', task: 'T-921', msg: 'Handed back T-921: The claim ran out. Last heard 4 min ago.' }];
    report('QW-U1217l: a hand-back the train gave (a red: meta.handBackCause) may start while its branch stays queued',
      dg.queuedRefusal({ task: 'T-921', deps: deps(back) }) === null, '');
    report('QW-U1217l: a claim that ran out after queueing is no hand-back: still refused',
      dg.queuedRefusal({ task: 'T-921', deps: deps(ran) })?.where === 'queued', '');
    report('QW-U1217l: kill-switch dispatch.refuseQueued=false lets the start through (the old result)',
      dg.queuedRefusal({ task: rq.task, deps: { ...deps(), cfg: { ...ON, refuseQueued: false } } }) === null, '');
    const sg = await imp('start-gate.mjs');
    const gdeps = { autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [], exhaustedUntil: () => null, spendBreaker: () => null };
    const g = sg.startGate({ role: 'builder', byHand: true, task: rq.task, deps: { ...gdeps, queuedRefusal: (o) => dg.queuedRefusal({ ...o, deps: deps() }) } });
    const g2 = sg.startGate({ role: 'builder', byHand: true, task: 'T-930', deps: { ...gdeps, queuedRefusal: (o) => dg.queuedRefusal({ ...o, deps: deps() }) } });
    report('QW-U1217l: the start gate (agent start, the supervisor, the Line Producer\'s routes) refuses the queued task, even by hand, and lets another start',
      g.allow === false && g.reasons.some((x) => /queued for the next train/.test(x)) && g2.allow === true, JSON.stringify({ g, g2 }));
    const f = { ...replayFacts(fx), inTrain: { 'T-940': 'a train' }, holds: {}, lanes: { unscoped: [] },
      tasks: [{ id: 'T-940', role: 'builder', priority: 'P1', meta: {}, type: 'change', state: 'ready' }, { id: 'T-941', role: 'builder', priority: 'P1', meta: {}, type: 'change', state: 'ready' }] };
    const pq = lp.linePlan(f);
    const ph = lp.linePlan({ ...f, handbacks: new Set(['T-940']) });
    report('QW-U1217l: the Line Producer\'s picker skips a ready task in a train (refused_already_queued) unless it is a hand-back',
      pq.skipWhy?.['T-940'] === 'refused_already_queued' && !pq.order.includes('T-940') && pq.order.includes('T-941') && ph.order.includes('T-940'),
      JSON.stringify({ pq: pq.order, ph: ph.order }));
  }
}
