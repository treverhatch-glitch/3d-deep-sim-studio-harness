#!/usr/bin/env node
/**
 * qa/verify-pb-03-postland.mjs — the check after a landing does not block the only gate: a tip that holds only more land
 * records takes over the verdict, a bisect runs the red tests by name within a limit and asks the likely landing first, a
 * queued priority train goes first once, a revert conflict holds the guilty task and not the trains, a flaky test starts
 * no bisect, and the ladder moves by its rule. The post-land tick, git and the state files are real; the land command is
 * a stand-in that reads the tree it was given.
 *   node qa/verify-pb-03-postland.mjs [--root <checkout>]     Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pb03-'));
process.env.AGENT_EVENTS_FILE = path.join(T, 'events.jsonl');
process.env.STUDIO_ENGINE_TARGET_RED_TASK = 'off';
const { checker, git, imp, write } = await import('./verify-pb-02-eject.mjs');
const tp = await imp('harness/two-phase.mjs');
const ladder = await imp('harness/post-land-ladder.mjs');
const { ok, end } = checker();

const RED = 'Game.Tests.Fees.Charge';
const MIN = 60000;
const files = (R, ref) => git(R, 'ls-tree', '-r', '--name-only', ref).split('\n');
let m = 0;

/**
 * n landings of one lane each on a target; lanes: { <k>: { file: text } } what lane k changes. land(o) answers a run from
 * the files of its tree. Every run is noted: { named, minutes, limit, ref files }.
 */
