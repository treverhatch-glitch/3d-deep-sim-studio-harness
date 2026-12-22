#!/usr/bin/env node
/**
 * qa/verify-pr0a-p0-refine.mjs — the post-land check never closes a red without a bisect or a quarantine with a real fix
 * task, and the parts around it: quarantine authority, the clear command, sessions beside a full run, the ladder's one
 * cap, the train pause, the visual step beside the train, the stall guard's live process list. Real functions on scratch
 * studios and scratch git repos; only the land command, the memory figures and (outside 2.6) the board command stand in.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr0a-p0-refine-'));
const EVENTS = path.join(tmp, 'events.jsonl');
process.env.AGENT_EVENTS_FILE = EVENTS;
const imp = (rel, root = ROOT) => import(pathToFileURL(path.join(root, rel)).href);
const J = (x) => JSON.stringify(x);
const read = (f) => fs.readFileSync(f, 'utf8');
const events = (part) => (fs.existsSync(EVENTS) ? read(EVENTS).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter((e) => J(e).includes(part));
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

let pass = 0;
let total = 0;
let notRun = 0;
async function check(id, what, fn) {
  total += 1;
  let ok = false;
  let detail = '';
  try { [ok, detail] = await fn(); } catch (e) { detail = e.stack; }
  if (ok) pass += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${detail}`}`);
}
const skip = (id, why) => { notRun += 1; console.log(`SKIP ${id}: ${why}`); };

const GIT_ENV = { ...process.env };
for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(GIT_ENV, { [`GIT_${who}_NAME`]: 't', [`GIT_${who}_EMAIL`]: 't@example.invalid' });
const git = (cwd, ...a) => String(spawnSync('git', a, { cwd, env: GIT_ENV, encoding: 'utf8', windowsHide: true, timeout: 30000 }).stdout).trim();
const T = await imp('harness/two-phase.mjs');
const S = await imp('harness/two-phase-state.mjs');
const Q = await imp('harness/engine-quarantine.mjs');

let made = 0;
/** A scratch studio and an engine repo with n separable lanes landed; lane k adds f<k>.txt. */
function fixture({ n = 28, quarantine = [] } = {}) {
  made += 1;
  const root = path.join(tmp, `s${made}`);
  const repo = path.join(tmp, `r${made}`);
  for (const d of ['studio', '.studio/engine', '.studio/locks', '.studio/agents']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const cfg = { twoPhase: { on: true, maxUnverified: 1, medianStepMin: 20, buildOnRed: false, revert: 'propose' }, quarantine };
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), J({ engines: { unity: cfg } }));
  fs.writeFileSync(path.join(root, 'studio', 'NEXT.md'), '# Next\n\n- [ ] **T-900** [P2] A fix\n');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (name) => {
    fs.writeFileSync(path.join(repo, name), name);
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '--no-verify', '-m', name);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const base = commit('base.txt');
  const lanes = [];
  for (let i = 1, before = base; i <= n; i += 1) {
    const sha = commit(`f${i}.txt`);
    lanes.push({ task: `T-${200 + i}`, before, prefix: sha, head: sha });
    before = sha;
  }
  const tip = lanes.at(-1)?.head || base;
  const f = { root, repo, cfg, base, tip, lanes, commit, calls: [], tasks: 0 };
  f.save = (x = {}) => S.saveState(root, 'unity', {
    entries: [{ train: 'tr-1', at: new Date().toISOString(), from: base, to: tip, merge: tip, deferred: ['play-rest'], lanes, bisect: true }],
    verify: null, hold: null, pending: null, history: [], ...x,
  });
  f.redRow = (tests) => ({ k: n, commit: tip, status: 'red', failures: tests, redStages: [] });
  f.state = () => S.readState(root, 'unity');
  f.file = ({ title }) => {
    f.tasks += 1;
    fs.appendFileSync(path.join(root, 'studio', 'NEXT.md'), `- [ ] **T-${950 + f.tasks}** [P0] ${title}\n`);
    return { id: `T-${950 + f.tasks}` };
  };
  // The land command: red with `tests` on every commit that holds lane `guilty`'s file.
  f.land = (guilty, tests, extra = {}) => async ({ branch }) => {
    f.calls.push(branch);
    const bad = git(repo, 'ls-tree', '--name-only', branch).split('\n').includes(`f${guilty}.txt`);
    return bad ? { status: 'red', text: '[post-land] red\n', failures: tests, report: null, ...extra } : { status: 'pass', text: '[post-land] green\n', report: null };
  };
  f.tick = (land, o = {}) => T.twoPhaseTick({
    root, engine: 'unity', cfg, repo, target: 'main', queued: 0, id: o.id || 'tr-x', secondGateFree: Boolean(o.secondGateFree),
    deps: { land, createTask: f.file, afterPostVerdict: async () => ({}), signal: () => {}, ...o.deps },
  });
  f.quarantined = () => Q.activeQuarantine(root, 'unity');
  f.save();
  return f;
}
const heldOn = (f, task) => f.state().hold?.kind === 'revert-proposed' && f.state().hold.task === task;

