/**
 * qa/selftest-qw-wired-m2.mjs: the queue-shaping and hold modules are called by the real engine train (unit qw-wired-m2).
 * Real trains in a stand-in engine studio (git repos under tmpRoot, a land stub that lands by merge, stand-in rules
 * checks): the board's priority boards a priority lane before a lone red-hand-back lane; an overseer window with no
 * decision holds the one lane tied to the failing tests instead of the search; a lane the by-name narrowing leaves out
 * is held before the check runs on and stays out of the next train; a lane queued 30 hours ago is merged with the target
 * (or handed back with its conflict or compile red) before it boards, a 2-hour lane is untouched. Each kill-switch
 * (engines.<x>.batchPriority, loneOverlapHold, leftOutHold, staleLaneHours) gives the old behaviour. Needs git 2.38+.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

const HOUR = 3600000;

export async function selftest({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const T = path.join(tmpRoot, `qwm2-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const st = studio({ dir, tmpRoot, T, g, ident });
  await rankPure({ dir, guard, T });
  await n5({ st, guard });
  await lib008({ st, guard });
  await h1216d({ st, guard });
  await u1216a({ st, guard, g });
}

/** laneRank on its own: priority from the board, unblocks from the holds' --after chains, null without a board or when off. */
async function rankPure({ dir, guard, T }) {
  const Q = await import(pathToFileURL(path.join(dir, 'harness', 'train-qw.mjs')).href);
  const R = path.join(T, 'rank');
  write(R, 'studio/task-holds.json', JSON.stringify({ tasks: { 'T-030': { after: ['T-023'] }, 'T-031': { after: ['T-030'] } } }));
  const board = { inProgress: [], backlog: ['T-022', 'T-023', 'T-030', 'T-031'].map((id, i) => ({ id, priority: i ? 'P2' : 'P1' })), done: [] };
  const said = [];
  const loaded = await Q.rankReady();
  const rk = Q.laneRank(R, board, {}, (m) => said.push(m));
  const none = Q.laneRank(R, null, {}, (m) => said.push(m));
  const off = Q.laneRank(R, board, { batchPriority: false });
  await guard('QW-N5w: laneRank reads priority from the board and counts the open tasks waiting down an --after chain', () => [
    loaded && rk('T-022').priority === 'P1' && rk('T-022').unblocks === 0 && rk('T-023').unblocks === 2 && rk('T-030').unblocks === 1
      && none === null && off === null && said.some((m) => /board could not be read/.test(m)),
    JSON.stringify({ a: rk('T-022'), b: rk('T-023'), said })]);
}

/** The stand-in studio: a copy of the harness, the engine repos, the queue, and one train run as a child process. */
function studio({ dir, tmpRoot, T, g, ident }) {
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident,
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off',
    STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100',
    STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1',
    STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-qwm2-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `qwm2-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) {
    fs.rmSync(path.join(S, x), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-qwm2.jsonl');
  const probe = path.join(S, '.probe-qwm2.mjs');
  fs.writeFileSync(probe, trainScript(fileUrlOf(S)));
  const train = (mode, opt = {}) => {
    const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, encoding: 'utf8', timeout: 300000,
      env: { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, QW_MODE: mode, QW_OPT: JSON.stringify(opt) } });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), err: String(r.stderr || '') }; } catch { return { _raw: out(r).slice(-2500), err: String(r.stderr || '') }; }
  };
  const reset = () => {
    for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true });
    fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true });
    fs.rmSync(path.join(S, '.lanes'), { recursive: true, force: true });
    fs.writeFileSync(evFile, '');
  };
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
let tune = null; try { tune = JSON.parse(process.env.STUDIO_ENGINE_TUNE || 'null'); } catch { tune = null; }
let bad = false;
for (const s of srcs) if (!bad && git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); bad = true; }
if (!bad && process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, run: tune?.run || null, code: bad ? 2 : 0 }) + '\\n');
process.exitCode = bad ? 2 : 0;
`);
  let rn = 0;
  const repo = (lanesOf) => {
    const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); write(R, 'Code/main.cs', 'class Main { }\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, files] of Object.entries(lanesOf)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, GW, heads };
  };
  const rules = { test: 'node -e "process.exit(0)"', focus: { test: 'node -e "process.exit(0)" {filter}', map: [{ match: '^Code/', filter: 'Code' }],
    ignore: ['^Art/'], fullEveryHours: 100000 } };
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R),
    gateWorktree: fwd(E.GW), timeoutMin: 5, rules, batchMax: 4, landProbe: true, board: false, preVerify: false, ...extra });
  const queue = (E, lanes) => {
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    const q = lanes.map(([task, branch, ageH], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch],
      at: new Date(Date.now() - (ageH ? ageH * HOUR : 0) + i).toISOString() }));
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(q));
  };
  const holds = () => { try { return JSON.parse(fs.readFileSync(path.join(S, 'studio', 'task-holds.json'), 'utf8')).tasks || {}; } catch { return {}; } };
  const addEvents = (rows) => fs.appendFileSync(evFile, rows.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { S, T, g, train, reset, repo, cfgOf, setEngines, queue, holds, addEvents };
}

