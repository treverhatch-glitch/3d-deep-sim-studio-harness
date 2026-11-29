/**
 * qa/selftest-310m.mjs — engines.<x>.laneChecks: named checks that run only on lanes touching matching files.
 * m1 red required refuses · m2 no match, no check · m3 not required lands · m4 cannot run or times out defers
 * m5 preLand unchanged and runs with the checks · m6 kept per commit · m7 by hand · m8 bad entries named and skipped
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardOf, out, queueUnityOf, readJsonFile as readJson, writeIn as write } from './kit.mjs';

export async function selftest310M({ dir, report, tmpRoot, root }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s310m-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const harnessRoot = root || dir;
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  // Windows' system variables must reach the children.
  if (process.platform === 'win32') for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData']) if (process.env[k] && clean[k] === undefined) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310m-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `310m-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  try { fs.symlinkSync(path.join(harnessRoot, 'node_modules'), path.join(S, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir'); } catch {}
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const gameBefore = readJson(path.join(S, 'studio', 'game.json')) || {};
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ ...gameBefore, engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310m.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const events = eventsFileOf(evFile);
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-310m-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch {}
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); };
  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'pin.txt', 'bundle-2\n'); write(R, 'base.txt', 'base\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, GW, heads };
  };
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs }) + '\\n');
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
for (const s of srcs) { const m = git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git(gw, 'merge', '--abort'); process.exit(2); } }
console.log('landed ' + srcs.join(' '));
`);
  const cfgFor = (E, ctl, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, ...extra });
  const queue = queueUnityOf(S);
  const TRAIN = `import { runUnityTrain, readUnityQueue } from ${u('harness/unity-train.mjs')};
const handed = [];
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: (lane, note, extra) => handed.push({ task: lane.task, note, extra: extra || null }) } });
console.log(JSON.stringify({ ok: r.ok, runs: r.runs, landed: r.landed, dropped: r.dropped, deferred: r.deferred, handed, queue: readUnityQueue(process.cwd()).map((e) => e.task) }));`;
  // The check: logs each run (the lane's paths that matched), fails when a matched file says BAD.
  const check = path.join(T, 'lane-check.mjs');
  const logOf = (n) => path.join(T, `check-${n}.log`);
  fs.writeFileSync(check, `import fs from 'node:fs';
import path from 'node:path';
const paths = fs.readFileSync(process.env.STUDIO_LANE_PATHS, 'utf8').split('\\n').filter(Boolean);
fs.appendFileSync(process.argv[2], paths.join(',') + '\\n');
if (!fs.existsSync(path.join(process.env.STUDIO_LANE_DIR, '.git'))) { console.error('not a checkout'); process.exit(3); }
for (const p of paths) if (fs.readFileSync(path.join(process.env.STUDIO_LANE_DIR, p), 'utf8').includes('BAD')) { console.log('first line'); console.error('part Wheel is missing in ' + p); process.exit(1); }
`);
  const slow = path.join(T, 'slow.mjs');
  fs.writeFileSync(slow, 'setTimeout(() => {}, 60000);\n');
  const run = (n) => `node "${fwd(check)}" "${fwd(logOf(n))}"`;
  const lanes = () => engineRepo({ 'feat/a': { 'Game/View/Models/Car.txt': 'BAD\n' }, 'feat/b': { 'Game/Sim/Fees.txt': 'fees\n' } });
  const checkIs = (n, extra = {}) => ({ name: 'model-parts', when: ['^Game/View/Models/'], run: run(n), ...extra });
  const ctl = path.join(T, 'ctl');
  const lines = (n) => { try { return fs.readFileSync(logOf(n), 'utf8').split('\n').filter(Boolean); } catch { return []; } };

  // m1, m2
  resetState();
  const E1 = lanes();
  setEngines({ unity: cfgFor(E1, ctl, { laneChecks: [checkIs(1)] }) });
  queue(E1, [['T-1', 'feat/a'], ['T-2', 'feat/b']]);
  const r1 = probe(TRAIN);
  const ev1 = events().find((e) => e.type === 'task.train.unity.dropped' && e.task === 'T-1');
  await guard('3.10 (m1) a lane that touches a matching path with a red required check is refused with the check\'s name, its output and the command to re-run, and the other lane lands (fails before this fix: no such setting, both lanes landed)', () => [
    r1.landed?.join() === 'T-2' && r1.dropped?.length === 1 && r1.dropped[0].task === 'T-1' && r1.dropped[0].cause === 'precheck' && /"model-parts"/.test(r1.dropped[0].why) && /part Wheel is missing in Game\/View\/Models\/Car\.txt/.test(r1.dropped[0].why)
      && /npm run engine -- lane-check --engine unity --task T-1/.test(r1.handed?.[0]?.note || '') && r1.handed[0].extra?.cause === 'precheck' && /model-parts/.test(ev1?.msg || ''),
    JSON.stringify({ r1, ev1 }).slice(0, 2500)]);
  await guard('3.10 (m2) a lane that touches no matching path is not checked: the check ran once, for the model lane only (fails before this fix: no such setting)', () => [lines(1).length === 1 && lines(1)[0] === 'Game/View/Models/Car.txt', JSON.stringify(lines(1))]);

  // m3
  resetState();
  const E3 = lanes();
  setEngines({ unity: cfgFor(E3, ctl, { laneChecks: [checkIs(3, { required: false })] }) });
  queue(E3, [['T-3', 'feat/a'], ['T-4', 'feat/b']]);
  const r3 = probe(TRAIN);
  const ev3 = events().find((e) => e.type === 'task.train.unity.lane_check');
  await guard('3.10 (m3) a red check that is not required is reported (event lane_check) and the lane lands (fails before this fix: no such setting)', () => [
    r3.landed?.sort().join() === 'T-3,T-4' && !r3.dropped?.length && /not required/.test(ev3?.msg || '') && /model-parts/.test(ev3?.msg || ''), JSON.stringify({ r3, ev3 }).slice(0, 2000)]);

  // m4: a command that times out defers the lane, nobody is blamed
  resetState();
  const E4 = lanes();
  setEngines({ unity: cfgFor(E4, ctl, { laneChecks: [{ name: 'slow', run: `node "${fwd(slow)}"`, timeoutMin: 0.05 }] }) });
  queue(E4, [['T-5', 'feat/b']]);
  const r4 = probe(TRAIN);
  await guard('3.10 (m4) a check that times out defers the lane: not handed back, still queued, no land run (fails before this fix: no such setting)', () => [
    r4.deferred?.length === 1 && r4.deferred[0].task === 'T-5' && !r4.dropped?.length && !r4.handed?.length && !r4.landed?.length && r4.queue?.includes('T-5'), JSON.stringify(r4).slice(0, 2000)]);
  const direct = probe(`import { runLaneChecks } from ${u('harness/lane-checks.mjs')};
const r = runLaneChecks({ cfg: { laneChecks: [{ name: 'x', run: 'echo hi' }] }, repo: ${JSON.stringify(E4.R)}, target: 'port/main', engine: 'unity' }, { task: 'T-9', branch: 'b', head: '0000000000000000000000000000000000000000' }, { root: process.cwd(), id: 'd' });
console.log(JSON.stringify(r));`);
  await guard('3.10 (m4) a lane whose commit cannot be checked out gives an error (a defer), not a red (fails before this fix: no such module)', () => [Boolean(direct.error) && direct.ok === undefined, JSON.stringify(direct)]);

  // m5: preLand unchanged (no name, refuses with cause precheck) and runs with the checks
  resetState();
  const E5 = engineRepo({ 'feat/a': { 'pin.txt': 'bundle-1\n' }, 'feat/b': { 'Game/View/Models/Ok.txt': 'fine\n' } });
  const pin = path.join(T, 'pin.mjs');
  fs.writeFileSync(pin, `import fs from 'node:fs';
const p = fs.readFileSync('pin.txt', 'utf8').trim();
if (p !== 'bundle-2') { console.error('pin mismatch: ' + p); process.exit(1); }
`);
  setEngines({ unity: cfgFor(E5, ctl, { preLand: `node "${fwd(pin)}"`, laneChecks: [checkIs(5)] }) });
  queue(E5, [['T-6', 'feat/a'], ['T-7', 'feat/b']]);
  const r5 = probe(TRAIN);
  await guard('3.10 (m5) preLand still refuses its lane with cause precheck and no check name, and the named check runs for the other lane (fails before this fix: the named check was never run)', () => [
    r5.landed?.join() === 'T-7' && r5.dropped?.[0]?.task === 'T-6' && r5.dropped[0].cause === 'precheck' && /pin mismatch: bundle-1/.test(r5.dropped[0].why) && /pre-land check/.test(r5.dropped[0].why) && !/lane-check --engine/.test(r5.handed?.[0]?.note || '') && lines(5).length === 1,
    JSON.stringify({ r5, l: lines(5) }).slice(0, 2000)]);

  // m6: the result is kept per commit
  const six = (id, head, repo, n) => probe(`import { runLaneChecks } from ${u('harness/lane-checks.mjs')};
const s = { cfg: { laneChecks: [{ name: 'model-parts', when: ['^Game/View/Models/'], run: ${JSON.stringify(run(n))} }] }, repo: ${JSON.stringify(repo)}, target: 'port/main', engine: 'unity' };
const logs = [];
const r = runLaneChecks(s, { task: 'T-8', branch: 'feat/a', head: ${JSON.stringify(head)} }, { root: process.cwd(), id: ${JSON.stringify(id)}, log: (m) => logs.push(m) });
console.log(JSON.stringify({ ok: r.ok, kept: logs.some((l) => /kept result/.test(l)) }));`);
  resetState();
  const E6 = engineRepo({ 'feat/a': { 'Game/View/Models/Car.txt': 'fine\n' } });
  const a6 = six('t1', E6.heads['feat/a'], E6.R, 6);
  const b6 = six('t2', E6.heads['feat/a'], E6.R, 6);
  g(E6.R, 'checkout', '-q', 'feat/a'); write(E6.R, 'Game/View/Models/Car2.txt', 'more\n'); g(E6.R, 'add', '-A'); g(E6.R, 'commit', '-qm', 'more');
  const head2 = g(E6.R, 'rev-parse', 'HEAD').stdout.trim(); g(E6.R, 'checkout', '-q', 'dev');
  const c6 = six('t3', head2, E6.R, 6);
  await guard('3.10 (m6) a second train does not run a check again for the same lane commit, and a new commit is checked (fails before this fix: no kept result)', () => [
    a6.ok === true && !a6.kept && b6.ok === true && b6.kept === true && c6.ok === true && !c6.kept && lines(6).length === 2, JSON.stringify({ a6, b6, c6, l: lines(6) })]);

  // m7: by hand
  resetState();
  const E7 = lanes();
  setEngines({ unity: cfgFor(E7, ctl, { laneChecks: [checkIs(7)] }) });
  const laneAt = (task, br) => { fs.mkdirSync(path.join(S, '.lanes', 'engine'), { recursive: true }); g(E7.R, 'worktree', 'add', '-q', path.join(S, '.lanes', 'engine', task), br); };
  laneAt('T-10', 'feat/a'); laneAt('T-11', 'feat/b');
  const hand = (task) => spawnSync(process.execPath, [path.join(S, 'harness', 'engine.mjs'), 'lane-check', '--engine', 'unity', '--task', task], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });
  const h1 = hand('T-10'); const h2 = hand('T-11');
  await guard('3.10 (m7) npm run engine -- lane-check prints the matching check and its result for the lane\'s committed work and exits 1 on a required red, 0 on a pass (fails before this fix: no such command)', () => [
    h1.status === 1 && /RED T-10/.test(out(h1)) && /model-parts/.test(out(h1)) && /part Wheel is missing/.test(out(h1)) && h2.status === 0 && /PASS T-11/.test(out(h2)) && lines(7).length === 1, JSON.stringify({ a: out(h1).slice(-600), b: out(h2).slice(-600), l: lines(7) })]);
  for (const t of ['T-10', 'T-11']) g(E7.R, 'worktree', 'remove', '--force', path.join(S, '.lanes', 'engine', t));

  // m8: a bad entry is named and left out
  const m8 = probe(`import { laneChecksOf } from ${u('harness/lane-checks.mjs')};
const r = laneChecksOf({ laneChecks: [{ name: 'broken', when: ['('], run: 'x' }, { name: 'norun', when: ['^a'] }, { name: 'fine', when: ['^a'], run: 'x' }, { run: 'y' }] });
console.log(JSON.stringify({ names: r.checks.map((c) => c.name), bad: r.bad }));`);
  await guard('3.10 (m8) a bad regex or a check without run is named and left out; the other checks stay (fails before this fix: no such module)', () => [
    m8.names?.join() === 'fine,#4' && m8.bad?.length === 2 && /"broken".*not a valid regular expression/.test(m8.bad[0]) && /"norun" has no "run"/.test(m8.bad[1]), JSON.stringify(m8)]);

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