async function redTip() {
  await check('1.1', 'over budget with a second gate free and no startGate2Bisect: a real bisect pins the guilty lane, nothing is passed', async () => {
    const f = fixture();
    const r = await f.tick(f.land(20, ['Suite.A']), { secondGateFree: true });
    return [r.go === false && heldOn(f, 'T-220') && f.calls.length > 4 && !f.state().verify?.gate2Bisect, J({ r, calls: f.calls.length, hold: f.state().hold })];
  });
  await check('1.2', 'a red an older version closed with gate2Bisect is not reused as finished: it is bisected', async () => {
    const f = fixture({ n: 6 });
    f.save({ verify: { tip: f.tip, results: [f.redRow(['Suite.A'])], terminated: true, open: false, gate2Bisect: true } });
    const due = S.verifyDue({ st: f.state(), tp: { maxUnverified: 9 }, tip: f.tip });
    const r = await f.tick(f.land(2, ['Suite.A']));
    return [due.due === true && !r.reused && heldOn(f, 'T-202') && f.calls.length >= 1, J({ due, r })];
  });
  await check('1.3', 'a train that died in the middle of a bisect: the next one goes on with it', async () => {
    const f = fixture({ n: 6 });
    f.save({ verify: { tip: f.tip, results: [f.redRow(['Suite.A'])] } });
    const r = await f.tick(f.land(5, ['Suite.A']));
    return [!r.reused && heldOn(f, 'T-205'), J(r)];
  });
  await check('1.4', 'over budget and the build itself is red: bisected, not hidden behind a quarantine', async () => {
    const f = fixture();
    const report = { postLand: { status: 'red', failures: ['Suite.A'], redStages: ['build'] } };
    await f.tick(f.land(3, ['Suite.A'], { report }));
    return [heldOn(f, 'T-203') && f.quarantined().length === 0 && f.tasks === 0 && events('no test to quarantine').length > 0, J(f.state().hold)];
  });
}