/** The train child: stand-in rules checks by mode; prints one JSON line. */
function trainScript(u) {
  return `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { runUnityTrain } from ${u('harness/unity-train.mjs')};
import { rulesGate as realGate } from ${u('harness/engine-rules.mjs')};
const mode = process.env.QW_MODE || 'plain'; const opt = JSON.parse(process.env.QW_OPT || '{}');
const gates = []; let bisect = false; const heldSeen = [];
const holds = () => { try { return JSON.parse(fs.readFileSync('studio/task-holds.json', 'utf8')).tasks || {}; } catch { return {}; } };
const anc = (a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: opt.repo, windowsHide: true }).status === 0;
const plain = (o, kept = o.lanes.slice(), owned = []) => ({ ran: true, kept, dropped: [], owned, runs: 1, ms: 0, why: 'stand-in', mode: 'focus', filter: '' });
const rulesGate = (o) => {
  gates.push(o.lanes.map((l) => l.task));
  if (mode === 'lone') {
    const held = o.onRed({ tests: opt.tests, lanes: o.lanes })?.hold || [];
    if (!held.length) bisect = true;
    return plain(o, o.lanes.filter((l) => !held.includes(l.task)), o.lanes.filter((l) => held.includes(l.task)).map((lane) => ({ lane, tests: opt.tests })));
  }
  if (mode === 'narrow') return realGate({ ...o, run: ({ sha }) => { heldSeen.push(Boolean(holds()[opt.badTask]?.trainHold));
    return anc(opt.bad, sha) ? { status: 'red', why: 'red', ms: 1, failures: ['Suite.BadTest'] } : { status: 'pass', why: 'ok', ms: 1 }; } });
  return plain(o);
};
const deps = { handBack: () => {}, rulesGate, fullRulesRun: () => ({ status: 'error', why: 'stand-in' }), ...(opt.board ? { board: () => opt.board } : {}) };
const r = await runUnityTrain({ root: process.cwd(), log: opt.debug ? (m) => process.stderr.write(m + '\\n') : () => {}, deps });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => ({ task: d.task, why: d.why })),
  held: (r.held || []).map((h) => h.task), gates, bisect, heldSeen, holds: holds() }));`;
}

/** N5: a priority lane boards before a lone lane with two red hand-backs; batchPriority false or no board: as before. */
async function n5({ st, guard }) {
  const board = { inProgress: [], backlog: [{ id: 'T-021', priority: 'P2' }, { id: 'T-022', priority: 'P1' }, { id: 'T-023', priority: 'P2' }], done: [] };
  const first = {};
  for (const [k, extra, withBoard] of [['on', {}, true], ['off', { batchPriority: false }, true], ['noBoard', {}, false]]) {
    st.reset();
    const E = st.repo({ 'feat/a': { 'Code/a.cs': 'a\n' }, 'feat/b': { 'Code/b.cs': 'b\n' }, 'feat/c': { 'Code/c.cs': 'c\n' } });
    const ctl = path.join(st.T, `ctl-n5-${k}`);
    st.setEngines({ unity: st.cfgOf(E, ctl, extra) });
    st.queue(E, [['T-021', 'feat/a'], ['T-022', 'feat/b'], ['T-023', 'feat/c']]);
    st.addEvents([1, 2].map((n) => ({ ts: new Date(Date.now() - n * 1000).toISOString(), type: 'task.train.unity.dropped', task: 'T-021', msg: 'red' })));
    const r = st.train('plain', withBoard ? { board } : {});
    first[k] = { lanes: (runsOf(ctl)[0]?.run?.lanes || []).join(), r: { landed: r.landed, raw: r._raw }, said: /board could not be read/.test(r.err) };
  }
  await guard('QW-N5w: with the board, the P1 lane boards first and the lane with 2 red hand-backs waits (it rides alone later)', () => [
    first.on.lanes === 'T-022,T-023', JSON.stringify(first)]);
  await guard('QW-N5w: batchPriority false, or no board (said on the train log): the lone lane rides first, as before', () => [
    first.off.lanes === 'T-021' && first.noBoard.lanes === 'T-021' && first.noBoard.said, JSON.stringify(first)]);
}