function world({ n = 2, lanes = {}, cfg = {}, redIf = 'bad.txt', base = {}, tests = [RED], report = {}, land = null, gapBefore = -1 } = {}) {
  m += 1;
  const S = path.join(T, `studio-${m}`);
  const R = path.join(T, `repo-${m}`);
  const unity = { twoPhase: { on: true, maxUnverified: 1, buildOnRed: false, ...cfg.twoPhase }, ...cfg.engine };
  write(S, 'studio/game.json', JSON.stringify({ engines: { unity } }));
  write(S, 'studio/NEXT.md', '- [ ] **T-900** [P0] an open fix\n');
  write(R, 'base.txt', 'base\n');
  for (const [f, t] of Object.entries(base)) write(R, f, t);
  git(R, 'init', '-q', '-b', 'main'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'base');
  const entries = [];
  const landLane = (k, more = lanes[k] || {}) => {
    const task = `T-${k + 1}`;
    const from = git(R, 'rev-parse', 'main');
    git(R, 'checkout', '-q', '-b', `feat/${task}-${m}`, 'main');
    for (const [f, t] of Object.entries({ [`${task}.txt`]: 'x\n', ...more })) write(R, f, t);
    git(R, 'add', '-A'); git(R, 'commit', '-qm', task);
    const head = git(R, 'rev-parse', 'HEAD');
    git(R, 'checkout', '-q', 'main'); git(R, 'merge', '-q', '--no-ff', '-m', `land ${task}`, head);
    const merge = git(R, 'rev-parse', 'HEAD');
    write(R, 'qa/land-log.jsonl', `${fs.existsSync(path.join(R, 'qa/land-log.jsonl')) ? fs.readFileSync(path.join(R, 'qa/land-log.jsonl'), 'utf8') : ''}{"landed":"${task}"}\n`);
    git(R, 'add', '-A'); git(R, 'commit', '-qm', `record ${task}`);
    const to = git(R, 'rev-parse', 'HEAD');
    return { train: `tr-${k + 1}`, at: new Date(Date.now() - 1000).toISOString(), from, to, merge, deferred: ['play-rest'],
      lanes: [{ task, agent: null, branch: `feat/${task}-${m}`, head, prefix: merge, before: from }], bisect: true };
  };
  for (let k = 0; k < n; k += 1) {
    if (k === gapBefore) { write(R, 'gap.txt', 'by hand\n'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'a commit by hand'); }
    entries.push(landLane(k));
  }
  const state = path.join(S, '.studio/engine/unity-post-land.json');
  const save = (x) => write(S, '.studio/engine/unity-post-land.json', JSON.stringify({ entries, verify: null, hold: null, pending: null, history: [], ...x }));
  save({});
  const runs = [];
  const reopened = [];
  const logs = [];
  const answer = land || ((o) => {
    const red = files(R, `refs/heads/${o.branch}`).includes(redIf);
    const named = o.env.STUDIO_LAND_RETRY_TESTS ? o.env.STUDIO_LAND_RETRY_TESTS.split(';') : null;
    runs.push({ named, minutes: named ? 3 + 3 : 45, limit: o.timeoutMin || null });
    const facts = Object.fromEntries(tests.map((t) => [t, { message: 'Expected: 1', file: 'Assets/Fees.cs', seconds: 180 }]));
    const ms = (named ? 6 : 45) * MIN;
    const stages = [{ name: 'play', seconds: named ? 180 : 40 * 60 }];
    if (!red) return { status: 'pass', ms, stages, text: '[post-land] green\n', report: { postLand: { status: 'green' } } };
    return { status: 'red', ms, stages, text: '[post-land] red\n', failures: tests, failureFacts: facts, report: { postLand: { status: 'red', failures: tests, ...report } } };
  });
  const tick = async (o = {}) => tp.twoPhaseTick({ root: S, engine: 'unity', cfg: { ...unity, twoPhase: { ...unity.twoPhase, revert: 'auto', ...o.twoPhase } }, repo: R, target: 'main', queued: o.queued ?? 0,
    id: o.id || 'chk', log: (x) => logs.push(String(x)), env: { ...process.env },
    deps: { land: async (x) => answer(x), afterPostVerdict: async () => null, checkRevert: () => ({ status: 'pass', checks: ['rules'] }),
      reopen: (t, note) => { reopened.push({ t, note }); write(S, 'studio/NEXT.md', `- [ ] **T-900** [P0] an open fix\n- [ ] **${t}** [P1] reopened\n`); return true; },
      ...(o.schedule ? { schedule: o.schedule } : {}) } });
  const record = (f = 'qa/land-log.jsonl', text = '{"note":"x"}\n') => { write(R, f, (fs.existsSync(path.join(R, f)) ? fs.readFileSync(path.join(R, f), 'utf8') : '') + text); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'land record'); return git(R, 'rev-parse', 'HEAD'); };
  return { S, R, entries, runs, reopened, logs, tick, record, landLane, save, state: () => tp.readState(S, 'unity'), raw: () => JSON.parse(fs.readFileSync(state, 'utf8')),
    game: () => JSON.parse(fs.readFileSync(path.join(S, 'studio/game.json'), 'utf8')).engines.unity, tip: () => git(R, 'rev-parse', 'main') };
}
const events = () => fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// ---------- a tip that differs by land records only ----------
async function inherit() {
  const red = (w, tip, more = {}) => w.save({ verify: { tip, at: new Date().toISOString(), terminated: true, open: false, verdict: 'red', quarantined: { task: 'T-900', tests: [RED] },
    results: [{ k: 2, commit: tip, status: 'red', failures: [RED], redStages: ['play'], at: new Date().toISOString() }], ...more } });
  const a = world({ lanes: { 0: { 'bad.txt': 'x\n' } } });
  red(a, a.tip());
  const tip = a.record();
  const r = await a.tick();
  ok('PB03-INHERIT-RED', 'a finished red verdict moves to a tip that only adds a land record: no second check, the trains go on', r.go === true && !a.runs.length && a.state().verify.tip === tip, { r, runs: a.runs, v: a.state().verify });
  a.record();
  const again = await a.tick();
  ok('PB03-INHERIT-TWICE', 'and to the next one', again.go === true && !a.runs.length, { again });
  write(a.R, 'Assets/Code.cs', 'class C {}\n'); a.record();
  await a.tick();
  ok('PB03-INHERIT-CODE', 'a tip that also changes code is checked again', a.runs.length > 0, a.runs);

  const g = world({ n: 1 });
  g.save({ history: [{ kind: 'verified', at: new Date().toISOString(), tip: g.entries[0].to }], entries: [] });
  const from = g.tip();
  const to = g.record('docs/land.md', 'landed\n');
  g.save({ history: [{ kind: 'verified', at: new Date().toISOString(), tip: from }], entries: [{ ...g.entries[0], from, to, merge: null }] });
  const gr = await g.tick();
  ok('PB03-INHERIT-GREEN', 'a landing that changed documents only takes over the last green verdict: verified without a run', gr.go === true && !g.runs.length && !g.state().entries.length
    && g.state().history.at(-1).inherited === from, { gr, st: g.state(), to });

  const p = world({ lanes: { 1: { 'bad.txt': 'x\n' } } });
  const t0 = p.tip();
  p.save({ verify: { tip: t0, at: new Date().toISOString(), open: true, results: [{ k: 2, commit: t0, status: 'red', failures: [RED], redStages: ['play'], at: new Date().toISOString() }] } });
  p.record();
  await p.tick();
  ok('PB03-INHERIT-OPEN', 'a bisect under way keeps the red of its tip when a land record joins: every run is a bisect step by name', p.runs.length > 0 && p.runs.every((x) => x.named), p.runs);
  const u = world();
  const t1 = u.tip();
  u.save({ verify: { tip: t1, at: new Date().toISOString(), terminated: true, open: false, verdict: 'red', quarantined: { task: 'T-900', tests: [RED] }, results: [{ k: 2, commit: t1, status: 'red', failures: [RED], redStages: [] }] } });
  write(u.R, 'data/table.json', '{}\n'); git(u.R, 'add', '-A'); git(u.R, 'commit', '-qm', 'a data change');
  await u.tick();
  ok('PB03-INHERIT-UNKNOWN', 'a data file the land script never wrote is no land record: checked', u.runs.length > 0, u.runs);
}