async function quarantine() {
  await check('2.1', 'more red tests than one train may quarantine: the train holds, nothing is quarantined, no task, the event has the counts', async () => {
    const f = fixture();
    const r = await f.tick(f.land(1, ['S.A', 'S.B', 'S.C', 'S.D']));
    const ev = events('whole-suite-red').find((e) => e.meta?.failing === 4 && e.meta.quarantined === 0);
    return [r.go === false && f.state().hold?.kind === 'whole-suite-red' && !f.quarantined().length && !f.tasks && Boolean(ev), J({ r, ev })];
  });
  await check('2.2', 'at the cap: quarantined with a fix task on the board, the skipped bisect is an event, trains go on', async () => {
    const f = fixture();
    const r = await f.tick(f.land(1, ['S.A', 'S.B', 'S.C']));
    const again = await f.tick(f.land(1, ['S.A', 'S.B', 'S.C']));
    const q = f.quarantined();
    return [r.go && r.quarantined && q.length === 3 && q.every((e) => e.task === r.task) && read(path.join(f.root, 'studio/NEXT.md')).includes(`**${r.task}**`)
      && events('bisect-skipped').some((e) => e.meta.task === r.task && e.meta.quarantined === 3) && again.reused && f.calls.length === 1, J({ r, again })];
  });
  await check('2.3', 'a fix task that is not on the board: no quarantine, the train holds', async () => {
    const f = fixture();
    const r = await f.tick(f.land(1, ['S.A']), { deps: { createTask: () => 'T-404' } });
    return [r.go === false && f.state().hold?.kind === 'quarantine-refused' && !f.quarantined().length, J(r)];
  });
  await check('2.4', 'addQuarantine: the over-budget rule and a task open no door, a worker is refused with or without them', async () => {
    const f = fixture({ n: 1 });
    const env = { STUDIO_LOCK_OWNER: 'builder-3' };
    const r = await Q.addQuarantine(f.root, 'unity', { test: 'S.A', why: 'x', by: 'builder-3', rule: 'bisect_over_budget', task: 'T-900', env });
    return [r.ok === false && /Refused/.test(r.message) && !f.quarantined().length, J(r)];
  });
  await check('2.5', 'quarantineBisectOverBudget: refused when the post-land record holds no red of that tip naming the tests', async () => {
    const f = fixture({ n: 1 });
    const ask = (tests) => Q.quarantineBisectOverBudget({ root: f.root, tests, tip: f.tip, train: 'tr-x', estimatedBisectMin: 100, maxMin: 90, createTask: f.file });
    const none = await ask(['S.A']);
    f.save({ verify: { tip: f.tip, results: [f.redRow(['S.A', 'S.C'])] } });
    const other = await ask(['S.B']);
    const real = await ask(['S.A']);
    return [!none.ok && !other.ok && real.ok && f.tasks === 1 && f.quarantined().length === 1, J({ none, other, real })];
  });
  await check('2.6', 'the board command files the fix task for real (a copy of the harness as its own studio)', async () => {
    const copy = path.join(tmp, 'copy');
    for (const d of ['harness', 'scripts', 'studio', 'qa', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(copy, d), { recursive: true });
    git(copy, 'init', '-q', '-b', 'main'); git(copy, 'add', '-A'); git(copy, 'commit', '-q', '--no-verify', '-m', 'copy');
    const code = `const b = await import(${J(pathToFileURL(path.join(copy, 'harness/bisect-budget.mjs')).href)});`
      + `const o = b.openBisectFixTask(${J(copy)}, { tests: ['S.A'], failureMessages: ['expected 42'], train: 'tr-1' });`
      + `console.log(JSON.stringify({ task: o.task, why: o.why, on: b.taskOnBoard(${J(copy)}, o.task) }));`;
    const env = { ...process.env, AGENT_EVENTS_FILE: path.join(copy, 'ev.jsonl') };
    const p = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: copy, env, encoding: 'utf8', windowsHide: true, timeout: 90000 });
    const o = JSON.parse(p.stdout.trim().split('\n').pop());
    return [Boolean(o.task) && o.on === true && read(path.join(copy, 'studio/handoffs', `${o.task}.md`)).includes('expected 42'), p.stdout + p.stderr];
  });
  await check('2.7', 'the next tip red on the same quarantined test: its fix task is reused, no second one', async () => {
    const f = fixture();
    const first = await f.tick(f.land(1, ['S.A']));
    const st = f.state();
    const head = f.commit('f29.txt');
    st.entries.push({ train: 'tr-2', at: new Date().toISOString(), from: f.tip, to: head, merge: head, deferred: ['play-rest'],
      lanes: [{ task: 'T-229', before: f.tip, prefix: head, head }], bisect: true });
    S.saveState(f.root, 'unity', st);
    const r = await f.tick(f.land(1, ['S.A']), { id: 'tr-y' });
    return [r.go && r.quarantined && r.task === first.task && f.tasks === 1 && f.calls.length === 2, J({ first, r })];
  });
}

