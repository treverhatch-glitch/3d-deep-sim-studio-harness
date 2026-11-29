/**
 * qa/selftest-310l.mjs — 3.10 (l): the next batch's land run on the second gate while the first lands
 * (engines.<x>.landAhead, harness/land-ahead.mjs). Stand-in land scripts on two gate copies of a made-up engine repo, as
 * qa/selftest-290b.mjs builds them: gate 1 lands, gate 2 is told STUDIO_LAND_PROBE=1; a run told STUDIO_LAND_VERIFIED
 * lands that tree without its tests. Marker files make the two runs meet however slow the machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest310L({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310l-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  // Windows needs its system variables (a cut-down environment without them cannot start git or node children).
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '2', STUDIO_ENGINE_SLOTS: '2', STUDIO_HEAVY_MAX_UNITY: '2', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310l-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `310l-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310l.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  const outFile = path.join(S, '.studio', 'engine', 'unity-land-ahead-out.json');
  const TRAIN = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane) => handed.push(lane.task) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), handed, logs: logs.filter((l) => /land run ahead/.test(l)) }));`;
  const train = (env = {}) => {
    const f = path.join(S, '.probe-310l.mjs');
    fs.writeFileSync(f, TRAIN);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 300000 });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const status = () => out(spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), 'train', 'status', '--engine', 'unity'], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 }));
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); };
  const ahead = (outcome) => evs(/^task\.train\.unity\.land_ahead$/).filter((e) => !outcome || e.meta?.outcome === outcome);

  // The land script's stand-in. Each ended run is recorded (a killed run records nothing but its start marker). "Tests":
  // red when the merged tree has red.txt. STUDIO_LAND_VERIFIED: the one ref's tree is that tree and the target is under
  // it: fast-forward, no tests. LAND_STUB_MEET: gate 1 waits for gate 2's run to start (start) or end (end).
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const wait = (ok, ms) => { for (const t = Date.now(); !ok() && Date.now() - t < ms;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); return ok(); };
const before = git('rev-parse', 'HEAD').stdout.trim();
const two = ctl.endsWith('-two');
const rec = { srcs, probe: E.STUDIO_LAND_PROBE ?? null, verified: false, start: Date.now() };
process.on('exit', () => fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, end: Date.now() }) + '\\n'));
if (two) fs.writeFileSync(ctl + '-started', String(process.pid));
const stages = () => { if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ gates: { merge: { status: 'pass', seconds: 1 } } })); };
if (E.STUDIO_LAND_VERIFIED && srcs.length === 1) {
  const ref = 'refs/heads/' + srcs[0];
  if (git('rev-parse', ref + '^{tree}').stdout.trim() === E.STUDIO_LAND_VERIFIED && git('merge-base', '--is-ancestor', 'HEAD', ref).status === 0 && git('merge', '-q', '--ff-only', ref).status === 0) { rec.verified = true; console.log('[land-verified] honoured'); stages(); process.exit(0); }
}
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
if (two && Number(E.LAND_STUB_TWO_MS) > 0) wait(() => false, Number(E.LAND_STUB_TWO_MS));
if (!two && E.LAND_STUB_MEET) rec.met = wait(() => fs.existsSync(E.LAND_STUB_MEET === 'end' ? ctl + '-two-runs.jsonl' : ctl + '-two-started'), 90000);
if (!two && E.LAND_STUB_LOWMEM) {
  fs.writeFileSync(E.LAND_STUB_LOWMEM, JSON.stringify({ os: 'linux', cores: { logical: 8 }, ram: { totalGb: 64, freeGb: 1 }, gpus: [], at: new Date().toISOString() }));
  rec.ended = wait(() => { try { return JSON.parse(fs.readFileSync(E.LAND_STUB_OUT, 'utf8')).status === 'ended'; } catch { return false; } }, 90000);
  fs.writeFileSync(E.LAND_STUB_LOWMEM, JSON.stringify({ os: 'linux', cores: { logical: 8 }, ram: { totalGb: 64, freeGb: 50 }, gpus: [], at: new Date().toISOString() }));
}
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); process.exit(2); }
stages();
const red = fs.existsSync(path.join(gw, 'red.txt'));
if (red || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
if (red) { console.log('red: red.txt is in the tree'); process.exit(1); }
console.log(E.STUDIO_LAND_PROBE === '1' ? 'green, landed nothing' : 'landed ' + srcs.join(' '));
`);

  let rn = 0;
  const repo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    g(R, 'worktree', 'add', '-q', '--detach', `${GW}-two`, 'port/main');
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
  const lanes4 = (red = {}) => repo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n', ...(red.b ? { 'red.txt': 'x\n' } : {}) }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'd.txt': 'd\n', ...(red.d ? { 'red.txt': 'x\n' } : {}) } });
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 2, landProbe: true, board: false,
    gates: [{ land: `node "${fwd(stub)}" "${fwd(E.GW)}-two" "${fwd(ctl)}-two" {branch}`, cwd: fwd(E.R), gateWorktree: fwd(`${E.GW}-two`) }], landAhead: true, ...extra });
  const queue = queueUnityOf(S);
  const Q = [['T-001', 'feat/a'], ['T-002', 'feat/b'], ['T-003', 'feat/c'], ['T-004', 'feat/d']];
  const tipOf = (E) => g(E.R, 'rev-parse', 'port/main').stdout.trim();
  const treeOf = (E, c) => g(E.R, 'rev-parse', `${c}^{tree}`).stdout.trim();
  // A zombie (ended, not yet reaped by its new parent) is not alive; Linux says so in /proc.
  const alive = (pid) => { try { process.kill(Number(pid), 0); } catch { return false; } try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8')); } catch { return true; } };

  // ---- l1, l5: the ahead run overlaps train A's land run; the next train lands that very tree with no second land run ----
  {
    reset();
    const E = lanes4();
    const ctl = path.join(T, 'ctl-l1');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train({ LAND_STUB_MEET: 'end' });
    const st = status();
    const one = runsOf(ctl); const two = runsOf(`${ctl}-two`);
    const b = train();
    const one2 = runsOf(ctl).slice(one.length);
    const used = ahead('used')[0];
    await guard('3.10 (l1) with engines.unity.landAhead, a second gate and room, the next batch (T-003, T-004) runs its land run on gate 2 while train A\'s land run runs on gate 1 (gate 2\'s run starts and ends inside A\'s), told STUDIO_LAND_PROBE=1; A lands T-001, T-002 unchanged; the next train lands T-003, T-004 with a land command told STUDIO_LAND_VERIFIED that runs no tests, and says "landed on the land run done ahead on gate 2 (N min saved)" (fails before this fix: the next train ran a second complete land run, one after the other)', () => [
      a.landed?.join() === 'T-001,T-002' && one.length === 1 && one[0].met === true && two.length === 1 && two[0].probe === '1' && two[0].start >= one[0].start && two[0].end <= one[0].end
        && b.landed?.join() === 'T-003,T-004' && one2.length === 1 && one2[0].verified === true && b.logs.some((l) => /landed on the land run done ahead on gate 2 \([0-9.]+ min saved\)/.test(l)) && runsOf(`${ctl}-two`).length === 1,
      JSON.stringify({ a, b, one, two, one2 }).slice(0, 3000)]);
    await guard('3.10 (l5) the tree landed without a land run is byte for byte the tree the ahead run verified (the target\'s tree after the next train is the tree in its record), and train status showed the result while it waited (fails before this fix: no land run ahead existed)', () => [
      Boolean(used) && used.meta?.tree === treeOf(E, tipOf(E)) && /Landed ahead on gate 2: T-003, T-004, green/.test(st),
      JSON.stringify({ used, st: st.slice(-800) })]);
  }
  // ---- l5: a different tree is never accepted ----
  {
    reset();
    const E = lanes4();
    const ctl = path.join(T, 'ctl-l5');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    train({ LAND_STUB_MEET: 'end' });
    write(E.GW, 'other.txt', 'moved by hand\n'); g(E.GW, 'add', '-A'); g(E.GW, 'commit', '-qm', 'a commit on the target between the trains');
    const b = train();
    const one2 = runsOf(ctl).slice(1);
    await guard('3.10 (l5) the target moved between the trains, so the next train would land another tree: the ahead result is not used (the log names both trees), the land command is not told STUDIO_LAND_VERIFIED and runs its own tests (fails before this fix: no check of the tree)', () => [
      b.landed?.join() === 'T-003,T-004' && one2.length === 1 && one2[0].verified === false && b.logs.some((l) => /is not used: this land run lands another tree/.test(l)) && !ahead('used').length,
      JSON.stringify({ b, one2 }).slice(0, 2500)]);
  }
  // ---- l2: A does not land its batch unchanged: the ahead run is ended at once ----
  {
    reset();
    const E = lanes4({ b: true });
    const ctl = path.join(T, 'ctl-l2');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train({ LAND_STUB_MEET: 'start', LAND_STUB_TWO_MS: '120000' });
    const pid = (() => { try { return fs.readFileSync(`${ctl}-two-started`, 'utf8'); } catch { return ''; } })();
    const n1 = runsOf(ctl).length;
    const b = train();
    const one2 = runsOf(ctl).slice(n1);
    await guard('3.10 (l2) train A\'s batch was red (T-002 dropped): the ahead run on gate 2 was ended with its process tree while it ran (it never finished, its process is gone, the event says why), nothing of it was used, and the next train ran its own land run for T-003, T-004 (fails before this fix: no land run ahead existed)', () => [
      a.landed?.join() === 'T-001' && a.dropped?.join() === 'T-002' && Boolean(pid) && !alive(pid) && runsOf(`${ctl}-two`).length === 0 && ahead('ended').some((e) => /land run ended red/.test(e.msg))
        && b.landed?.join() === 'T-003,T-004' && one2.length === 1 && one2[0].verified === false && !ahead('used').length,
      JSON.stringify({ al: a.landed, ad: a.dropped, alive: alive(pid), two: runsOf(`${ctl}-two`), used: ahead('used').length, b, pid, one2, ended: ahead('ended').map((e) => e.msg) }).slice(0, 3000)]);
  }
  // ---- l3: a red ahead run lands nothing and blames nobody ----
  {
    reset();
    const E = lanes4({ d: true });
    const ctl = path.join(T, 'ctl-l3');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train({ LAND_STUB_MEET: 'end' });
    const q = JSON.parse(fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8')).map((e) => e.task);
    const tipA = tipOf(E);
    const b = train();
    await guard('3.10 (l3) the ahead run of T-003, T-004 was red: train A landed only its own batch, nobody was handed back by it (both stay queued), the target did not move by it; the next train judged them itself on gate 1 (T-004 handed back by its own runs) (fails before this fix: no land run ahead existed)', () => [
      a.landed?.join() === 'T-001,T-002' && !a.handed?.length && q.join() === 'T-003,T-004' && runsOf(`${ctl}-two`)[0]?.probe === '1' && ahead('red').length === 1
        && b.logs.some((l) => /is not used: it was red/.test(l)) && b.landed?.join() === 'T-003' && b.handed?.join() === 'T-004' && tipA !== tipOf(E),
      JSON.stringify({ a, b, q }).slice(0, 3000)]);
  }
  // ---- l4: no room, the switch off, no second gate: nothing changes, one line says why ----
  {
    const runL4 = (extraCfg, env, re, what) => async () => {
      reset();
      const E = lanes4();
      const ctl = path.join(T, `ctl-l4-${what}`);
      const c = cfgOf(E, ctl, extraCfg);
      setEngines({ unity: c });
      queue(E, Q);
      const a = train(env);
      await guard(`3.10 (l4) ${what}: train A lands T-001, T-002 on one gate as before, no run on gate 2, and one log line says why the land run ahead did not start (fails before this fix: no line)`, () => [
        a.landed?.join() === 'T-001,T-002' && runsOf(`${ctl}-two`).length === 0 && a.logs.filter((l) => /did not start/.test(l)).length === 1 && re.test(a.logs.join('\n')),
        JSON.stringify(a).slice(0, 2000)]);
    };
    await runL4({ landAhead: false }, {}, /it is off \(studio\/game\.json engines\.unity\.landAhead\)/, 'the switch off')();
    await runL4({ gates: undefined }, {}, /no second gate is configured/, 'no second gate')();
    await runL4({}, { STUDIO_DISK_MIN_FREE_GB: '999999' }, /the second gate's drive: disk low/, 'the disk test fails')();
    await runL4({}, { STUDIO_ENGINE_SLOTS: '1' }, /admits 1 engine land run/, 'the machine admits one engine run')();
    const { landAheadUse } = await import(pathToFileURL(path.join(S, 'harness', 'land-ahead.mjs')).href);
    const m = landAheadUse({ root: S, engine: 'unity', cfg: cfgOf({ R: T, GW: T }, 'x'), admit: { slots: 2, freeGb: 9, needGb: 24 }, probeOk: true, env: base, disk: { low: false } });
    await guard('3.10 (l4) the memory test: free RAM under what two land runs need refuses the start with the numbers (fails before this fix: no admission test)', () => [!m.ok && /free RAM 9 GB is under the 24 GB two land runs need/.test(m.why), JSON.stringify(m)]);
  }
  // ---- l6: memory short while both run: the ahead run is ended, A goes on ----
  {
    reset();
    const E = lanes4();
    const ctl = path.join(T, 'ctl-l6');
    const mach = path.join(T, 'machine-l6.json');
    fs.writeFileSync(mach, JSON.stringify({ os: 'linux', cores: { logical: 8 }, ram: { totalGb: 64, freeGb: 50 }, gpus: [], at: new Date().toISOString() }));
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, Q);
    const a = train({ LAND_STUB_MEET: 'start', LAND_STUB_TWO_MS: '120000', LAND_STUB_LOWMEM: mach, LAND_STUB_OUT: outFile, STUDIO_MACHINE_SCAN: '', STUDIO_TEST_MACHINE: mach, STUDIO_HEAVY_RAM_FLOOR_GB: '2' });
    const pid = (() => { try { return fs.readFileSync(`${ctl}-two-started`, 'utf8'); } catch { return ''; } })();
    const one = runsOf(ctl);
    await guard('3.10 (l6) free RAM fell under the floor while both land runs ran: the ahead run on gate 2 was ended (its process is gone, the event names the memory), train A went on and landed T-001, T-002 (fails before this fix: no land run ahead existed)', () => [
      a.landed?.join() === 'T-001,T-002' && one[0]?.ended === true && Boolean(pid) && !alive(pid) && runsOf(`${ctl}-two`).length === 0 && ahead('ended').some((e) => /fell under the 2 GB floor/.test(e.msg)),
      JSON.stringify({ a, one, ended: ahead('ended').map((e) => e.msg), pid, al: a.landed, alive: alive(pid), two: runsOf(`${ctl}-two`) }).slice(0, 2500)]);
  }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