// ---------- the bisect ----------
async function bisect() {
  const a = world({ n: 8, lanes: { 5: { 'bad.txt': 'x\n' } } });
  const r = await a.tick();
  const steps = a.runs.slice(1);
  const minutes = steps.reduce((x, s) => x + s.minutes, 0);
  ok('PB03-BISECT-8', '8 landings, a red test of 3 minutes: every step runs that test by name and the bisect ends under 30 min with the guilty lane reverted', a.reopened[0]?.t === 'T-6' && steps.length > 0
    && steps.every((s) => s.named?.join() === RED) && minutes < 30, { r, steps, minutes, reopened: a.reopened });
  ok('PB03-LIMIT', 'each step is told a limit of twice the test\'s measured time plus the start (2 x 3 min + 5)', steps.every((s) => s.limit === 11) && a.runs[0].limit === null, a.runs);

  const b = world({ n: 8, base: { 'Assets/Fees.cs': 'class Fees {}\n' }, lanes: { 6: { 'bad.txt': 'x\n', 'Assets/Fees.cs': 'class Fees { int x; }\n' } } });
  await b.tick();
  ok('PB03-RANK', 'the landing that alone changed the class under test is asked first: two steps, guilty', b.reopened[0]?.t === 'T-7' && b.runs.length === 3, { runs: b.runs.length, reopened: b.reopened });
  const c = world({ n: 8, base: { 'Assets/Fees.cs': 'class Fees {}\n' }, lanes: { 0: { 'Assets/Fees.cs': 'class Fees { int x; }\n' }, 7: { 'bad.txt': 'x\n' } } });
  await c.tick();
  ok('PB03-RANK-WRONG', 'a wrong guess still ends with the guilty landing, within the step cap plus one', c.reopened[0]?.t === 'T-8' && c.runs.length <= 8, { runs: c.runs.length, reopened: c.reopened, st: c.state().hold });

  let cut = 0;
  const d = world({ n: 4, lanes: { 2: { 'bad.txt': 'x\n' } }, land: (o) => {
    d.runs.push({ named: Boolean(o.env.STUDIO_LAND_RETRY_TESTS), limit: o.timeoutMin || null });
    if (o.env.STUDIO_LAND_RETRY_TESTS) { cut += 1; return { status: 'error', timedOut: true, ms: MIN, why: `timed out after ${o.timeoutMin} min`, text: '' }; }
    const red = files(d.R, `refs/heads/${o.branch}`).includes('bad.txt');
    return red ? { status: 'red', ms: MIN, text: '[post-land] red\n', failures: [RED], report: { postLand: { status: 'red', failures: [RED], redStages: ['play'] } } } : { status: 'pass', ms: MIN, text: '[post-land] green\n', report: { postLand: { status: 'green' } } };
  } });
  for (let i = 0; i < 3 && !d.reopened.length; i += 1) await d.tick();
  ok('PB03-LIMIT-CUT', 'a land script that ignores the names is cut at the limit once; the next steps run whole and the bisect still ends', cut === 1 && d.reopened[0]?.t === 'T-3', { cut, runs: d.runs, reopened: d.reopened });
}