async function clear() {
  const entry = (test, task) => ({ test, by: 'x', why: 'y', at: new Date().toISOString(), until: new Date(Date.now() + 36e5).toISOString(), ...(task ? { task } : {}) });
  const held = (f, tests) => f.save({ hold: { at: 'x', kind: 'capped', why: 'w' }, verify: { tip: f.tip, results: [f.redRow(tests)] } });
  await check('3.1', 'quarantined with a fix task: clear --why alone moves the verified mark; without --why nothing changes', async () => {
    const f = fixture({ n: 2, quarantine: [entry('S.A', 'T-900')] });
    held(f, ['S.A']);
    const bare = await S.clearRecord(f.root, 'unity', { by: 'p' });
    const kept = f.state();
    const r = await S.clearRecord(f.root, 'unity', { by: 'p', why: 'known' });
    const st = f.state();
    const t = await f.tick(f.land(1, ['S.A']));
    return [!bare.ok && kept.hold && kept.entries.length === 1 && r.ok && r.advanced && !st.hold && !st.entries.length
      && st.history.at(-1).verifiedTo === f.tip && t.go && !f.calls.length, J({ bare, r, t })];
  });
  await check('3.2', 'quarantined with no fix task: refused until --accept-quarantined-risk', async () => {
    const f = fixture({ n: 2, quarantine: [entry('S.A', 'T-900'), entry('S.B')] });
    held(f, ['S.A', 'S.B']);
    const no = await S.clearRecord(f.root, 'unity', { by: 'p', why: 'known' });
    const kept = f.state().hold && f.state().entries.length === 1;
    const yes = await S.clearRecord(f.root, 'unity', { by: 'p', why: 'known', acceptRisk: true });
    return [!no.ok && /accept-quarantined-risk/.test(no.message) && kept && yes.ok && yes.advanced && !f.state().entries.length, J({ no, yes })];
  });
  await check('3.3', 'a red with a test nobody quarantined: the hold clears, the landings stay unverified', async () => {
    const f = fixture({ n: 2, quarantine: [entry('S.A', 'T-900')] });
    held(f, ['S.A', 'S.Z']);
    const r = await S.clearRecord(f.root, 'unity', { by: 'p', why: 'x' });
    return [r.ok && !r.advanced && !f.state().hold && f.state().entries.length === 1, J(r)];
  });
  if (!/accept-quarantined-risk/.test(read(path.join(ROOT, 'harness/two-phase.mjs')))) {
    skip('3.4', 'harness/two-phase.mjs does not call clearHold of two-phase-state.mjs yet (the lead wires it)');
    return;
  }
  await check('3.4', 'the command itself: node harness/two-phase.mjs clear refuses, then clears with the flag', async () => {
    const f = fixture({ n: 2, quarantine: [entry('S.A')] });
    held(f, ['S.A']);
    const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'harness/two-phase.mjs'), 'clear', '--by', 'p', '--why', 'k', ...a],
      { cwd: f.root, env: { ...process.env, STUDIO_MAIN_ROOT: f.root }, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const no = run();
    const kept = Boolean(f.state().hold);
    const yes = run('--accept-quarantined-risk');
    return [no.status === 1 && kept && yes.status === 0 && !f.state().entries.length, no.stderr + yes.stdout + yes.stderr];
  });
}

