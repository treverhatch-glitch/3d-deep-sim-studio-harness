/**
 * qa/selftest-300j.mjs — 3.00 (j): one train carries everything queued, and boards late. One batch of every Play Mode
 * class, oldest first; landParts on by default; lanes queued since the pick board before the first land run when they
 * merge, compile and fit engines.<x>.boardMaxMin; a red bigger tree takes its round off; train status says who rides when.
 * Scaffolding as qa/selftest-299a.mjs: a studio copy, made-up engine repos, stand-ins for the land script, the rules tests
 * and the compile check.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest300J({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300j-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_ENGINE_RETRY_STAGES: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_TEST_FREEMEM_MB: '64000',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300j-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `300j-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-300j.jsonl');
  const envOf = () => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S });
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-300j-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const events = (re) => { try { return fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => re.test(e.type || '')); } catch { return []; } };

  // The engine repo: Sim/<system> folders (rules.focus.auto systems), Game/Rules (read by every shard), Art (rules.ignore).
  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Game/Rules/Core.cs': 'class Core { }\n', 'Art/View/V.txt': 'v\n' })) write(R, f, t);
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
  // The land script's stand-in: records what it was told and merges; a merged tree that holds LANDRED is red.
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
const before = git(gw, 'rev-parse', 'HEAD').stdout.trim();
for (const s of srcs) { const m = git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git(gw, 'merge', '--abort'); git(gw, 'reset', '-q', '--hard', before); process.exit(2); } }
const files = git(gw, 'diff', '--name-only', before, 'HEAD').stdout.split('\\n').filter(Boolean);
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, files, green: E.STUDIO_RULES_GREEN ?? null, play: E.STUDIO_PLAY_MODE ?? null, probe: E.STUDIO_LAND_PROBE ?? null }) + '\\n');
const red = git(gw, 'grep', '-l', 'LANDRED', 'HEAD').stdout.trim();
if (red || E.STUDIO_LAND_PROBE === '1') git(gw, 'reset', '-q', '--hard', before);
process.exit(red ? 1 : 0);
`);
  // The rules tests' stand-in, one filter per run: Cat=Fees (and the whole run) is red when Sim/Fees/Fees.cs holds BAD.
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs'; import path from 'node:path';
const [ctl, filter = 'ALL'] = process.argv.slice(2);
let fees = ''; try { fees = fs.readFileSync(path.join('Sim', 'Fees', 'Fees.cs'), 'utf8'); } catch {}
const bad = (filter === 'ALL' || filter === 'Cat=Fees') && fees.includes('BAD');
fs.appendFileSync(ctl + '-rules.jsonl', JSON.stringify({ filter }) + '\\n');
console.log('  ' + (bad ? 'Failed' : 'Passed') + ' Game.Rules.FeesTests.Charges [3 ms]');
process.exit(bad ? 1 : 0);
`);
  // The compile check's stand-in: red when a file under Art or Sim holds NOCOMPILE.
  const compileStub = path.join(T, 'compile-stub.mjs');
  fs.writeFileSync(compileStub, `import fs from 'node:fs'; import path from 'node:path';
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
const bad = ['Art', 'Sim'].filter((d) => fs.existsSync(d)).flatMap(walk).find((f) => fs.readFileSync(f, 'utf8').includes('NOCOMPILE'));
if (bad) { console.log(bad.split(path.sep).join('/') + '(1,1): error CS0103: The name NOCOMPILE does not exist'); process.exit(1); }
`);
  const rulesOf = (ctl) => ({
    test: `node "${fwd(rulesStub)}" "${fwd(ctl)}" ALL`,
    focus: { test: `node "${fwd(rulesStub)}" "${fwd(ctl)}" "{filter}"`, auto: [{ root: 'Sim', paths: ['Sim/{name}/'], filter: 'Cat={name}' }], fullEveryHours: 0 },
    shards: { keep: 'reads' }, ignore: ['Art'],
  });
  const cfgFor = (E, ctl, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, batchMax: 8, rules: rulesOf(ctl), ...extra });
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const qFile = path.join(S, '.studio', 'train', 'unity-queue.json');
  const qTasks = () => { try { return JSON.parse(fs.readFileSync(qFile, 'utf8')).map((e) => e.task); } catch { return []; } };
  let qn = 0;
  const entry = (E, [task, branch, tag]) => ({ task, agent: `porter-${task}`, branch, head: E.heads[branch], at: new Date(Date.parse('2026-11-20T00:00:00Z') + (qn += 1000)).toISOString(), ...(tag ? { tag } : {}) });
  const queue = (E, ls) => { fs.mkdirSync(path.dirname(qFile), { recursive: true }); fs.writeFileSync(qFile, JSON.stringify(ls.map((l) => entry(E, l)))); };
  // atRules: lanes queued at each call of the rules check (the i-th list at the i-th call); atLand: lanes queued as the land run starts.
  const TRAIN = (E, { atRules = [], atLand = [], opts = {} } = {}) => `import fs from 'node:fs'; import { runUnityTrain } from ${u('harness/unity-train.mjs')};
import { rulesGate } from ${u('harness/engine-rules.mjs')};
const qf = ${JSON.stringify(qFile)}; const atRules = ${JSON.stringify(atRules.map((ls) => ls.map((l) => entry(E, l))))}; const atLand = ${JSON.stringify(atLand.map((l) => entry(E, l)))};
const add = (ls) => { if (ls?.length) fs.writeFileSync(qf, JSON.stringify([...JSON.parse(fs.readFileSync(qf, 'utf8')), ...ls])); };
let calls = 0; let landed = false; const logs = []; const handed = [];
const deps = { board: () => ({ inProgress: [], backlog: [], done: [] }), handBack: (lane) => handed.push(lane.task),
  rulesGate: (o) => { add(atRules[calls++]); return rulesGate(o); }, markRunning: () => { if (!landed) { landed = true; add(atLand); } } };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps, ...${JSON.stringify(opts)} });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: r.dropped, deferred: r.deferred, handed, runs: r.runs, boarded: r.boarded || null, batch: r.batch, message: r.message, logs: logs.filter((l) => /board|no longer read|landParts|lands in parts/.test(l)) }));`;
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const boardedEv = () => events(/\.boarded$/);
  const VIEW = (n) => ({ [`Art/View/V${n}.txt`]: `v${n}\n` });
  const RULES_LANE = { 'Game/Rules/Bank.cs': 'class Bank { }\n' };

  try {
    // ================= (a, b) one batch of both Play Mode classes, oldest first; batchGroup set: one notice =================
    {
      resetState();
      const E = engineRepo({ 'port/r1': { 'Game/Rules/R1.cs': 'r1\n' }, 'port/x': VIEW(1), 'port/r2': { 'Game/Rules/R2.cs': 'r2\n' }, 'port/y': VIEW(2), 'port/r3': { 'Game/Rules/R3.cs': 'r3\n' } });
      const ctl = path.join(T, 'ctl-a');
      setEngines({ unity: cfgFor(E, ctl, { rules: false, batchMax: 4, batchGroup: 'play', play: { focus: { skip: ['^Game/Rules/'] } } }) });
      queue(E, [['T-1', 'port/x'], ['T-2', 'port/r1'], ['T-3', 'port/y'], ['T-4', 'port/r2'], ['T-5', 'port/r3']]);
      const r1 = probe(TRAIN(E));
      const notes = (r1.logs || []).filter((l) => /no longer read/.test(l));
      await guard('3.00 (j1) a queue of lanes of both Play Mode classes (full T-1, T-3; skip T-2, T-4, T-5) rides ONE train up to the cap, oldest first: T-1..T-4 land, T-5 waits; with batchGroup "play" still set the train logs once that it is no longer read (fails before this fix: the batch was the head\'s class only, T-1 and T-3)', () => [
        r1.landed?.join() === 'T-1,T-2,T-3,T-4' && qTasks().join() === 'T-5' && !/class/.test(r1.batch || '') && notes.length === 1 && /engines\.unity\.batchGroup is no longer read/.test(notes[0]), J({ r1, q: qTasks() })]);
    }

    // ================= (c, d, j) a view-only lane queued during the rules check boards and lands; no shard runs for it =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1) });
      const ctl = path.join(T, 'ctl-d');
      setEngines({ unity: cfgFor(E, ctl) });
      queue(E, [['T-1', 'port/a']]);
      const r1 = probe(TRAIN(E, { atRules: [[['T-2', 'port/v']]] }));
      const runs = lines(`${ctl}-runs.jsonl`);
      const rr = lines(`${ctl}-rules.jsonl`);
      const ev = boardedEv();
      await guard('3.00 (j2) T-2 (view-only, under rules.ignore) queued while the rules check of T-1 ran boards before the land run: one land run lands T-1 and T-2 told STUDIO_RULES_GREEN=1, no rules shard runs for T-2 (2 shard runs, both the batch\'s), the log, the boarded event and the summary say "T-2 boarded after the rules check: 0 shard(s) ran" (fails before this fix: the batch was fixed at the pick and T-2 waited a whole train)', () => [
        r1.landed?.join() === 'T-1,T-2' && runs.length === 1 && runs[0].green === '1' && runs[0].files.includes('Art/View/V1.txt') && rr.length === 2 && !qTasks().length
          && r1.logs?.some((l) => /T-2 boarded after the rules check: 0 shard\(s\) ran/.test(l)) && ev.length === 1 && ev[0].meta?.tasks?.join() === 'T-2' && /T-2 boarded after the rules check/.test(r1.message || ''), J({ r1, runs, rr, ev })]);
      await guard('3.00 (j3) landParts is on by default, and a studio with no play.focus has no skip lanes: the batch lands in one part and the log says nothing about parts (fails if the new default split or spoke for a studio that never set play.focus)', () => [
        runs.length === 1 && !r1.logs?.some((l) => /landParts|lands in parts/.test(l)) && !events(/\.land_parts$/).length, J({ r1, runs })]);
    }

    // ================= (e) a joiner that would run a shard recorded at 30 min does not board; it rides the next train =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/f': { 'Sim/Fees/Fees2.cs': 'class Fees2 { }\n' } });
      const ctl = path.join(T, 'ctl-e');
      setEngines({ unity: cfgFor(E, ctl) });
      queue(E, [['T-1', 'port/a']]);
      write(S, '.studio/engine/unity-rules.json', `${JSON.stringify({ trees: {}, runs: [], partStats: { 'Cat=Fees': { seconds: 1800, runs: [1800, 1800, 1800, 1800] } } })}\n`);
      const r1 = probe(TRAIN(E, { atRules: [[['T-3', 'port/f']]] }));
      const q1 = qTasks();
      const st = probe(`import { unityStatusText } from ${u('harness/unity-train.mjs')}; console.log(JSON.stringify({ t: unityStatusText(process.cwd(), { engine: 'unity' }) }));`);
      const r2 = probe(TRAIN(E));
      await guard('3.00 (j4) T-3, queued during the rules check, changes Sim/Fees, whose shard Cat=Fees has a recorded median of 30 min: it does not board (the train is not held), the log says why ("about 30 min ... more than engines.unity.boardMaxMin 10"), it is not handed back, train status says "T-3 next", and the next train lands it (fails before this fix: no boarding at all; a boarding without the estimate would hold the train 30 min)', () => [
        r1.landed?.join() === 'T-1' && q1.join() === 'T-3' && !r1.handed?.length && !r1.boarded && r1.logs?.some((l) => /T-3 did not board: boarding would add about 30 min of rules check \(1 shard\(s\) to run\), more than engines\.unity\.boardMaxMin 10/.test(l))
          && /Who rides when: T-3 next \(waited [0-9]+ (min|h)\)/.test(st.t || '') && r2.landed?.join() === 'T-3', J({ r1, q1, st: String(st.t || st._raw).slice(-800), r2 })]);
    }

    // ================= (f) joiners that do not merge or compile with the batch stay queued, not handed back =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/c': { 'Game/Rules/Bank.cs': 'class Bank { int other; }\n' }, 'port/n': { 'Art/View/N.txt': 'NOCOMPILE\n' } });
      const ctl = path.join(T, 'ctl-f');
      setEngines({ unity: cfgFor(E, ctl, { compileSearch: `node "${fwd(compileStub)}"` }) });
      queue(E, [['T-1', 'port/a']]);
      const r1 = probe(TRAIN(E, { atRules: [[['T-4', 'port/c'], ['T-5', 'port/n']]] }));
      const runs = lines(`${ctl}-runs.jsonl`);
      await guard('3.00 (j5) T-4 conflicts with T-1 in Game/Rules/Bank.cs and T-5 does not compile with the batch: neither boards, both stay queued in order, nobody is handed back, one log line each says why, and the train\'s result is as without them: T-1 landed on one land run, told green (fails before this fix: no boarding; a boarding that handed them back would blame lanes the queue door accepted)', () => [
        r1.landed?.join() === 'T-1' && runs.length === 1 && runs[0].green === '1' && !r1.handed?.length && !r1.dropped?.length && qTasks().join() === 'T-4,T-5' && !r1.boarded
          && r1.logs?.some((l) => /T-4 did not board: it conflicts with T-1 .*Game\/Rules\/Bank\.cs.*it stays queued/.test(l)) && r1.logs?.some((l) => /T-5 did not board: it does not compile with the batch .*NOCOMPILE/.test(l)), J({ r1, runs, q: qTasks() })]);
    }

    // ================= (g, j) a red bigger tree takes the round off again; the batch lands on its own green =================
    {
      resetState();
      const E = engineRepo({ 'port/a': { 'Sim/Fees/A.cs': 'class A { }\n' }, 'port/bad': { 'Sim/Fees/Fees.cs': 'class Fees { BAD }\n' } });
      const ctl = path.join(T, 'ctl-g');
      setEngines({ unity: cfgFor(E, ctl) });
      queue(E, [['T-1', 'port/a']]);
      // A stand-in shard runs in under a second, which records no time: a real one has its seconds on record.
      write(S, '.studio/engine/unity-rules.json', `${JSON.stringify({ trees: {}, runs: [], partStats: { 'Cat=Fees': { seconds: 5, runs: [5] } } })}\n`);
      const r1 = probe(TRAIN(E, { atRules: [[['T-6', 'port/bad']]] }));
      const runs = lines(`${ctl}-runs.jsonl`);
      await guard('3.00 (j6) T-6 boards on the estimate but the rules check of the batch with it is red: T-6 is taken off again (still queued, not handed back), boarding stops, and T-1 lands on its own green; no lane landed without being in a tree whose rules check passed (fails before this fix: no boarding; a boarding that kept the red tree would land T-6 untested or blame T-1)', () => [
        r1.landed?.join() === 'T-1' && runs.length === 1 && runs[0].green === '1' && !runs[0].files.includes('Sim/Fees/Fees.cs') && qTasks().join() === 'T-6' && !r1.handed?.length && !r1.dropped?.length && !r1.boarded
          && r1.logs?.some((l) => /T-6 did not board: the rules check of the batch with it is red .*the batch keeps its own green and boarding stops/.test(l)), J({ r1, runs })]);
    }

    // ================= (h) none after the land run started; board false; at most boardRounds =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1), 'port/w': VIEW(2) });
      const ctl = path.join(T, 'ctl-h1');
      setEngines({ unity: cfgFor(E, ctl) });
      queue(E, [['T-1', 'port/a']]);
      const r1 = probe(TRAIN(E, { atLand: [['T-7', 'port/v']] }));
      const q1 = qTasks();
      resetState();
      const E2 = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1) });
      setEngines({ unity: cfgFor(E2, path.join(T, 'ctl-h2'), { board: false }) });
      queue(E2, [['T-1', 'port/a']]);
      const r2 = probe(TRAIN(E2, { atRules: [[['T-2', 'port/v']]] }));
      const q2 = qTasks();
      resetState();
      const E3 = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1), 'port/w': VIEW(2) });
      setEngines({ unity: cfgFor(E3, path.join(T, 'ctl-h3'), { boardRounds: 1 }) });
      queue(E3, [['T-1', 'port/a']]);
      const r3 = probe(TRAIN(E3, { atRules: [[['T-2', 'port/v']], [['T-8', 'port/w']]] }));
      const q3 = qTasks();
      resetState();
      const E4 = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1), 'port/w': VIEW(2) });
      setEngines({ unity: cfgFor(E4, path.join(T, 'ctl-h4')) });
      queue(E4, [['T-1', 'port/a']]);
      const r4 = probe(TRAIN(E4, { atRules: [[['T-2', 'port/v']], [['T-8', 'port/w']]] }));
      await guard('3.00 (j7) a lane queued once the land run starts does not board (T-7 stays queued); with engines.unity.board false a lane queued during the rules check does not board; with boardRounds 1 T-2 boards and T-8, queued during that round\'s check, waits, while the default (3 rounds) boards both (fails before this fix: no boarding; without the limits a train could be held round after round)', () => [
        r1.landed?.join() === 'T-1' && q1.join() === 'T-7' && !r1.boarded
          && r2.landed?.join() === 'T-1' && q2.join() === 'T-2' && !r2.boarded && !r2.logs?.some((l) => /board/.test(l))
          && r3.landed?.join() === 'T-1,T-2' && q3.join() === 'T-8' && r3.boarded?.length === 1
          && r4.landed?.join() === 'T-1,T-2,T-8' && r4.boarded?.length === 2 && r4.boarded[1].after === 'boarding round 1', J({ r1, q1, r2, q2, r3, q3, r4 })]);
    }

    // ================= (i) a tag train boards only lanes of its tag =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1), 'port/w': VIEW(2) });
      setEngines({ unity: cfgFor(E, path.join(T, 'ctl-i')) });
      queue(E, [['T-1', 'port/a', 'art']]);
      const r1 = probe(TRAIN(E, { atRules: [[['T-9', 'port/w'], ['T-2', 'port/v', 'art']]], opts: { tag: 'art' } }));
      await guard('3.00 (j8) a train of tag art boards T-2 (tag art) and leaves T-9 (untagged, queued first) for an untagged train (fails before this fix: no boarding; a boarding by queue order alone would sweep an untagged lane into a tag train)', () => [
        r1.landed?.join() === 'T-1,T-2' && qTasks().join() === 'T-9' && r1.boarded?.[0]?.tasks?.join() === 'T-2', J({ r1, q: qTasks() })]);
    }

    // ================= (4) a lane left out for a conflict with a batch lane is at the head of the next pick =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/c': { 'Game/Rules/Bank.cs': 'class Bank { int other; }\n', 'Sim/Move/Move.cs': 'class Move { int c; }\n' }, 'port/v': VIEW(1), 'port/w': VIEW(2), 'port/x': VIEW(3) });
      setEngines({ unity: cfgFor(E, path.join(T, 'ctl-4'), { rules: false, batchMax: 2 }) });
      queue(E, [['T-1', 'port/a'], ['T-4', 'port/c'], ['T-10', 'port/v'], ['T-11', 'port/w'], ['T-12', 'port/x']]);
      const r1 = probe(TRAIN(E));
      const st = probe(`import { unityStatusText } from ${u('harness/unity-train.mjs')}; console.log(JSON.stringify({ t: unityStatusText(process.cwd(), { engine: 'unity' }) }));`);
      await guard('3.00 (j9) T-4, left out for a conflict with T-1 in the batch, keeps its place: the batch is T-1 and T-10, and T-4 is at the head of the queue; train status says "T-4 next", "T-11 next", "T-12 the one after (cap 2)" with how long each waited (fails before this fix: status said nothing of which train a lane rides)', () => [
        r1.landed?.join() === 'T-1,T-10' && r1.deferred?.[0]?.task === 'T-4' && qTasks().join() === 'T-4,T-11,T-12'
          && /Who rides when: T-4 next \(waited [^)]+\), T-11 next \(waited [^)]+\), T-12 the one after \(cap 2\) \(waited [^)]+\)/.test(st.t || ''), J({ r1, q: qTasks(), st: String(st.t || st._raw).slice(-800) })]);
    }
    // ================= (k) a joiner built on a lane (3.00 (k) stacks): it boards only when its base is in the batch =================
    {
      resetState();
      const E = engineRepo({ 'port/a': RULES_LANE, 'port/v': VIEW(1) });
      for (const [br, from, f] of [['port/s', 'port/a', 'Art/View/S.txt'], ['port/s2', 'port/v', 'Art/View/S2.txt']]) {
        g(E.R, 'checkout', '-q', '-B', br, from); write(E.R, f, 's\n'); g(E.R, 'add', '-A'); g(E.R, 'commit', '-qm', `${br} work`); g(E.R, 'checkout', '-q', 'dev');
        E.heads[br] = g(E.R, 'rev-parse', br).stdout.trim();
      }
      const stack = (base, br) => ({ after: [base], stackedOn: { task: base, engine: 'unity', branch: br, head: E.heads[br] } });
      write(S, 'studio/task-holds.json', `${JSON.stringify({ tasks: { 'T-13': stack('T-1', 'port/a'), 'T-14': stack('T-20', 'port/v') } })}\n`);
      setEngines({ unity: cfgFor(E, path.join(T, 'ctl-k')) });
      queue(E, [['T-20', 'port/v', 'art'], ['T-1', 'port/a']]);
      const r1 = probe(TRAIN(E, { atRules: [[['T-13', 'port/s'], ['T-14', 'port/s2']]] }));
      fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true });
      await guard('3.00 (j10) a joiner built on a lane of the batch (T-13 on T-1) boards and lands after its base; one built on a queued lane outside the batch (T-14 on T-20, tag art) does not board and stays queued, not handed back (fails before this fix: no boarding; a boarding that asked the hold without the batch order would hold T-13 or let T-14 land without its base)', () => [
        r1.landed?.join() === 'T-1,T-13' && r1.boarded?.[0]?.tasks?.join() === 'T-13' && qTasks().join() === 'T-20,T-14' && !r1.handed?.length, J({ r1, q: qTasks() })]);
    }
  } finally {
    for (const r of fs.readdirSync(T).filter((n) => /^repo-/.test(n))) g(path.join(T, r), 'worktree', 'prune');
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
