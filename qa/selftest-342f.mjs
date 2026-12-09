/**
 * qa/selftest-342f.mjs — 3.42 (f) STUDIO_DEV_SPEED, on by default since 3.5.0: a stored game speed (npm run engine -- speed) is
 * handed to a train's complete batch run only (STUDIO_GAME_SPEED, _SLIP, _1X); a run that says it honoured it has its
 * Play Mode time figures scaled by slip / speed, never above the normal figure. A test the full run (normal speed) finds
 * red after batch runs at speed passed it is a speed miss, and its class is pinned to normal speed.
 * Part P: who may set it. Part A: runUnityGate as the train calls it, with a stand-in land script that records what it
 * was told and writes its play log. Part B: a stand-in train studio (as qa/selftest-341a.mjs): "red-if-speed: <file>"
 * fails at speed, "red-unless-speed: <file>" fails at normal speed (or when its class is pinned).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest342F({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const T = path.join(tmpRoot, `s342f-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_HEAVY_OOM_RETRY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-342f-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `342f-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  write(S, 'studio/overseer.json', `${JSON.stringify({ stage: 1, agent: 'ovr' })}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-342f.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const ON = { STUDIO_DEV_SPEED: 'on' };
  const OFF = { STUDIO_DEV_SPEED: 'off' };
  const allEv = () => eventsFileOf(evFile)();
  const evs = (re) => allEv().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const readT = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  const SPEED = '.studio/engine/unity-speed.json';
  const decisions = () => readT(path.join(S, '.studio', 'decisions.jsonl')).split('\n').filter((l) => /engine speed/.test(l)).length;
  const cmd = (args, env = {}) => spawnSync(process.execPath, ['harness/engine.mjs', 'speed', ...args], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 60000 });
  const setSpeed = (n, extra = [], env = ON) => cmd([String(n), '--engine', 'unity', '--by', 'pat', '--why', 'faster checks tonight', ...extra], env);

  // ================= Part P: who may set it, and what =================
  try {
    const rows = {
      person: [{}, 'pat', true], overseer: [{ STUDIO_LOCK_OWNER: 'ovr' }, 'ovr', true], producer: [{ STUDIO_ROLE: 'producer', STUDIO_LOCK_OWNER: 'producer-s1' }, 'producer-s1', true],
      builder: [{ CLAUDECODE: '1', STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-a' }, 'pat', false], cleared: [{ CLAUDECODE: '', AI_AGENT: '', STUDIO_LOCK_OWNER: 'builder-a' }, 'pat', false],
      task: [{ STUDIO_TASK_PIN: 'T-1' }, 'pat', false], producerTask: [{ STUDIO_ROLE: 'producer', STUDIO_LOCK_OWNER: 'producer-s1', STUDIO_TASK_PIN: 'T-1' }, 'producer-s1', false],
      porter: [{ STUDIO_ROLE: 'engine-porter', STUDIO_LOCK_OWNER: 'engine-porter-s2' }, 'engine-porter-s2', false],
    };
    const got = {};
    for (const [name, [env, by, ok]] of Object.entries(rows)) {
      fs.rmSync(path.join(S, SPEED), { force: true }); fs.rmSync(path.join(S, '.studio', 'decisions.jsonl'), { force: true }); fs.writeFileSync(evFile, '');
      const r = cmd(['2', '--engine', 'unity', '--by', by, '--why', 'faster checks tonight'], { ...ON, ...env });
      const f = readJ(SPEED);
      got[name] = { want: ok, code: r.status, file: f, dec: decisions(), ev: evs(/^task\.train\.unity\.speed$/).length, say: out(r).slice(0, 160) };
    }
    const okRow = (x) => x.code === 0 && x.file?.speed === 2 && x.file?.slip === 1.25 && x.file?.by && /faster/.test(x.file?.why || '') && x.file?.at && x.dec === 1 && x.ev === 1;
    const noRow = (x) => x.code === 1 && !x.file && x.dec === 0 && x.ev === 0 && /Refused/.test(x.say);
    const bad = {};
    for (const [k, a] of Object.entries({ low: ['0.5'], high: ['101'], word: ['fast'], slipLow: ['2', '--slip', '0.9'], slipHigh: ['2', '--slip', '3.5'], slipWord: ['2', '--slip', 'x'] })) {
      fs.rmSync(path.join(S, SPEED), { force: true }); fs.writeFileSync(evFile, '');
      const r = cmd([...a, '--engine', 'unity', '--by', 'pat', '--why', 'faster checks tonight'], ON);
      bad[k] = { code: r.status, file: Boolean(readJ(SPEED)), ev: evs(/speed/).length };
    }
    const frac = setSpeed('2.5', ['--slip', '1']);
    const fracF = readJ(SPEED);
    await guard('3.42 (f1) WHO: `npm run engine -- speed 2` is accepted for a person, the named overseer and a Producer session (the state file with speed, slip 1.25, by, why, at; one decision; one task.train.unity.speed event); refused for a builder\'s shell, a shell with its agent markers cleared, a shell holding a task (also a Producer\'s), another crew role: nothing written, no decision, no event; a speed below 1, above 100 or not a number and a slip outside 1 to 3 are refused; 2.5 with slip 1 is kept (fails before: no such command)', () => [
      Object.values(got).every((x) => (x.want ? okRow(x) : noRow(x))) && Object.values(bad).every((x) => x.code === 1 && !x.file && x.ev === 0) && frac.status === 0 && fracF?.speed === 2.5 && fracF?.slip === 1, J({ got, bad, frac: [frac.status, fracF] })]);

    fs.rmSync(path.join(S, SPEED), { force: true }); fs.writeFileSync(evFile, '');
    const offCmd = setSpeed(2, [], OFF);
    await guard('3.42 (f-off-1) STUDIO_DEV_SPEED off: the command says the switch is off (exit 1) and writes nothing, no decision, no event (fails before: no such command)', () => [
      offCmd.status === 1 && /STUDIO_DEV_SPEED/.test(out(offCmd)) && /off/.test(out(offCmd)) && !readJ(SPEED) && allEv().length === 0, J([offCmd.status, out(offCmd).slice(0, 300)])]);
  } catch (e) { report?.('3.42 (f-P) part P crashed', false, String(e?.stack || e).slice(0, 1500)); }

  // ================= Part A: one land run, as the train calls it =================
  const stubA = path.join(T, 'play-stub.mjs');
  fs.writeFileSync(stubA, `import fs from 'node:fs';
const [mode, log] = process.argv.slice(2);
const E = process.env;
fs.mkdirSync('logs', { recursive: true });
fs.writeFileSync('told.json', JSON.stringify({ speed: E.STUDIO_GAME_SPEED || '', slip: E.STUDIO_GAME_SPEED_SLIP || '', one: E.STUDIO_GAME_SPEED_1X || '' }));
const put = (l) => fs.appendFileSync(log, l + '\\n');
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (/honour/.test(mode) && E.STUDIO_GAME_SPEED) { console.log('[game-speed] honoured ' + E.STUDIO_GAME_SPEED); put('[game-speed] honoured ' + E.STUDIO_GAME_SPEED); }
put('[studio-test] RUN Game.Tests.S.Quick'); put('[studio-test] PASS Game.Tests.S.Quick');
if (/long/.test(mode)) { put('[studio-test] RUN Game.Tests.Long.Wait'); for (let i = 0; i < 50; i += 1) { nap(1000); put('tick ' + i); } put('[studio-test] PASS Game.Tests.Long.Wait'); }
put('[studio-test] RUN Game.Tests.S.Last');
if (/red/.test(mode)) { put('[studio-test] FAIL Game.Tests.S.Last'); console.log('Failed : Game.Tests.S.Last'); process.exit(1); }
put('[studio-test] PASS Game.Tests.S.Last');
process.exit(0);
`);
  // The watch judges a limit at a look that found new lines: the long test logs a line a second, as a game does.
  const W = { log: 'logs/play-*.log', test: '^\\[studio-test\\] RUN (.+)$', testMaxMin: 1, everySec: 0.5 };
  const SP = { n: 2, slip: 1.25, pinned: ['Game.Tests.P'] };
  const META = { train: 'TR-1', round: 1, mode: 'batch', tests: 'all', lanes: [{ task: 'T-101', agent: 'porter-a', head: 'a'.repeat(40) }], repo: fwd(S), tip: 'b'.repeat(40), stop: false };
  let n = 0;
  const landA = (mode, { env = ON, meta = { ...META, speed: SP }, durations = null } = {}) => {
    const cwd = path.join(T, `run-${++n}`);
    fs.mkdirSync(cwd, { recursive: true });
    setEngines({ unity: { land: `node "${fwd(stubA)}" ${mode} logs/play-${n}.log`, cwd: fwd(cwd), timeoutMin: 5, rules: false, play: { watch: W } } });
    fs.writeFileSync(evFile, '');
    fs.rmSync(path.join(S, '.studio', 'engine', 'durations.json'), { force: true });
    if (durations) write(S, '.studio/engine/durations.json', JSON.stringify({ unity: durations }));
    const probe = path.join(S, '.probe-342f-gate.mjs');
    fs.writeFileSync(probe, `import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const logs = [];
const r = await runUnityGate({ engine: 'unity', landMeta: ${JSON.stringify(meta)}, env: process.env, log: (m) => logs.push(String(m)) });
console.log(JSON.stringify({ ...r, logs }));`);
    const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
    let told = {}; try { told = JSON.parse(readT(path.join(cwd, 'told.json'))); } catch { /* not run */ }
    return { ...lastJson(r.stdout), told, all: allEv(), land: evs(/^engine\.land$/), durations: readJ('.studio/engine/durations.json') };
  };
  const brief = (r) => ({ status: r.status, why: String(r.why || '').slice(0, 160), speed: r.speed, hung: r.hung, told: r.told, land: r.land.map((e) => e.meta?.speed), types: r.all.map((e) => e.type), raw: r._raw });
  try {
    // ---- f2 (the land run's side) and f-i3's environment route ----
    const batch = landA('quick');
    const modes = {
      byName: landA('quick', { env: { ...ON, STUDIO_LAND_PROBE: '1', STUDIO_LAND_RETRY: '1', STUDIO_LAND_RETRY_TESTS: 'Game.Tests.S.Last' }, meta: { ...META, mode: 'by-name', speed: SP } }),
      full: landA('quick', { env: { ...ON, STUDIO_LAND_PROBE: '1', STUDIO_LAND_FULL: '1' }, meta: { ...META, mode: 'full', lanes: [], speed: SP } }),
      alone: landA('quick', { env: { ...ON, STUDIO_LAND_PROBE: '1' }, meta: { ...META, mode: 'target', lanes: [], speed: SP } }),
      probe: landA('quick', { env: { ...ON, STUDIO_LAND_PROBE: '1' }, meta: { ...META, speed: SP } }),
      ahead: landA('quick', { env: { ...ON, STUDIO_GAME_SPEED: '2', STUDIO_GAME_SPEED_SLIP: '1', STUDIO_LAND_PROBE: '1' }, meta: null }),
    };
    const callerEnv = landA('quick', { env: { ...ON, STUDIO_GAME_SPEED: '99', STUDIO_GAME_SPEED_SLIP: '3', STUDIO_GAME_SPEED_1X: 'X' } });
    const callerOnly = landA('quick', { env: { ...ON, STUDIO_GAME_SPEED: '99' }, meta: META });
    const none = (r) => r.told.speed === '' && r.told.slip === '' && r.told.one === '';
    await guard('3.42 (f2a) HANDED ON, the land run\'s side: a train\'s complete batch run told a speed gets STUDIO_GAME_SPEED=2, _SLIP=1.25 and _1X (the pinned classes); a by-name step, the owed full run, the target alone, a probe (STUDIO_LAND_PROBE=1) and a land-ahead run (no train meta, the train\'s environment) get none, even when asked; a STUDIO_GAME_SPEED in the caller\'s own environment never reaches the land command: the stored speed is what it gets, and with none stored it gets nothing (fails before: no variable is handed on)', () => [
      batch.told.speed === '2' && batch.told.slip === '1.25' && batch.told.one === 'Game.Tests.P' && Object.values(modes).every(none) && callerEnv.told.speed === '2' && callerEnv.told.slip === '1.25' && callerEnv.told.one === 'Game.Tests.P' && none(callerOnly),
      J({ batch: batch.told, modes: Object.fromEntries(Object.entries(modes).map(([k, v]) => [k, v.told])), callerEnv: callerEnv.told, callerOnly: callerOnly.told })]);

    // ---- f3 honoured or not ----
    fs.rmSync(path.join(S, SPEED), { force: true }); // f2a's silent batch run already said today's warning
    const yes = landA('honour');
    const no1 = landA('quick');
    const no1Warn = evs(/^task\.train\.unity\.speed_not_honoured$/).length;
    const no2 = landA('quick');
    const no2Warn = evs(/^task\.train\.unity\.speed_not_honoured$/).length;
    await guard('3.42 (f3) HONOURED OR NOT: a run that prints "[game-speed] honoured 2" carries speed { asked 2, honoured true, slip 1.25 } on its result and on engine.land and records its length at speed 2; one that does not carries honoured false, its length is recorded as a normal-speed run (no speed), and a warn event task.train.unity.speed_not_honoured goes out once a day (the second silent run sends none) (fails before: no speed on any result)', () => [
      yes.status === 'pass' && J(yes.speed) === J({ asked: 2, honoured: true, slip: 1.25 }) && J(yes.land[0]?.meta?.speed) === J(yes.speed) && yes.durations?.unity?.[0]?.speed === 2
        && no1.status === 'pass' && J(no1.speed) === J({ asked: 2, honoured: false, slip: 1.25 }) && J(no1.land[0]?.meta?.speed) === J(no1.speed) && no1.durations?.unity?.length === 1 && !('speed' in no1.durations.unity[0])
        && no1Warn === 1 && no2Warn === 0 && no2.speed?.honoured === false, J({ yes: brief(yes), no1: brief(no1), d: [yes.durations, no1.durations], warn: [no1Warn, no2Warn] })]);

    // ---- f4 the owner's example, then through a real watch ----
    const lw = await import(u('harness/land-watch.mjs').slice(1, -1));
    const sc = typeof lw.speedScaled === 'function' ? lw.speedScaled : () => NaN;
    const ex = { s2s1: sc(1, { n: 2, slip: 1 }), s2s125: sc(1, { n: 2, slip: 1.25 }), s1: sc(1, { n: 1, slip: 1.25 }), s100: sc(1, { n: 100, slip: 1 }), floor: lw.SPEED_FLOOR_MIN };
    const hung2 = landA('long-honour');
    const fine1 = landA('long-honour', { meta: { ...META, speed: { n: 1, slip: 1.25 } } });
    const silent2 = landA('long');
    await guard('3.42 (f4) THE OWNER\'S EXAMPLE: a 1 min per-test limit at speed 2, slip 1 is 30 s; slip 1.25: 37.5 s; speed 1: 1 min; speed 100: the floor (30 s); then a real watch (testMaxMin 1): a stand-in test of 50 s is ended as hung at speed 2 when the run honoured it (limit 37.5 s), passes at speed 1, and passes at speed 2 when the run did not say it honoured it (no figure scaled) (fails before: no scaling)', () => [
      ex.s2s1 === 0.5 && ex.s2s125 === 0.625 && ex.s1 === 1 && ex.s100 === 0.5 && ex.floor === 0.5
        && hung2.status === 'red' && hung2.hung?.test === 'Game.Tests.Long.Wait' && hung2.hung?.rule === 'test' && hung2.hung.minutes >= 0.6 && hung2.hung.minutes < 0.84 && hung2.speed?.honoured === true
        && fine1.status === 'pass' && !fine1.hung && silent2.status === 'pass' && !silent2.hung && silent2.speed?.honoured === false, J({ ex, hung2: brief(hung2), fine1: brief(fine1), silent2: brief(silent2) })]);

    // ---- f-i1 nothing gets longer, no red turns to a pass ----
    const sweep = [];
    for (const N of [1, 1.01, 1.5, 2, 3.7, 5, 20, 100]) for (const s of [1, 1.25, 2, 3]) for (const t of [0.1, 0.25, 0.5, 1, 7, 120]) sweep.push({ N, s, t, v: sc(t, { n: N, slip: s }) });
    const longer = sweep.filter((x) => !(x.v <= x.t) || !(x.v >= Math.min(x.t, 0.5)));
    const reds = { a: landA('red-honour'), b: landA('red'), c: landA('red-honour', { meta: { ...META, speed: { n: 100, slip: 3 } } }), d: landA('red-honour', { meta: { ...META, speed: { n: 1.5, slip: 1 } } }) };
    const tr = await import(u('harness/engine-tracks.mjs').slice(1, -1));
    const est = [1, 2, 5, 100].map((N) => { try { return tr.expectedMinutes('unity', { root: S, kind: 'land', speed: N, slip: 3 }).minutes; } catch { return NaN; } });
    await guard('3.42 (f-i1) ADVERSARIAL: over 8 speeds x 4 slips x 6 limits no scaled figure is above the figure at normal speed (and none under the floor unless the figure itself is); a red stand-in run at speed 2 honoured, not honoured, at 100 x 3 and at 1.5 x 1 stays red on its test (fails before: no scaling function)', () => [
      sweep.length === 192 && !longer.length && Object.values(reds).every((r) => r.status === 'red' && J(r.failures) === J(['Game.Tests.S.Last'])) && est.every((x) => x === null || Number.isFinite(x)),
      J({ longer: longer.slice(0, 10), reds: Object.fromEntries(Object.entries(reds).map(([k, v]) => [k, brief(v)])), est })]);

    // ---- f5 per speed ----
    setEngines({ unity: { land: 'node x.mjs', play: { times: 'results/play-*.xml' } } });
    const RD = path.join(T, 'times');
    const xml = (secs) => `<testsuite>${Object.entries(secs).map(([c, s]) => `<testcase classname="${c}" name="Run" time="${s}"/>`).join('')}</testsuite>`;
    let k = 0;
    const rt = await import(u('harness/rules-times.mjs').slice(1, -1));
    const rec = (secs, speed) => { k += 1; fs.rmSync(path.join(RD, 'results'), { recursive: true, force: true }); write(RD, `results/play-${k}.xml`, xml(secs)); return rt.recordPlayTimes(S, 'unity', { dir: RD, since: Date.now() - 60000, ...(speed ? { speed } : {}) }); };
    fs.rmSync(path.join(S, '.studio', 'engine', 'unity-times.json'), { force: true });
    for (const s of [60, 66, 72]) rec({ 'Game.Tests.A': s });
    const fx = (o) => { try { return rt.playFixtures(S, 'unity', o).find((x) => x.name === 'Game.Tests.A')?.minutes ?? null; } catch { return 'error'; } };
    const one = fx(); const scaled0 = fx({ speed: 2, slip: 1.25 });
    rec({ 'Game.Tests.A': 30 }, 2); rec({ 'Game.Tests.A': 36 }, 2);
    const scaled2 = fx({ speed: 2, slip: 1.25 }); const normal2 = fx();
    rec({ 'Game.Tests.A': 24 }, 2);
    const own3 = fx({ speed: 2, slip: 1.25 }); const normal3 = fx();
    const durs = [...[10, 12, 14].map((m) => ({ kind: 'land', ms: m * 60000, status: 'pass', at: new Date().toISOString() })), ...[4, 5].map((m) => ({ kind: 'land', ms: m * 60000, status: 'pass', speed: 2, at: new Date().toISOString() }))];
    write(S, '.studio/engine/durations.json', JSON.stringify({ unity: durs }));
    const em = (o) => { try { return tr.expectedMinutes('unity', { root: S, kind: 'land', ...o }); } catch { return { error: true }; } };
    const e1 = em({}); const e2a = em({ speed: 2, slip: 1.25 });
    write(S, '.studio/engine/durations.json', JSON.stringify({ unity: [...durs, { kind: 'land', ms: 6 * 60000, status: 'pass', speed: 2, at: new Date().toISOString() }] }));
    const e2b = em({ speed: 2, slip: 1.25 }); const e1b = em({});
    await guard('3.42 (f5) PER SPEED: Play Mode fixture times recorded at speed 2 and at normal speed are kept apart (the normal median stays 1.1 min); at speed 2 with fewer than 3 runs at that speed the estimate is the scaled figure (1.1 x 1.25 / 2 = 0.69), from 3 runs on their own median (0.5); land-run lengths the same (normal median 12 min; at speed 2 the scaled 7.5 min with 2 runs at speed, their own median 5 min with 3) (fails before: speeds mixed, no per-speed estimate)', () => [
      one === 1.1 && normal2 === 1.1 && normal3 === 1.1 && Math.abs(scaled0 - 0.69) < 0.011 && Math.abs(scaled2 - 0.69) < 0.011 && own3 === 0.5
        && e1.minutes === 12 && e1b.minutes === 12 && e2a.minutes === 7.5 && e2b.minutes === 5, J({ one, scaled0, scaled2, normal2, own3, normal3, e1, e2a, e2b, e1b })]);

    // ---- f7 engine.land fields and the digest ----
    const dEv = [...yes.all, ...no1.all, ...hung2.all, { ts: new Date().toISOString(), type: 'task.train.unity.speed_miss', meta: { engine: 'unity', test: 'Game.Tests.C.Run', speed: 2 } }];
    fs.writeFileSync(path.join(T, 'ev7.json'), JSON.stringify(dEv));
    write(S, SPEED, JSON.stringify({ speed: 2, slip: 1.25, by: 'pat', why: 'faster checks tonight', at: new Date().toISOString() }));
    const dig = path.join(S, '.probe-342f-digest.mjs');
    fs.writeFileSync(dig, `import fs from 'node:fs';
import { buildDigest } from ${u('harness/digest.mjs')};
const events = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(T, 'ev7.json'))}, 'utf8'));
const d = await buildDigest({ root: process.cwd(), events, env: process.env });
console.log(JSON.stringify({ text: d.text }));`);
    const dOn = lastJson(spawnSync(process.execPath, [dig], { windowsHide: true, cwd: S, env: envOf(ON), encoding: 'utf8', timeout: 120000 }).stdout);
    const dOff = lastJson(spawnSync(process.execPath, [dig], { windowsHide: true, cwd: S, env: envOf(OFF), encoding: 'utf8', timeout: 120000 }).stdout);
    const dl = String(dOn.text || '').split('\n').filter((l) => /^Dev speed:/.test(l));
    await guard('3.42 (f7) engine.land carries speed { asked, honoured, slip } with the switch on and a speed set (f3); the digest has one "Dev speed:" line with the switch on: the speed in force (2x, slip 1.25, unity), the land runs at speed in 24 h (2 honoured) and the speed misses (1); none with the switch off (fails before: no such line)', () => [
      dl.length === 1 && /unity at 2x/.test(dl[0]) && /slip 1\.25/.test(dl[0]) && /2 land runs at speed in 24 h/.test(dl[0]) && /1 speed miss\b/.test(dl[0]) && !/Dev speed/.test(dOff.text || ''), J({ dl, on: String(dOn.text || dOn._raw).slice(-500), off: String(dOff.text || dOff._raw).slice(-200) })]);

    // ---- f-off: a speed stored from before, the switch off ----
    write(S, SPEED, JSON.stringify({ speed: 4, slip: 1, by: 'pat', why: 'from before', at: new Date().toISOString(), pinned: ['Game.Tests.P'] }));
    const offA = landA('long-honour', { env: OFF, meta: { ...META, speed: SP } });
    const offB = landA('long-honour', { env: OFF, meta: META });
    const shape = (r) => ({ status: r.status, why: r.why, keys: Object.keys(r).filter((x) => !['ms', 'at', 'waitMs', 'measured', 'logs', 'all', 'land', 'durations', 'told'].includes(x)).sort(), types: r.all.map((e) => e.type), meta: Object.keys(r.land[0]?.meta || {}).sort(), msg: r.land[0]?.msg, logs: (r.logs || []).map((l) => l.replace(/run-\d+/g, 'run-N')), dur: (r.durations?.unity || []).map((d) => Object.keys(d).sort()) });
    await guard('3.42 (f-off-2) STUDIO_DEV_SPEED off, a speed stored from before and the train\'s meta asking for one: the land command gets no variable, the 50 s test is not ended (no figure scaled), and the events, engine.land fields, message, result fields, log lines and recorded length are those of a run asked nothing (today\'s call)', () => [
      none(offA) && offA.status === 'pass' && !offA.hung && !('speed' in offA) && J(shape(offA)) === J(shape(offB)), J({ a: shape(offA), b: shape(offB), told: offA.told })]);
  } catch (e) { report?.('3.42 (f-A) part A crashed', false, String(e?.stack || e).slice(0, 1500)); }

  // ================= Part B: the train =================
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const target = 'port/main';
git('checkout', '-q', '--detach', target);
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const probe = E.STUDIO_LAND_PROBE === '1';
const told = { speed: E.STUDIO_GAME_SPEED || '', slip: E.STUDIO_GAME_SPEED_SLIP || '', one: E.STUDIO_GAME_SPEED_1X || '', full: E.STUDIO_LAND_FULL === '1' };
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, probe, named, target: before, code, ...told, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('checkout', '-q', '--detach', before); done(2); }
if (probe) console.log('[land-probe] honoured');
const fast = Number(told.speed) > 1;
if (fast) console.log('[game-speed] honoured ' + told.speed);
const pinned = told.one ? told.one.split(';') : [];
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const all = files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = git('show', 'HEAD:' + f).stdout; const cls = 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1]; const has = (re) => { const m = re.exec(t); return Boolean(m && files.includes(m[1])); }; const atSpeed = fast && !pinned.includes(cls); return { name: cls + '.Run', red: has(/red-if:\\s*(\\S+)/) || (atSpeed && has(/red-if-speed:\\s*(\\S+)/)) || (!atSpeed && has(/red-unless-speed:\\s*(\\S+)/)) }; }).filter((t) => !named || named.includes(t.name));
const fails = all.filter((t) => t.red).map((t) => t.name);
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
for (const t of fails) console.log('Failed : ' + t + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (!fails.length && !probe) git('branch', '-f', target, 'HEAD');
git('checkout', '-q', '--detach', before);
done(fails.length ? 1 : 0, { fails, ran: all.length });
`);
  const trainCode = `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
import { runUnityGate } from ${u('harness/unity-gate.mjs')};
const handed = []; const logs = []; const runs = [];
const land = async (a) => { const r = await runUnityGate(a); if (a.only !== 'compile') runs.push({ mode: a.landMeta?.mode || null, asked: a.landMeta?.speed?.n ?? null, named: a.env?.STUDIO_LAND_RETRY_TESTS || null, probe: a.env?.STUDIO_LAND_PROBE === '1', status: r.status, failures: r.failures || [], speed: r.speed || null }); return r; };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { land, handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, handed, runs, logs }));`;
  const runTrain = async (name, extra = {}) => {
    const f = path.join(S, `.probe-342f-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    child.stdout.on('data', (d) => { so += d; });
    await new Promise((res) => child.on('close', res));
    return lastJson(so);
  };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy', 'decisions.jsonl']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  let m = 0;
  const FAIL = '^\\[studio-test\\] FAIL (.+)$';
  const world = ({ files, lanes, cfg = {} }) => {
    reset();
    m += 1;
    const R2 = path.join(T, `repo-${m}`); const GW = path.join(T, `gate-${m}`); const ctl = path.join(T, `ctl-${m}`);
    fs.mkdirSync(R2, { recursive: true });
    g(R2, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries(files)) write(R2, f, t);
    g(R2, 'add', '-A'); g(R2, 'commit', '-qm', 'start'); g(R2, 'checkout', '-q', '-b', 'dev'); g(R2, 'worktree', 'add', '-q', '--detach', GW, 'port/main');
    const heads = {};
    for (const [t, fs0] of Object.entries(lanes)) { const br = `feat/${t.toLowerCase()}`; g(R2, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, x] of Object.entries(fs0)) write(R2, f, x); g(R2, 'add', '-A'); g(R2, 'commit', '-qm', br); heads[t] = g(R2, 'rev-parse', br).stdout.trim(); g(R2, 'checkout', '-q', 'dev'); }
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R2), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, play: { watch: { log: `${fwd(T)}/ctl-${m}-play-*.log`, fail: FAIL } }, ...cfg } });
    return { R: R2, GW, ctl, heads };
  };
  const queue = (w, tasks) => { fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true }); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(tasks.map((task, i) => ({ task, agent: `porter-${i}`, branch: `feat/${task.toLowerCase()}`, head: w.heads[task], at: new Date(Date.now() + i).toISOString() })))); };
  const fullDue = (h) => write(S, '.studio/engine/unity-full-land.json', JSON.stringify({ at: new Date(Date.now() - h * 3600000).toISOString(), id: null }));
  const said = (a) => ({ id: a.id, landed: a.landed, handed: a.handed, runs: a.runs, raw: a._raw, logs: (a.logs || []).filter((l) => /speed|by name|full|landed|red/i.test(l)).slice(-10).map((l) => l.slice(0, 220)) });
  const files = { 'base.txt': 'base\n', 'tests/M1.cs': 'class M1 {}\n', 'tests/M2.cs': 'class M2 {}\n' };
  const FULL = { STUDIO_ENGINE_FULL_LAND_HOURS: '1' };
  try {
    // ---- f2 / f-i2 / f-i3: the train ----
    const w = world({ files, lanes: { 'T-201': { 'x.txt': 'x\n' }, 'T-202': { 'y.txt': 'y\n', 'tests/W.cs': 'class W {} // red-if-speed: y.txt\n' } }, cfg: { fullLandWhen: '00:00-23:59' } });
    queue(w, ['T-201', 'T-202']);
    fullDue(3);
    const set = setSpeed(2);
    // f-i3: a lane copy's own state file and the caller's environment ask for more.
    write(S, '.lanes/engine/T-201/.studio/engine/unity-speed.json', JSON.stringify({ speed: 50, slip: 1, by: 'builder-a', why: 'x', at: new Date().toISOString() }));
    const a = await runTrain('f2', { ...ON, ...FULL, STUDIO_GAME_SPEED: '99', STUDIO_GAME_SPEED_SLIP: '3' });
    const runs = runsOf(w.ctl);
    const fast = runs.filter((r) => r.speed);
    const both = (r) => [...r.srcs].sort().join(',') === ['feat/t-201', 'feat/t-202'].join(',');
    const kinds = { full: runs.filter((r) => r.full), byName: runs.filter((r) => r.named), alone: runs.filter((r) => !r.srcs.length) };
    await guard('3.42 (f2) HANDED ON, the train: the complete batch run of the train (both lanes, not by name, not a probe, not the full run) gets STUDIO_GAME_SPEED=2 and the slip; the owed full run (the target alone) and the by-name steps of the red that followed get none (the stand-in records what each run was told) (fails before: no run gets a speed)', () => [
      set.status === 0 && fast.length >= 1 && fast.every((r) => r.speed === '2' && r.slip === '1.25' && !r.probe && !r.named && !r.full && both(r)) && kinds.full.length >= 1 && kinds.byName.length >= 1
        && [...kinds.full, ...kinds.byName, ...kinds.alone].every((r) => r.speed === '' && r.slip === ''), J({ set: out(set).slice(0, 200), runs, a: said(a) })]);
    const moved = runs.filter((r) => r.code === 0 && !r.probe);
    await guard('3.42 (f-i2) ADVERSARIAL: the batch run at speed is red on W (red only at speed); W passes at speed on no run that decides: the by-name repeat ran at normal speed (its environment has no speed), and every run that moved the target was a normal-speed run or a complete green run at speed; no lane landed on a red at speed', () => [
      fast.some((r) => r.code === 1 && J(r.fails) === J(['Game.Tests.W.Run'])) && kinds.byName.every((r) => r.speed === '') && kinds.byName.some((r) => (r.named || []).includes('Game.Tests.W.Run'))
        && moved.every((r) => r.speed === '' || (r.code === 0 && !r.named && both(r))), J({ runs, landed: a.landed })]);
    await guard('3.42 (f-i3) ADVERSARIAL: a builder\'s shell cannot raise the speed: the command refuses it (f1); a speed of 50 in a lane copy\'s own state file and STUDIO_GAME_SPEED=99 in the train\'s caller environment are not used: the batch run got the main checkout\'s stored 2 with slip 1.25', () => [
      fast.length >= 1 && fast.every((r) => r.speed === '2' && r.slip === '1.25'), J(fast)]);

    // ---- f6 speed miss and pin ----
    const w6 = world({ files, lanes: { 'T-301': { 'c.txt': 'c\n', 'tests/C.cs': 'class C {} // red-unless-speed: c.txt\n' }, 'T-302': { 'q.txt': 'q\n' } } });
    setSpeed(2);
    queue(w6, ['T-301']);
    write(S, '.studio/engine/unity-full-land.json', JSON.stringify({ at: new Date().toISOString(), id: null }));
    const t1 = await runTrain('f6a', { ...ON, ...FULL });
    fs.rmSync(path.join(S, '.studio', 'train', 'unity-queue.json'), { force: true });
    fullDue(3);
    const t2 = await runTrain('f6b', { ...ON, ...FULL });
    const miss = evs(/^task\.train\.unity\.speed_miss$/);
    const pinned = readJ(SPEED)?.pinned || [];
    queue(w6, ['T-302']);
    write(S, '.studio/engine/unity-full-land.json', JSON.stringify({ at: new Date().toISOString(), id: null }));
    const t3 = await runTrain('f6c', { ...ON, ...FULL });
    const r6 = runsOf(w6.ctl);
    const next = r6.filter((r) => r.srcs.includes('feat/t-302') && r.speed);
    const un = cmd(['unpin', 'Game.Tests.C', '--engine', 'unity', '--by', 'pat', '--why', 'fixed at speed'], ON);
    const unB = cmd(['unpin', 'Game.Tests.C', '--engine', 'unity', '--by', 'pat', '--why', 'fixed at speed'], { ...ON, CLAUDECODE: '1', STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-a' });
    const after = readJ(SPEED)?.pinned || [];
    await guard('3.42 (f6) SPEED MISS AND PIN: a batch run at speed passes C (it fails only at normal speed) and lands; the owed full run at normal speed is red on C: one task.train.unity.speed_miss (the test, speed 2), the class Game.Tests.C on the pin list in the speed state file, and the next batch run gets STUDIO_GAME_SPEED_1X=Game.Tests.C; `speed unpin` by a person takes it off (a builder\'s shell is refused) (fails before: no event, no pin)', () => [
      (t1.landed || []).includes('T-301') && r6.some((r) => r.speed === '2' && r.code === 0 && r.srcs.includes('feat/t-301')) && r6.some((r) => r.full && r.code === 1 && (r.fails || []).includes('Game.Tests.C.Run'))
        && miss.length === 1 && miss[0].meta?.test === 'Game.Tests.C.Run' && miss[0].meta?.speed === 2 && J(pinned) === J(['Game.Tests.C'])
        && next.length >= 1 && next.every((r) => r.one === 'Game.Tests.C') && unB.status === 1 && un.status === 0 && J(after) === J([]), J({ t1: said(t1), t2: said(t2), t3: said(t3), r6, miss: miss.map((e) => e.meta), pinned, after, un: out(un).slice(0, 200) })]);

    // ---- f-off: the train with a stored speed and the switch off ----
    const wo = world({ files, lanes: { 'T-401': { 'x.txt': 'x\n' } } });
    queue(wo, ['T-401']);
    write(S, SPEED, JSON.stringify({ speed: 4, slip: 1, by: 'pat', why: 'from before', at: new Date().toISOString(), pinned: ['Game.Tests.M1'] }));
    const ao = await runTrain('off', OFF);
    const ro = runsOf(wo.ctl);
    await guard('3.42 (f-off-3) STUDIO_DEV_SPEED off, a speed and a pin stored from before: the train\'s batch run gets no STUDIO_GAME_SPEED, _SLIP or _1X, its result has no speed, no speed event goes out, and the lane lands as today', () => [
      ro.length >= 1 && ro.every((r) => r.speed === '' && r.slip === '' && r.one === '') && (ao.runs || []).every((r) => !r.speed && r.asked === null) && !evs(/speed/).length && (ao.landed || []).includes('T-401'), J({ ro, a: said(ao) })]);
  } catch (e) { report?.('3.42 (f-B) part B crashed', false, String(e?.stack || e).slice(0, 1500)); }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