async function fullRun() {
  const R = await imp('harness/stage-reserve.mjs');
  const env = { STUDIO_TEST_LIVE_MEM: '1' };
  const f = fixture({ n: 1 });
  const lock = (name, x) => fs.writeFileSync(path.join(f.root, '.studio/locks', name), typeof x === 'string' ? x : J(x));
  const train = (x) => lock('unity-train.lock', { pid: process.pid, at: Date.now(), id: 'tr-f', stage: 'land', ramGb: 12, ...x });
  const task = (n, owner) => lock(`task_T-${n}.x.lock`, { key: `task:T-${n}`, owner, expiresAt: new Date(Date.now() + 36e5).toISOString() });
  const agent = (name, x) => fs.writeFileSync(path.join(f.root, '.studio/agents', `${name}.json`), J(x));
  const ask = (gb, role = 'builder') => R.launchGuardNow({ root: f.root, env, role,
    deps: { signal: () => {}, headroom: () => ({ availRamGb: gb, commitApplies: false }) } });
  await check('4.1', 'beside a full run a session needs measured free RAM for the run\'s reserve and 1 GB for itself, whatever its role', async () => {
    train({ full: { why: 'due' } });
    const got = [ask(12.9), ask(13.1), ask(13.1, 'unity-editor'), ask(null)];
    return [J(got.map((g) => g.ok)) === '[false,true,true,false]' && got[3].reason === 'unknown_ram', J(got)];
  });
  await check('4.2', 'a full run is what the train wrote on its lock, not a stage name with "full" in it', async () => {
    train({ stage: 'full rules run', full: null });
    const named = R.landStageNow(f.root, { env });
    train({ full: { why: 'due' } });
    const real = R.landStageNow(f.root, { env });
    return [named.fullRun === false && real.fullRun === true, J({ named, real })];
  });
  await check('4.3', 'the cap counts builders\' task locks: a reviewer, a producer and an ended session do not fill it, a third builder does', async () => {
    agent('rev', { role: 'reviewer', status: 'running' }); agent('prod', { role: 'producer', status: 'running' });
    agent('old', { role: 'builder', status: 'done', endedAt: new Date().toISOString() });
    ['rev', 'prod', 'old', 'b1', 'b2'].forEach((o, i) => task(i + 1, o));
    const two = [R.activeBuildersCount(f.root), ask(30)];
    task(9, 'b3');
    const three = [R.activeBuildersCount(f.root), ask(30)];
    return [two[0] === 2 && two[1].ok && three[0] === 3 && three[1].reason === 'full_run_builder_cap', J({ two, three })];
  });
  await check('4.4', 'a task lock that cannot be read: the count is unknown and no session starts', async () => {
    lock('task_T-9.x.lock', '{ broken');
    const g = ask(30);
    return [R.activeBuildersCount(f.root) === null && g.ok === false && g.reason === 'unknown_builders', J(g)];
  });
}

async function ladder() {
  const L = await imp('harness/post-land-ladder.mjs');
  const G = await imp('harness/game-config-check.mjs');
  const X = await imp('harness/config-registry.mjs');
  const f = fixture({ n: 1 });
  const two = (x) => ({ twoPhase: { on: true, ...x } });
  await check('5.1', 'one cap everywhere: 20 by default, the smaller of ladder.cap and maxUnverifiedLandings, also with the ladder off', async () => {
    const caps = [{}, { maxUnverifiedLandings: true }, { maxUnverifiedLandings: 6, ladder: { cap: 9 } }, { maxUnverifiedLandings: 9, ladder: { cap: 6 } }].map((x) => L.effectiveCap(two(x)));
    const off = two({ maxUnverified: 15, maxUnverifiedLandings: 6, ladder: false });
    const sizes = [L.liveTwoPhase(f.root, 'unity', off).maxUnverified, L.readLadder(f.root, 'unity', two({ maxUnverified: 15, maxUnverifiedLandings: 6 })).size];
    return [J(caps) === '[20,20,6,6]' && J(sizes) === '[6,6]' && L.ladderOf(off).cap === 6, J({ caps, sizes })];
  });
  await check('5.2', 'a bad maxUnverifiedLandings, twoPhase, stall or timedOutTtlMin value is a config error, and a good config has none', async () => {
    const frag = (await X.loadFragments()).filter((x) => x.id === 'train');
    const bad = X.validateConfig({ stall: { testMaxMin: 'x' }, engines: { a: { ...two({ maxUnverifiedLandings: 25, ladder: { cap: 21 } }), rules: { timedOutTtlMin: -1 } } } }, frag);
    const good = X.validateConfig({ stall: { testMaxMin: 90 }, engines: { a: { ...two({ maxUnverifiedLandings: 20, ladder: false }), rules: { timedOutTtlMin: 0 } } } }, frag);
    fs.writeFileSync(path.join(f.root, 'studio/game.json'), J({ engines: { unity: two({ maxUnverifiedLandings: 'ten' }) } }));
    const file = G.checkGameConfigFile(f.root).errors;
    const note = L.ladderOf(two({ maxUnverifiedLandings: 'ten' })).notes;
    return [bad.length === 4 && !good.length && file.some((e) => /maxUnverifiedLandings/.test(e)) && note.length === 1, J({ bad, good, file, note })];
  });
}