/** LIB-008: the window ends with no decision; one lane declares a failing test: it is held, no search runs. */
async function lib008({ st, guard }) {
  const res = {};
  for (const on of [true, false]) {
    st.reset();
    const E = st.repo({ 'feat/l1': { 'Tests/AmbientTests.cs': 'public class AmbientTests { public void Movers_Drive_OnLane() { } }\n' },
      'feat/l2': { 'Code/other.cs': 'public class Other { }\n' } });
    const ctl = path.join(st.T, `ctl-lib-${on}`);
    st.setEngines({ unity: st.cfgOf(E, ctl, { overseerWindowMin: 0.005, ...(on ? {} : { loneOverlapHold: false }) }) });
    st.queue(E, [['T-041', 'feat/l1'], ['T-042', 'feat/l2']]);
    res[on] = st.train('lone', { tests: ['Movers_Drive_OnLane', 'Other_Test'] });
  }
  const h = res.true.holds?.['T-041']?.trainHold;
  await guard('QW-LIB008w: no decision in the window: the one lane whose file declares a failing test is held (not as a decision), no search', () => [
    res.true.bisect === false && h?.ownRed && !h.ownRed.decided && res.true.held?.includes('T-041') && res.true.landed?.join() === 'T-042',
    JSON.stringify(res.true).slice(0, 2500)]);
  await guard('QW-LIB008w: loneOverlapHold false: nobody is held and the search runs as before', () => [
    res.false.bisect === true && !res.false.holds?.['T-041']?.trainHold, JSON.stringify(res.false).slice(0, 2500)]);
}

/** H-1216d: the by-name narrowing leaves a lane out: held before the check runs on, and out of the next (restarted) train. */
async function h1216d({ st, guard }) {
  const res = {};
  for (const on of [true, false]) {
    st.reset();
    const E = st.repo({ 'feat/n1': { 'Code/n1.cs': 'a\n' }, 'feat/n2': { 'Code/n2.cs': 'b\n' }, 'feat/n3': { 'Code/n3.cs': 'c\n' }, 'feat/n4': { 'Code/n4.cs': 'd\n' } });
    const ctl = path.join(st.T, `ctl-h16-${on}`);
    const rules = { ...st.cfgOf(E, ctl).rules, byName: '{test}' };
    st.setEngines({ unity: st.cfgOf(E, ctl, { rules, ...(on ? {} : { leftOutHold: false }) }) });
    st.queue(E, [['T-061', 'feat/n1'], ['T-062', 'feat/n2'], ['T-063', 'feat/n3']]);
    const a = st.train('narrow', { repo: E.R, bad: E.heads['feat/n2'], badTask: 'T-062' });
    // What `train decide --restart` leaves: the queue as it was (nobody handed back), here with one new lane.
    st.queue(E, [['T-062', 'feat/n2'], ['T-064', 'feat/n4']]);
    const b = st.train('plain');
    res[on] = { a, b };
  }
  const { a, b } = res.true;
  await guard('QW-H1216dw: the lane left out by name is on the own-tests hold before the check runs on; the others land', () => [
    a.dropped?.some((d) => d.task === 'T-062') && a.holds?.['T-062']?.trainHold?.ownRed && a.heldSeen?.[a.heldSeen.length - 1] === true
      && a.landed?.join() === 'T-061,T-063', JSON.stringify(a).slice(0, 2500)]);
  await guard('QW-H1216dw: the next train after the restart leaves the held lane out and lands the rest', () => [
    b.held?.includes('T-062') && !(b.gates?.[0] || []).includes('T-062') && b.landed?.join() === 'T-064', JSON.stringify(b).slice(0, 2500)]);
  await guard('QW-H1216dw: leftOutHold false: no hold, and the next train takes the lane again', () => [
    !res.false.a.holds?.['T-062']?.trainHold && (res.false.b.gates?.[0] || []).includes('T-062'), JSON.stringify(res.false).slice(0, 2500)]);
}

