/**
 * qa/selftest-330q.mjs — 3.30 (q): at hand-in a lane's own changed tests run by name with the lanes queued ahead
 * (engines.<x>.queueTests), and crowded files (changed by 2 or more queued lanes) are named. Scaffolding as
 * qa/selftest-310h.mjs. A "test" is Tests/<Name>Tests.cs declaring `class <Name>Tests` with a line
 * `// EXPECT <file> <text>`: the rules stand-in passes it when that file holds that text.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest330Q({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330q-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    // 3.50 (c): STUDIO_DOOR_V2 off: this unit tests the queue door's wording before the switch (units 340* cover DOOR_V2 on).
    ...clean, ...ident, STUDIO_DOOR_V2: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-330q-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  // ---- a studio copy (its own git, events file, engine settings) ----
  const S = path.join(tmpRoot, `330q-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-330q.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-330q-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the runner's sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 80, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const queueFile = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8')); } catch { return []; } };
  const rlog = path.join(T, 'rules-log.jsonl');
  const llog = path.join(T, 'land-log.jsonl');
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  // ---- a made-up engine repo ----
  const HUD = Array.from({ length: 24 }, (_, i) => `// line ${i + 1}\n`).join('');
  const hudWith = (n) => HUD.replace(`// line ${n}\n`, `// line ${n} changed\n`);
  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'Sim/Fees.cs', 'class Fees { // rate 1\n}\n'); write(R, 'Ui/Hud.cs', HUD); write(R, 'x.txt', 'x\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, heads };
  };
  // The rules runner's stand-in (dotnet test's words): a FullyQualifiedName~ term selects the tests whose name holds it.
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs'; import path from 'node:path';
const filter = process.argv[2] || 'ALL';
fs.appendFileSync(${JSON.stringify(rlog)}, JSON.stringify({ filter }) + '\\n');
const dir = 'Tests';
const all = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : [];
const tests = all.map((t) => ({ name: 'Game.Tests.' + (/class\\s+(\\w+)/.exec(t) || [])[1] + '.Works', t }));
const sel = filter === 'ALL' ? tests : tests.filter((x) => filter.split('|').some((f) => { const m = /^\\s*FullyQualifiedName~(.+?)\\s*$/.exec(f); return m && x.name.includes(m[1]); }));
if (!sel.length) { console.log('No test matches the given testcase filter ' + filter); process.exit(0); }
let failed = 0;
for (const x of sel) {
  if (x.t.includes('SLOW')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  const m = /EXPECT (\\S+) (.+)/.exec(x.t);
  const ok = !m || (fs.existsSync(m[1]) && fs.readFileSync(m[1], 'utf8').includes(m[2].trim()));
  if (ok) console.log('  Passed ' + x.name + ' [1 ms]'); else { failed += 1; console.log('  Failed ' + x.name + ' [3 ms]'); console.log('  Error Message:'); console.log('   expected ' + m[2]); }
}
process.exit(failed ? 1 : 0);
`);
  const compileStub = path.join(T, 'compile-stub.mjs');
  fs.writeFileSync(compileStub, `console.log('Build succeeded.');\n`);
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(llog)}, '{}\\n'); process.exit(1);\n`);
  const rulesOf = (extra = {}) => ({
    test: `node "${fwd(rulesStub)}" ALL`,
    focus: { test: `node "${fwd(rulesStub)}" "{filter}"`, map: [{ match: '^Sim/(\\w+)/', filter: 'Category=$1' }], fullEveryHours: 0 },
    byName: true, timeoutMin: 5, ...extra,
  });
  const cfgFor = (E, extra = {}) => ({ land: `node "${fwd(landStub)}" {branch}`, target: 'port/main', cwd: fwd(E.R), timeoutMin: 5, rules: rulesOf(), quickCheck: `node "${fwd(compileStub)}"`, queueTests: 'edit', ...extra });
  const Q = (task, branch) => `import { queueUnityTask } from ${u('harness/unity-train.mjs')};
const r = queueUnityTask(process.cwd(), { engine: 'unity', task: ${JSON.stringify(task)}, branch: ${JSON.stringify(branch)}, agent: 'porter-a' });
console.log(JSON.stringify({ ok: r.ok, error: r.error || null, message: r.message }));`;
  const qt = () => evs(/^task\.train\.unity\.queue_tests$/).map((e) => e.meta || {});
  const J = (x) => JSON.stringify(x).slice(0, 2500);
  const FEES = (want) => `class FeesTests {\n  // EXPECT Sim/Fees.cs ${want}\n}\n`;
  const L = {
    'feat/a': { 'Sim/Fees.cs': 'class Fees { // rate 2\n}\n' },
    'feat/b': { 'Tests/FeesTests.cs': FEES('rate 1') },
    'feat/bad': { 'Tests/FeesTests.cs': FEES('rate 9') },
    'feat/slow': { 'Tests/FeesTests.cs': `${FEES('rate 1')}// SLOW\n` },
    'feat/plain': { 'x.txt': 'plain\n' },
  };

  // q1: green on target + B, red with A queued ahead: refused, naming the test and A; A stays queued; no train ran.
  {
    resetState(); fs.rmSync(rlog, { force: true }); fs.rmSync(llog, { force: true });
    const E = engineRepo(L);
    setEngines({ unity: cfgFor(E) });
    const qa = probe(Q('T-201', 'feat/a'));
    const qb = probe(Q('T-202', 'feat/b'));
    const v = qt();
    await guard('3.30 (q1) queueTests edit: B adds FeesTests, green on the target with B alone and red with A (queued ahead, it changes the fee) on top: B is refused at task done --train, naming Game.Tests.FeesTests.Works and T-201 as a candidate; T-201 stays queued; no land run; event queue_tests verdict red with T-201 (fails before this change: B was queued and the batch would have been red)', () => [
      qa.ok && qb.ok === false && qb.error === 'queue-tests' && /T-202 was not queued: its own tests are green on port\/main with feat\/b alone and red with the 1 lane\(s\) queued ahead \(Game\.Tests\.FeesTests\.Works\)\. Candidates, not a verdict: T-201/.test(qb.message)
        && queueFile().map((e) => e.task).join() === 'T-201' && !lines(llog).length && v.length === 1 && v[0].verdict === 'red' && v[0].with?.join() === 'T-201' && v[0].tests?.join() === 'FeesTests' && v[0].runs === 2,
      J({ qa, qb, v, q: queueFile() })]);
  }

  // q2: red on target + B alone: its own red, A not named.
  {
    resetState();
    const E = engineRepo(L);
    setEngines({ unity: cfgFor(E) });
    probe(Q('T-211', 'feat/a'));
    const r = probe(Q('T-212', 'feat/bad'));
    const v = qt();
    await guard('3.30 (q2) the lane\'s test is red on the target with the lane alone: refused as its own red, T-211 not named; event verdict own-red (fails before this change: queued)', () => [
      r.ok === false && /T-212 was not queued: its own tests are red on port\/main with feat\/bad alone \(Game\.Tests\.FeesTests\.Works\)/.test(r.message) && !/T-211/.test(r.message)
        && queueFile().map((e) => e.task).join() === 'T-211' && v[0]?.verdict === 'own-red' && !v[0]?.with?.length,
      J({ r, v })]);
  }

  // q3: unknowns are not judged: the filter fits no test; a time-out.
  {
    resetState();
    const E = engineRepo(L);
    setEngines({ unity: cfgFor(E, { rules: rulesOf({ byName: 'Nope~{test}' }) }) });
    probe(Q('T-221', 'feat/a'));
    const r1 = probe(Q('T-222', 'feat/b'));
    const v1 = qt();
    resetState();
    setEngines({ unity: cfgFor(E, { queueCompileMaxMin: 0.1 }) });
    probe(Q('T-223', 'feat/a'));
    const r2 = probe(Q('T-224', 'feat/slow'));
    const v2 = qt();
    const once = (m) => (String(m).match(/not judged/g) || []).length === 1;
    await guard('3.30 (q3) the by-name filter runs no test (rules.byName does not fit), and a run past queueCompileMaxMin: both lanes are queued as before with ONE "not judged" line; event verdict not-run (fails before this change: no event, no line)', () => [
      r1.ok === true && once(r1.message) && /the filter of the failing tests ran no test/.test(r1.message) && v1[0]?.verdict === 'not-run'
        && r2.ok === true && once(r2.message) && /timed out|queueCompileMaxMin/.test(r2.message) && v2[0]?.verdict === 'not-run' && queueFile().map((e) => e.task).join() === 'T-223,T-224',
      J({ r1, v1, r2, v2 })]);
  }

  // q4: no test file in the diff, or queueTests off: the by-name runner never starts.
  {
    resetState(); fs.rmSync(rlog, { force: true });
    const E = engineRepo(L);
    setEngines({ unity: cfgFor(E) });
    probe(Q('T-231', 'feat/a'));
    const r1 = probe(Q('T-232', 'feat/plain'));
    resetState();
    setEngines({ unity: cfgFor(E, { queueTests: 'off' }) });
    probe(Q('T-233', 'feat/a'));
    const r2 = probe(Q('T-234', 'feat/b'));
    await guard('3.30 (q4) a lane with no test file in its diff (queueTests edit), and a lane with one under queueTests off: both queued, the rules runner started 0 times, no queue_tests event (a guard of unchanged behaviour)', () => [
      r1.ok && r2.ok && lines(rlog).length === 0 && qt().length === 0, J({ r1, r2, runs: lines(rlog) })]);
  }

  // q5: crowded files: the third lane that changes Ui/Hud.cs is told, with the other two; a lane sharing no file is not.
  {
    resetState();
    const E = engineRepo({ 'feat/h1': { 'Ui/Hud.cs': hudWith(2) }, 'feat/h2': { 'Ui/Hud.cs': hudWith(12) }, 'feat/h3': { 'Ui/Hud.cs': hudWith(22) }, 'feat/p': { 'x.txt': 'p\n' } });
    setEngines({ unity: cfgFor(E) });
    const a = probe(Q('T-241', 'feat/h1'));
    const b = probe(Q('T-242', 'feat/h2'));
    const c = probe(Q('T-243', 'feat/h3'));
    const d = probe(Q('T-244', 'feat/p'));
    const qc = evs(/^task\.train\.unity\.queue_compile$/).filter((e) => e.task === 'T-243').map((e) => e.meta || {});
    const status = probe(`import { unityStatusText } from ${u('harness/unity-train.mjs')};\nconsole.log(JSON.stringify({ t: unityStatusText(process.cwd(), { engine: 'unity' }) }));`);
    await guard('3.30 (q5) three lanes change Ui/Hud.cs (apart, they merge): the third hand-in is queued with one crowded line naming Ui/Hud.cs (T-241, T-242); its queue_compile event carries crowded; train status lists the file with the three lanes; the second hand-in and a lane sharing no file get no line (fails before this change: no line)', () => [
      a.ok && b.ok && c.ok && d.ok && /Crowded files .*: Ui\/Hud\.cs \(T-241, T-242\)\./.test(c.message) && !/Crowded/.test(b.message) && !/Crowded/.test(d.message)
        && qc[0]?.crowded?.['Ui/Hud.cs']?.join() === 'T-241,T-242' && /Crowded in the queue: Ui\/Hud\.cs \(T-241, T-242, T-243\)/.test(status.t || ''),
      J({ c: c.message, qc, status: String(status.t || status._raw).slice(-800) })]);
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
}