async function pause() {
  const P = await imp('harness/train-pause.mjs');
  const C = await imp('harness/engine-train-control.mjs');
  const f = fixture({ n: 1 });
  const at = (now) => C.engineAutoState(f.root, 'unity', { env: {}, now });
  const t0 = Date.now();
  const o = { engine: 'unity', by: 'owner', env: {}, now: t0, emit: () => {} };
  await check('6.1', 'a pause stops the next automatic start at once though nothing landed, ends by itself, and resume ends it', async () => {
    const set = await P.setPauseAfterLand(f.root, { ...o, why: 'upgrade', maxHours: 4 });
    const states = [at(t0 + 1000), at(t0 + 5 * 3600000)].map((x) => x.on);
    const res = await P.resumePauseAfterLand(f.root, o);
    return [set.ok && J(states) === '[false,true]' && res.ok && res.cleared && at(t0 + 1000).on, J({ set, states, res })];
  });
  await check('6.2', 'a pause never shortens an off with no end, and an older version\'s armed record still blocks', async () => {
    await C.setEngineAuto(f.root, { ...o, on: false, why: 'long', keep: true });
    const kept = await P.setPauseAfterLand(f.root, o);
    const later = at(t0 + 5 * 3600000).on;
    await P.resumePauseAfterLand(f.root, o);
    fs.writeFileSync(P.pauseAfterLandFile(f.root), J({ state: 'armed', by: 'x', maxHours: 4, armedAt: new Date(t0).toISOString() }));
    return [kept.kept && later === false && !at(t0 + 1000).on && at(t0 + 5 * 3600000).on, J({ kept, later })];
  });
}

async function visual() {
  const seen = async (guilty, part, afterPostVerdict) => {
    const f = fixture({ n: 2 });
    const r = await Promise.race([f.tick(f.land(guilty, ['S.A']), { deps: { afterPostVerdict } }), wait(20000).then(() => 'blocked')]);
    const failed = () => events('visual-failed').filter((e) => e.msg.includes(part)).length;
    for (let i = 0; i < 100 && part && !failed(); i += 1) await wait(50); // the step runs beside the tick
    return { r, failed: part ? failed() : 0 };
  };
  await check('7.1', 'a visual step that never ends does not hold the train, after a green or a red check', async () => {
    const never = () => new Promise(() => {});
    const got = [await seen(99, '', never), await seen(1, '', never)];
    return [got[0].r.go === true && got[1].r.go === false, J(got)];
  });
  await check('7.2', 'a visual step that fails (rejects or throws) is an event', async () => {
    const a = await seen(99, 'camera lost', async () => { throw new Error('camera lost'); });
    const b = await seen(99, 'no frames', () => { throw new Error('no frames'); });
    return [a.r.go && a.failed === 1 && b.r.go && b.failed === 1, J({ a, b })];
  });
}

async function stall() {
  const M = await imp('harness/stall.mjs');
  const C = await imp('harness/stall-child-test.mjs');
  await check('8.1', 'the live process list: a real busy child test runner under the session keeps it from a stall', async () => {
    const child = spawn(process.execPath, ['-e', 'for (;;) {}', 'dotnet', 'test'], { stdio: 'ignore', windowsHide: true });
    const agent = `verify-p0-${process.pid}`;
    const now = Date.now();
    const session = { agent, role: 'builder', pid: process.pid, startedAt: new Date(now - 100 * 60000).toISOString() };
    try {
      await wait(300);
      const cwd = fixture({ n: 1 }).root;
      M.clearStall(agent);
      M.observe(session, { cwd, now: now - 100 * 60000, events: [] });
      await wait(11000);
      const v = M.observe(session, { cwd, now, events: [] });
      const kin = C.descendantProcesses(process.pid, C.listOsProcesses()).filter(C.isTestRunnerProc);
      const alone = M.observe(session, { cwd, now, events: [], listProcs: () => [] });
      return [v.stalled === false && alone.stalled === true && kin.some((p) => p.pid === child.pid), J({ v, alone, kin })];
    } finally { child.kill('SIGKILL'); M.clearStall(agent); }
  });
}

try {
  for (const part of [redTip, quarantine, clear, fullRun, ladder, pause, visual, stall]) await part();
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`\nPR0A-P0-REFINE verify summary: ${pass}/${total} PASS${notRun ? `, ${notRun} not run` : ''}`);
process.exit(pass === total ? 0 : 1);