/** U-1216a: lanes queued 30 h ago are merged (lane folder or throwaway) or handed back before boarding; a 2 h lane is not. */
async function u1216a({ st, guard, g }) {
  const quick = 'node -e "process.exit(require(\'fs\').existsSync(\'Code/bad.cs\')?1:0)"';
  const res = {};
  for (const on of [true, false]) {
    st.reset();
    const E = st.repo({ 'feat/s1': { 'Code/s1.cs': 'a\n' }, 'feat/s2': { 'Code/s2.cs': 'b\n' }, 'feat/s3': { 'Code/main.cs': 'class Lane { }\n' } });
    write(E.GW, 'Code/main.cs', 'class Main { int moved; }\n'); g(E.GW, 'commit', '-qam', 'target moves');
    const moved = g(E.GW, 'rev-parse', 'HEAD').stdout.trim();
    g(E.R, 'worktree', 'add', '-q', path.join(st.S, '.lanes', 'engine', 'T-051'), 'feat/s1');
    const ctl = path.join(st.T, `ctl-stale-${on}`);
    st.setEngines({ unity: st.cfgOf(E, ctl, { quickCheck: quick, ...(on ? {} : { staleLaneHours: false }) }) });
    st.queue(E, [['T-051', 'feat/s1', 30], ['T-053', 'feat/s3', 31], ['T-052', 'feat/s2', 2]]);
    const r = st.train('plain');
    const head = (b) => g(E.R, 'rev-parse', b).stdout.trim();
    res[on] = { r, s1: head('feat/s1'), s2: head('feat/s2'), s3: head('feat/s3'), heads: E.heads,
      s1HasTarget: g(E.R, 'merge-base', '--is-ancestor', moved, 'feat/s1').status === 0, lanes: (runsOf(ctl)[0]?.run?.lanes || []).join() };
  }
  const x = res.true;
  const back = x.r.dropped?.find((d) => d.task === 'T-053');
  await guard('QW-U1216aw: the 30 h lane is merged with the target in its lane folder before it boards; the 2 h lane is untouched', () => [
    x.s1 !== x.heads['feat/s1'] && x.s1HasTarget && x.s2 === x.heads['feat/s2'] && x.r.landed?.includes('T-051') && x.r.landed.includes('T-052'),
    JSON.stringify(x).slice(0, 2500)]);
  await guard('QW-U1216aw: a 30 h lane that conflicts with the target is handed back with the conflict list, its branch not moved', () => [
    /^stale: queued .*needs a merge with port\/main: 1 file\(s\) conflict \(Code\/main\.cs\)/.test(back?.why || '') && x.s3 === x.heads['feat/s3']
      && !x.lanes.includes('T-053'), JSON.stringify(x).slice(0, 2500)]);
  await guard('QW-U1216aw: staleLaneHours false: nothing is merged before boarding', () => [
    res.false.s1 === res.false.heads['feat/s1'] && !res.false.s1HasTarget && !/^stale:/.test(res.false.r.dropped?.map((d) => d.why).join('\n') || ''),
    JSON.stringify(res.false).slice(0, 2500)]);
  // A merged tree that does not compile: handed back with the compile red; the lane folder is back where it was.
  st.reset();
  const E = st.repo({ 'feat/s4': { 'Code/bad.cs': 'x\n' } });
  write(E.GW, 'Code/t.cs', 't\n'); g(E.GW, 'add', '-A'); g(E.GW, 'commit', '-qm', 'target moves');
  const ctl = path.join(st.T, 'ctl-stale-red');
  st.setEngines({ unity: st.cfgOf(E, ctl, { quickCheck: quick }) });
  st.queue(E, [['T-054', 'feat/s4', 30]]);
  const r = st.train('plain');
  const red = r.dropped?.find((d) => d.task === 'T-054');
  await guard('QW-U1216aw: a 30 h lane that does not compile merged with the target is handed back before any land run, its branch not moved', () => [
    /^stale: .*does not compile/.test(red?.why || '') && g(E.R, 'rev-parse', 'feat/s4').stdout.trim() === E.heads['feat/s4'] && runsOf(ctl).length === 0,
    JSON.stringify({ r, runs: runsOf(ctl) }).slice(0, 2500)]);
}