// ---------- a flaky test, a quarantined name in another spelling ----------
async function flaky() {
  const a = world({ n: 4, lanes: { 1: { 'bad.txt': 'x\n' } }, cfg: { engine: { flakyTests: [RED] } } });
  const r = await a.tick();
  const again = await a.tick();
  ok('PB03-FLAKY', 'a tip red twice on a listed flaky test alone: no bisect, no revert, one alert, the trains go on and the landings stay unverified', r.go === true && again.go === true && a.runs.length === 2
    && a.runs.every((x) => !x.named) && !a.reopened.length && a.state().entries.length === 4 && events().some((e) => e.meta?.kind === 'flaky-red'), { r, again, runs: a.runs });
  const F2 = 'Game.Tests.Rain.Falls';
  const b = world({ n: 4, lanes: { 2: { 'bad.txt': 'x\n' } }, tests: [F2, RED], cfg: { engine: { flakyTests: [F2] } } });
  await b.tick();
  ok('PB03-FLAKY-MIXED', 'red on a flaky test and a real one: the bisect follows the real one only', b.reopened[0]?.t === 'T-3' && b.runs.slice(1).every((x) => x.named?.join() === RED), { runs: b.runs, reopened: b.reopened });
  const c = world({ lanes: { 0: { 'bad.txt': 'x\n' } } });
  const tip = c.tip();
  const row = { k: 2, commit: tip, status: 'red', failures: [RED], redStages: ['play'], at: new Date().toISOString() };
  c.save({ verify: { tip, at: new Date().toISOString(), results: [row] }, hold: { kind: 'nobisect', at: new Date().toISOString(), why: 'x' } });
  write(c.S, 'studio/game.json', JSON.stringify({ engines: { unity: { quarantine: [{ test: 'Fees.Charge', by: 'owner', why: 'x', task: 'T-900', at: new Date().toISOString(), until: '2099-01-01T00:00:00Z' }] } } }));
  const { clearRecord } = await imp('harness/two-phase-state.mjs');
  const cl = await clearRecord(c.S, 'unity', { by: 'owner', why: 'the fix is on the board' });
  ok('PB03-CLEAR-NAME-RULE', 'two-phase clear covers a red by the judge\'s name rule (Fees.Charge is Game.Tests.Fees.Charge)', cl.ok && cl.advanced, cl);
}

// ---------- preempt, resume, conflict ----------
async function gateFree() {
  const a = world({ n: 1 });
  const schedule = { queue: [{ task: 'T-50' }], priorityOf: () => 1, isHeld: () => false, signal: () => {}, runningStages: [], upgradeLockActive: false };
  const first = await a.tick({ queued: 1, schedule });
  const runs1 = a.runs.length;
  const second = await a.tick({ queued: 1, schedule });
  ok('PB03-PREEMPT', 'a queued priority train goes before a due check, once; the check runs at the next train', first.go === true && Boolean(first.preempted) && runs1 === 0 && second.go === true && a.runs.length === 1 && !a.state().entries.length, { first, second, runs: a.runs });

  // A commit by hand between the landings: the later lanes cannot come off with the guilty one in one revert.
  const conflict = () => world({ n: 3, gapBefore: 2, base: { 'Assets/Fees.cs': 'one\ntwo\nthree\n' }, lanes: { 0: { 'Assets/Fees.cs': 'one\nBAD\nthree\n', 'bad.txt': 'x\n' }, 1: { 'Assets/Fees.cs': 'one\nBAD and more\nthree\n' }, 2: { 'other.txt': 'x\n' } } });
  const c = conflict();
  const r = await c.tick();
  const q = c.game().quarantine || [];
  ok('PB03-CONFLICT', 'a revert that conflicts with later work holds the guilty task, not the trains: it is reopened, its test is quarantined with that task, the trains go on', r.go === true && !c.state().hold && c.reopened[0]?.t === 'T-1'
    && q.length === 1 && q[0].task === 'T-1' && q[0].rule === 'revert_conflict' && q[0].test === RED, { r, hold: c.state().hold, q, reopened: c.reopened, logs: c.logs.slice(-5) });
  const e = conflict();
  write(e.S, 'studio/game.json', JSON.stringify({ engines: { unity: { ...e.game(), quarantineMax: 1, quarantine: [{ test: 'X.Y.Z', by: 'owner', why: 'x', at: new Date().toISOString(), until: '2099-01-01T00:00:00Z' }] } } }));
  const re = await e.tick();
  ok('PB03-CONFLICT-CAP', 'when its test may not be quarantined (the studio\'s cap) the trains hold with the reason, as before', re.go === false && e.state().hold?.kind === 'revert-failed', { re, hold: e.state().hold });
}

// ---------- the ladder ----------
async function ladderSteps() {
  const S = path.join(T, 'ladder');
  const cfg = { twoPhase: { on: true, maxUnverified: 6 } };
  write(S, 'studio/game.json', JSON.stringify({ engines: { unity: cfg } }));
  const { classifyRed } = await imp('harness/infra-red.mjs');
  const oom = classifyRed({ tail: 'd3d12: Failed to evict enough memory\nCrash!!!', exit: 122, failures: [] });
  const said = [];
  const step = (verdict, train) => ladder.ladderStep({ root: S, engine: 'unity', cfg, verdict, check: `c-${train}`, trains: [train], deps: { signal: () => {}, log: (x) => said.push(x) } });
  const all = [step('green', 'tr-1'), step('red_pinned', 'tr-2'), step('red_unpinned', 'tr-3'), step(oom.infra ? 'infra' : 'missed', 'tr-4'), step('missed', 'tr-5')].map((r) => r.delta);
  ok('PB03-LADDER', 'green +2, pinned 0, unpinned -2, a GPU out of memory (exit 122) 0, a missed bug -2', all.join() === '2,0,-2,0,-2', { all, oom });
  ok('PB03-LADDER-LOG', 'each step is logged with its verdict, its sizes and its train ids', said.length === 5 && /green \+2: 6 -> 8 \(check c-tr-1; trains tr-1\)/.test(said[0]) && said.every((x, i) => x.includes(`trains tr-${i + 1}`)), said);
  const kept = JSON.parse(fs.readFileSync(ladder.ladderFile(S, 'unity'), 'utf8')).steps;
  ok('PB03-LADDER-CAP', 'the cap is 20', ladder.nextSize(20, 'green', { step: 2, cap: ladder.effectiveCap(cfg), min: 2 }).next === 20 && kept.every((s) => s.trains.length === 1), kept);
}

try {
  await inherit();
  await bisect();
  await flaky();
  await gateFree();
  await ladderSteps();
} finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
end('PB-03');
