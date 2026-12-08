/**
 * qa/selftest-340v2.mjs — 3.40 (v2): STUDIO_PROVE_TEST (report | block, default off). At the engine train's hand-in
 * door, once a lane's own tests were judged green by the by-name runner, the test classes it ADDS run by name on the
 * target plus only its test files. Red or not compiling there: proven. Green there: "report" warns the reviewer and
 * boards; "block" refuses unless a person or the overseer accepted that head. The prove run is evidence about the
 * tests only: never a green, a red or a hold for the lane. In-process checks call doorTests with stand-in runners (as
 * qa/selftest-340p.mjs); end-to-end checks hand lanes in on a studio copy with the real rules runner (as 330q).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, writeIn as write } from './kit.mjs';

export async function selftest340V2({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340v2-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const qc = await imp('queue-compile.mjs');
  const AGENTISH = /^(CLAUDECODE|AI_AGENT|CODEX_SANDBOX|GEMINI_CLI|STUDIO_ROLE|STUDIO_LOCK_OWNER|STUDIO_AGENT|STUDIO_TASK_PIN|CLAUDE_CODE_.*)$/;
  const withEvents = (f, fn) => { const was = process.env.AGENT_EVENTS_FILE; process.env.AGENT_EVENTS_FILE = f; try { return fn(); } finally { if (was === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = was; } };
  const readEv = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  // ================= in-process: a throwaway repo, doorTests with stand-in runners =================
  const D = path.join(T, 'repo');
  fs.mkdirSync(D, { recursive: true });
  g(D, 'init', '-q', '-b', 'main');
  write(D, 'Sim/Fees.cs', 'class Fees { // rate 1\n}\n'); write(D, 'Tests/Rules/OldTests.cs', 'namespace Alpha {\n  class OldTests { }\n}\n');
  g(D, 'add', '-A'); g(D, 'commit', '-qm', 'start');
  const tip = g(D, 'rev-parse', 'main').stdout.trim();
  let ln = 0;
  const laneOf = (files) => {
    const br = `feat/v${++ln}`;
    g(D, 'checkout', '-q', '-b', br, 'main');
    for (const [f, t] of Object.entries(files)) write(D, f, t);
    g(D, 'add', '-A'); g(D, 'commit', '-qm', br); g(D, 'checkout', '-q', 'main');
    return { task: `T-${700 + ln}`, branch: br, head: g(D, 'rev-parse', br).stdout.trim() };
  };
  const N = laneOf({ 'Sim/Fees.cs': 'class Fees { // rate 2\n}\n', 'Tests/Rules/NewTests.cs': 'namespace Alpha {\n  class NewTests { }\n}\n' });
  const N2 = laneOf({ 'Sim/Fees.cs': 'class Fees { // rate 3\n}\n', 'Tests/Rules/NewTests.cs': 'namespace Alpha {\n  class NewTests { }\n}\n' });
  const base = { ...process.env, ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_MACHINE_SCAN: 'off' };
  delete base.STUDIO_PROVE_TEST; delete base.STUDIO_DOOR_V2;
  const mode = (m) => (m === 'off' ? base : { ...base, STUDIO_PROVE_TEST: m });
  let dn = 0;
  const door = (lane, o = {}) => {
    const root = path.join(T, `door-${++dn}`); fs.mkdirSync(root, { recursive: true });
    const calls = [];
    const outs = o.outs || [{ status: 'pass' }];
    const run = (a) => { calls.push(a); const x = outs[Math.min(calls.length, outs.length) - 1]; return typeof x === 'function' ? x(a) : x; };
    const r = qc.doorTests({ root, engine: 'unity', s: { cfg: { queueTests: 'edit', queueCompileMaxMin: o.maxMin ?? 10 }, repo: D, target: 'main' }, lane, lanes: [], tip,
      chain: () => ({ head: lane.head, included: [lane] }), rules: { byName: { test: 'rules {filter}', each: 'FullyQualifiedName~{test}', join: '|' } }, env: o.env || base, run });
    const file = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.studio', 'engine', 'unity-queue-tests.json'), 'utf8')); } catch { return null; } })();
    return { r, calls, root, file };
  };
  const strip = (r) => { if (!r) return r; const { prove, minutes, ...x } = r; return x; };
  const recOf = (f) => (f || []).map(({ at, ...x }) => x);

  // ================= end to end: a studio copy, the real rules runner on a stub =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const ebase = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DOOR_V2: 'on',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340v2-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340v2-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340v2.jsonl');
  const TMP = path.join(T, 'child-tmp');
  const envOf = (extra = {}) => ({ ...ebase, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, TMPDIR: TMP, TEMP: TMP, TMP, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  const rlog = path.join(T, 'rules-log.jsonl');
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 80, retryDelay: 500 }); fs.writeFileSync(evFile, ''); fs.rmSync(rlog, { force: true }); fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true }); };
  const queueFile = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8')); } catch { return []; } };
  // The rules runner's stand-in: Tests/** files, "namespace X { class Y }" is the test X.Y.Works; "// EXPECT <file> <text>" passes
  // when that file holds that text; "// COMPILE <file> <text>" stops the whole run with a compile error when it does not.
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs'; import path from 'node:path';
const filter = process.argv[2] || 'ALL';
fs.appendFileSync(${JSON.stringify(rlog)}, JSON.stringify({ filter }) + '\\n');
const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
const has = (f, t) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(t);
const tests = walk('Tests').map((f) => { const t = fs.readFileSync(f, 'utf8'); return { f, t, name: [(/namespace\\s+(\\w+)/.exec(t) || [])[1], (/class\\s+(\\w+)/.exec(t) || [])[1], 'Works'].filter(Boolean).join('.') }; });
for (const x of tests) { const m = /COMPILE (\\S+) (.+)/.exec(x.t); if (m && !has(m[1], m[2].trim())) { console.log(x.f.split(path.sep).join('/') + '(2,1): error CS0103: The name Rate2 does not exist in the current context'); console.log('Build FAILED.'); process.exit(1); } }
const sel = filter === 'ALL' ? tests : tests.filter((x) => filter.split('|').some((f) => { const m = /^\\s*FullyQualifiedName~(.+?)\\s*$/.exec(f); return m && x.name.includes(m[1]); }));
if (!sel.length) { console.log('No test matches the given testcase filter ' + filter); process.exit(0); }
let failed = 0;
for (const x of sel) { const m = /EXPECT (\\S+) (.+)/.exec(x.t); if (!m || has(m[1], m[2].trim())) console.log('  Passed ' + x.name + ' [1 ms]'); else { failed += 1; console.log('  Failed ' + x.name + ' [3 ms]'); console.log('  Error Message:'); console.log('   expected ' + m[2]); } }
process.exit(failed ? 1 : 0);
`);
  const compileStub = path.join(T, 'compile-stub.mjs');
  fs.writeFileSync(compileStub, `console.log('Build succeeded.');\n`);
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, 'process.exit(1);\n');
  const rulesOf = (byName = true) => ({ test: `node "${fwd(rulesStub)}" ALL`, focus: { test: `node "${fwd(rulesStub)}" "{filter}"`, map: [{ match: '^Sim/(\\w+)', filter: 'Category=$1' }], fullEveryHours: 0 }, byName, timeoutMin: 5 });
  const cfgFor = (E, byName = true) => ({ land: `node "${fwd(landStub)}" {branch}`, target: 'port/main', cwd: fwd(E.R), timeoutMin: 5, rules: rulesOf(byName), quickCheck: `node "${fwd(compileStub)}"`, queueTests: 'edit' });
  const FIX = 'class Fees { // rate 2\n}\n';
  const L = {
    'feat/fix': { 'Sim/Fees.cs': FIX, 'Tests/Rules/FeesTests.cs': 'namespace Alpha {\n  class FeesTests { }\n}\n// EXPECT Sim/Fees.cs rate 2\n' },
    'feat/weak': { 'Sim/Fees.cs': FIX, 'Tests/Rules/WeakTests.cs': 'namespace Alpha {\n  class WeakTests { }\n}\n// EXPECT x.txt x\n' },
    'feat/nocomp': { 'Sim/Fees.cs': FIX, 'Tests/Rules/RateTests.cs': 'namespace Alpha {\n  class RateTests { }\n}\n// COMPILE Sim/Fees.cs rate 2\n' },
    'feat/scope': { 'Sim/Fees.cs': FIX, 'Tests/Rules/FeesTests.cs': 'namespace Alpha {\n  class FeesTests { }\n}\n// EXPECT Sim/Fees.cs rate 2\n', 'Tests/Play/PlayTests.cs': 'namespace Gamma {\n  class PlayTests { }\n}\n' },
    'feat/edit': { 'Sim/Fees.cs': FIX, 'Tests/Rules/OldTests.cs': 'namespace Alpha {\n  class OldTests { }\n}\n// EXPECT Sim/Fees.cs rate 2\n' },
  };
  const E = (() => {
    const R = path.join(T, 'engine');
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'Sim/Fees.cs', 'class Fees { // rate 1\n}\n'); write(R, 'x.txt', 'x\n'); write(R, 'Tests/Rules/OldTests.cs', 'namespace Alpha {\n  class OldTests { }\n}\n// EXPECT Sim/Fees.cs rate\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    const heads = {};
    for (const [br, files] of Object.entries(L)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, heads };
  })();
  const refsOf = () => [g(E.R, 'for-each-ref', '--format=%(refname) %(objectname)').stdout, g(E.R, 'worktree', 'list', '--porcelain').stdout, g(E.R, 'stash', 'list').stdout].join('\n--\n');
  const hand = (task, branch, extra = {}) => {
    const f = path.join(S, `.probe-340v2-${task}.mjs`);
    fs.writeFileSync(f, `import { queueUnityTask } from ${u('harness/unity-train.mjs')};
const r = queueUnityTask(process.cwd(), { engine: 'unity', task: ${JSON.stringify(task)}, branch: ${JSON.stringify(branch)}, agent: 'porter-a' });
console.log(JSON.stringify({ ok: r.ok, error: r.error || null, message: r.message }));`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the runner's sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const accept = (task, head, env = {}) => spawnSync(process.execPath, [path.join(S, 'harness', 'queue-compile.mjs'), 'accept-tests', '--engine', 'unity', '--task', task, '--head', head, '--by', 'pat', '--why', 'a coverage-only lane'], { cwd: S, env: envOf(env), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const qtMeta = () => evs(/^task\.train\.unity\.queue_tests$/).map((e) => e.meta || {}).pop() || {};
  const unproven = () => evs(/^task\.train\.unity\.unproven_tests$/);
  const one = (task, br, extra = {}, byName = true) => { resetState(); setEngines({ unity: cfgFor(E, byName) }); const r = hand(task, br, extra); return { r, meta: qtMeta(), runs: lines(rlog).map((x) => x.filter), warn: unproven(), queued: queueFile().map((q) => q.task) }; };

  // v2-1: a new test that fails without the change: proven.
  {
    const x = one('T-401', 'feat/fix', { STUDIO_PROVE_TEST: 'report' });
    await guard('3.40 (v2-1) a lane adds Alpha.FeesTests, which fails on the target with only the lane\'s test files: "proven" in the door\'s message and proved: [Alpha.FeesTests] in the queue_tests event; queued; two by-name runs (the door\'s, then the prove run); no warn (fails before this change: no prove run, nothing said)', () => [
      x.r.ok === true && /proven: Alpha\.FeesTests/.test(x.r.message) && J(x.meta.proved) === '["Alpha.FeesTests"]' && x.meta.prove?.result === 'proven'
        && x.runs.length === 2 && x.runs.every((f) => /Alpha\.FeesTests\./.test(f)) && x.warn.length === 0 && J(x.queued) === '["T-401"]',
      J(x)]);
  }

  // v2-2: a new test that passes without the change: report warns and boards; block refuses.
  {
    const rep = one('T-402', 'feat/weak', { STUDIO_PROVE_TEST: 'report' });
    const blk = one('T-402', 'feat/weak', { STUDIO_PROVE_TEST: 'block' });
    await guard('3.40 (v2-2) a lane adds Alpha.WeakTests, green on the target with only its test files: report: queued, the message says "these new tests also pass without the change: Alpha.WeakTests", one warn event to the reviewer; block: not queued (error unproven-tests), the message names the classes and the accept-tests command for this head, one blocked event (fails before this change: queued silently in both)', () => [
      rep.r.ok === true && /These new tests also pass without the change: Alpha\.WeakTests/.test(rep.r.message) && rep.meta.prove?.result === 'unproven' && J(rep.meta.prove.unproven) === '["Alpha.WeakTests"]'
        && rep.warn.length === 1 && rep.warn[0].to === 'reviewer' && rep.warn[0].status === 'warn' && J(rep.queued) === '["T-402"]'
        && blk.r.ok === false && blk.r.error === 'unproven-tests' && /These new tests also pass without the change: Alpha\.WeakTests/.test(blk.r.message)
        && blk.r.message.includes(`accept-tests --engine unity --task T-402 --head ${E.heads['feat/weak']}`) && blk.warn.length === 1 && blk.warn[0].status === 'blocked' && blk.queued.length === 0,
      J({ rep, blk })]);
  }

  // v2-3: a new test that does not compile without the change: proven.
  {
    const x = one('T-403', 'feat/nocomp', { STUDIO_PROVE_TEST: 'block' });
    await guard('3.40 (v2-3) a lane adds Alpha.RateTests, which does not compile on the target without the change (a compile error, exit 1): "proven", queued even in block (fails before this change: no prove run)', () => [
      x.r.ok === true && /proven: Alpha\.RateTests/.test(x.r.message) && J(x.meta.proved) === '["Alpha.RateTests"]' && x.runs.length === 2 && x.warn.length === 0, J(x)]);
  }

  // v2-4: block with a person's acceptance for that head boards; a new head needs a new acceptance.
  {
    const first = one('T-404', 'feat/weak', { STUDIO_PROVE_TEST: 'block' });
    const ok = accept('T-404', E.heads['feat/weak']);
    const again = hand('T-404', 'feat/weak', { STUDIO_PROVE_TEST: 'block' });
    const dec = (() => { try { return fs.readFileSync(path.join(S, '.studio', 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
    g(E.R, 'checkout', '-q', 'feat/weak'); write(E.R, 'Tests/Rules/WeakTests.cs', 'namespace Alpha {\n  class WeakTests { }\n}\n// EXPECT x.txt x\n// again\n'); g(E.R, 'add', '-A'); g(E.R, 'commit', '-qm', 'again'); g(E.R, 'checkout', '-q', 'dev');
    const head2 = g(E.R, 'rev-parse', 'feat/weak').stdout.trim();
    write(S, '.studio/train/unity-queue.json', '[]');
    const later = hand('T-404', 'feat/weak', { STUDIO_PROVE_TEST: 'block' });
    await guard('3.40 (v2-4) block: refused; a person runs accept-tests for that head (logged as a decision): handed in again, queued, the message says it was accepted and by whom; the lane moves to a new head: refused again until a new acceptance (fails before this change: no refusal, no command)', () => [
      first.r.ok === false && ok.status === 0 && again.ok === true && /Accepted for [0-9a-f]{8} by pat/.test(again.message)
        && dec.some((d) => d.action === 'accept unproven tests' && d.by === 'pat' && String(d.subject).includes('T-404'))
        && later.ok === false && later.error === 'unproven-tests' && later.message.includes(`--head ${head2}`),
      J({ first: first.r, ok: [ok.status, out(ok).slice(0, 300)], again, later, dec })]);
  }

  // v2-5: no time left: "not checked", boards in both modes; the digest counts it.
  {
    const waitOut = () => { const end = Date.now() + 0.05 * 60000 + 50; while (Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); return { status: 'pass' }; };
    const evf = path.join(T, 'v5-events.jsonl');
    const res = withEvents(evf, () => ['report', 'block'].map((m) => { const x = door(N, { env: mode(m), maxMin: 0.05, outs: [waitOut, { status: 'pass' }] }); return { x, pv: x.r?.prove ? qc.proveDoor(x.root, 'unity', { lane: N, target: 'main', prove: x.r.prove, env: mode(m) }) : null }; }));
    const now = Date.now();
    const ev = (m, p) => ({ ts: new Date(now - 1000).toISOString(), type: 'task.train.unity.queue_tests', meta: { verdict: 'pass', notJudged: [], ...(p ? { prove: { mode: m, result: p } } : {}) } });
    const dig = qc.doorDigestLine([ev('report', 'proven'), ev('report', 'unproven'), ev('block', 'not-checked'), ev('', null)], now);
    await guard('3.40 (v2-5) the door\'s own run used the whole time limit: the prove run does not start (the runner is called once), the result is "not checked" with the reason, said in the message; nothing refused in report or in block; the digest counts the new tests proven, not proven and not checked (fails before this change)', () => [
      res.every(({ x, pv }) => x.calls.length === 1 && x.r?.verdict === 'pass' && x.r.prove?.result === 'not-checked' && /no time left/.test(x.r.prove.why) && pv && pv.refused === false && /not checked without the change/.test(pv.say))
        && /new tests at hand-in: 1 proven, 1 not proven, 1 not checked/.test(dig),
      J({ res: res.map(({ x, pv }) => ({ calls: x.calls.length, r: x.r, pv })), dig })]);
  }

  // v2-6: a class outside rules.byName.paths is named as out of scope.
  {
    const x = one('T-406', 'feat/scope', { STUDIO_PROVE_TEST: 'report' }, { paths: ['Tests/Rules/**'] });
    await guard('3.40 (v2-6) with rules.byName.paths ["Tests/Rules/**"] the lane adds Alpha.FeesTests (seen) and Gamma.PlayTests (Tests/Play, not seen): Alpha.FeesTests is proven; Gamma.PlayTests is named as out of scope in the message and the event, and never sent to the runner (fails before this change)', () => [
      x.r.ok === true && /proven: Alpha\.FeesTests/.test(x.r.message) && /out of scope[^\n]*Gamma\.PlayTests/i.test(x.r.message) && J(x.meta.prove?.outOfScope) === '["Gamma.PlayTests"]'
        && x.runs.length === 2 && !x.runs.some((f) => /PlayTests/.test(f)),
      J(x)]);
  }

  // v2-off: the switch unset: the door's result, message and event as part P's.
  {
    const P_META = 'branch,engine,head,judged,minutes,notJudged,ran,runs,tests,train,verdict,with';
    const xs = [{}, { STUDIO_PROVE_TEST: 'off' }, { STUDIO_PROVE_TEST: 'maybe' }, { STUDIO_PROVE_TEST: '' }].map((e) => one('T-409', 'feat/weak', e));
    const v1 = [{}, { STUDIO_PROVE_TEST: 'off' }].map((e) => one('T-409', 'feat/weak', { ...e, STUDIO_DOOR_V2: '' }));
    const inProc = ['off', 'maybe'].map((m) => door(N, { env: m === 'off' ? base : { ...base, STUDIO_PROVE_TEST: m } }));
    await guard('3.40 (v2-off) STUDIO_PROVE_TEST unset, "off", empty or an unknown word, with STUDIO_DOOR_V2 on and off: the same message, queued, one by-name run, the queue_tests event\'s fields exactly part P\'s, no warn event; doorTests returns no prove field and its record is unchanged', () => [
      xs.every((x) => x.r.ok === true && x.r.message === xs[0].r.message && x.runs.length === 1 && Object.keys(x.meta).sort().join() === P_META && x.warn.length === 0 && !/without the change/.test(x.r.message))
        && v1.every((x) => x.r.ok === true && x.r.message === v1[0].r.message && x.runs.length === 1 && !('prove' in x.meta) && x.warn.length === 0)
        && inProc.every((x) => x.r && !('prove' in x.r) && x.calls.length === 1 && J(recOf(x.file)) === J(recOf(inProc[0].file))),
      J({ m: xs[0].r.message.slice(-120), inProc: inProc.map((x) => ({ prove: 'prove' in x.r, calls: x.calls.length })), xs: xs.map((x) => ({ ok: x.r.ok, same: x.r.message === xs[0].r.message, runs: x.runs.length, k: Object.keys(x.meta).sort().join(), warn: x.warn.length })), v1: v1.map((x) => ({ ok: x.r.ok, same: x.r.message === v1[0].r.message, runs: x.runs.length, warn: x.warn.length })) })]);
  }

  // ================= adversarial =================
  // v2-i1: the prove run leaves nothing behind.
  {
    const files = (root) => { const acc = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) { acc.push(`${r}/`); walk(path.join(d, e.name), r); } else if (!/^events/.test(e.name) && e.name !== 'decisions.jsonl') acc.push(r); } }; walk(root, ''); return acc.sort(); };
    const studio = () => ({ files: files(path.join(S, '.studio')), rules: Object.keys((() => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-rules.json'), 'utf8')); } catch { return {}; } })().trees || {}).sort(), door: recOf((() => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-queue-tests.json'), 'utf8')); } catch { return []; } })()) });
    // The machine-cost sample of a run (engine/<x>-samples, run-cost.mjs) is kept for the prove run too: it measured real load.
    const kinds = (x) => x.files.filter((f) => /^engine\/unity-samples\/./.test(f)).map((f) => f.replace(/^.*\/\d+-\d+-\d+-/, '')).sort();
    const noSamples = (x) => ({ ...x, files: x.files.filter((f) => !/^engine\/unity-samples\/./.test(f)) });
    const a = one('T-411', 'feat/fix', {});
    const sa = studio();
    const refs0 = refsOf();
    const b = one('T-411', 'feat/fix', { STUDIO_PROVE_TEST: 'block' });
    const sb = studio();
    const refs1 = refsOf();
    const tmpLeft = fs.readdirSync(TMP);
    await guard('3.40 (v2-i1) ADVERSARIAL: the prove run (real rules runner, a throwaway checkout) leaves nothing behind: the engine repo\'s refs, worktrees and stash are as before; the state folder holds the same files as the same hand-in without the switch (one machine-cost sample of the run aside), the same rules-record keys (no tree of the prove run), the same door own-tests record, no green record, no checkout left in .studio/tmp and no temporary index left', () => [
      b.meta.prove?.result === 'proven' && b.runs.length === 2 && a.runs.length === 1 && refs0 === refs1 && J(noSamples(sa)) === J(noSamples(sb)) && sb.rules.length >= 1
        && J(kinds(sb)) === J([...kinds(sa), 'rules_FullyQualifiedName_Alpha.FeesTests..csv'].sort())
        && !sb.files.some((f) => /green\.json$/.test(f)) && !sb.files.some((f) => /^tmp\/./.test(f)) && tmpLeft.length === 0,
      J({ a: a.meta, b: b.meta, same: refs0 === refs1, tmpLeft, ka: kinds(sa), kb: kinds(sb), fa: noSamples(sa).files, fb: noSamples(sb).files, ra: sa.rules, rb: sb.rules, da: sa.door, db: sb.door })]);
  }

  // v2-i2: a green prove run never lets in a lane the door refuses; a red one never refuses or holds a lane.
  {
    const holdsFile = path.join(dir, 'studio', 'task-holds.json');
    const holds0 = fs.existsSync(holdsFile) ? fs.readFileSync(holdsFile, 'utf8') : null;
    const doorOuts = { pass: { status: 'pass' }, red: { status: 'red', failures: ['Alpha.NewTests.Works'], lines: [] }, error: { status: 'error', why: 'timed out' } };
    const proveOuts = { pass: { status: 'pass' }, red: { status: 'red', failures: ['Alpha.NewTests.Works'] }, error: { status: 'error', why: 'could not run' }, none: { status: 'error', noTests: true, why: 'ran no test' } };
    const bad = []; let n = 0;
    withEvents(path.join(T, 'i2-events.jsonl'), () => {
      for (const [dk, dOut] of Object.entries(doorOuts)) for (const [pk, pOut] of Object.entries(proveOuts)) for (const m of ['report', 'block']) {
        const a = door(N, { env: base, outs: [dOut, pOut] }); const b = door(N, { env: mode(m), outs: [dOut, pOut] }); n += 1;
        const pv = b.r?.prove ? qc.proveDoor(b.root, 'unity', { lane: N, target: 'main', prove: b.r.prove, env: mode(m) }) : null;
        const why = [];
        if (J(strip(a.r)) !== J(strip(b.r)) || J(recOf(a.file)) !== J(recOf(b.file))) why.push('the door result or its record changed');
        if (a.r?.refused && (b.r?.prove || !b.r?.refused)) why.push('a refused lane was proved or let in');
        if (pk === 'red' && pv?.refused) why.push('a red prove run refused');
        if (pk !== 'pass' && pv?.refused) why.push('a refusal without a green prove run');
        if (pv && ('hold' in pv || 'held' in pv)) why.push('a hold');
        if (pk === 'pass' && dk === 'pass' && m === 'block' && !pv?.refused) why.push('block let an unproven lane in');
        if (why.length) bad.push({ dk, pk, m, why, b: b.r?.prove });
      }
    });
    const holds1 = fs.existsSync(holdsFile) ? fs.readFileSync(holdsFile, 'utf8') : null;
    await guard(`3.40 (v2-i2) ADVERSARIAL: ${n} cases (door own run pass / red / error x prove run pass / red / error / ran no test x report / block): the door's verdict, refusal, message and own-tests record are the same as with the switch off; a lane the door refuses is never proved or let in; a red, erroring or empty prove run never refuses; no hold is set; only a green prove run in block refuses`, () => [
      n === 24 && bad.length === 0 && holds0 === holds1, J({ bad: bad.slice(0, 6) })]);
  }

  // v2-i3: in block, an agent shell cannot accept, and an acceptance does not carry to another lane or head.
  {
    const root = path.join(T, 'accept-root'); fs.mkdirSync(root, { recursive: true });
    const person = { ...mode('block') }; for (const k of Object.keys(person)) if (AGENTISH.test(k)) delete person[k];
    const agentEnv = { ...person, CLAUDECODE: '1', STUDIO_LOCK_OWNER: 'builder-a' };
    const P = { result: 'unproven', why: '', proved: [], unproven: ['Alpha.NewTests'], outOfScope: [], runs: 1 };
    const i3 = () => withEvents(path.join(T, 'i3-events.jsonl'), () => {
      const ag = qc.acceptUnproven(root, { engine: 'unity', task: N.task, head: N.head, by: 'pat', why: 'x', env: agentEnv });
      const agFile = fs.existsSync(path.join(root, '.studio', 'engine', 'unity-prove-accepted.json'));
      const ok = qc.acceptUnproven(root, { engine: 'unity', task: N.task, head: N.head, by: 'pat', why: 'coverage only', env: person });
      const at = (lane) => qc.proveDoor(root, 'unity', { lane, target: 'main', prove: P, env: person });
      return { ag, agFile, ok, same: at(N), otherHead: at({ ...N, head: N2.head }), otherLane: at({ ...N2, head: N.head }) };
    });
    const cli = accept('T-413', E.heads['feat/weak'], { CLAUDECODE: '1', STUDIO_LOCK_OWNER: 'builder-a' });
    await guard('3.40 (v2-i3) ADVERSARIAL: block: an agent shell\'s accept-tests is refused and writes nothing (in-process and through the command line); a person\'s acceptance for T at head H lets T at H in, and neither T at another head nor another lane at H', () => { const res = i3(); return [
      res.ag.ok === false && /Refused/.test(res.ag.message) && res.agFile === false && res.ok.ok === true
        && res.same.refused === false && res.otherHead.refused === true && res.otherLane.refused === true && cli.status === 1 && /Refused/.test(out(cli)),
      J({ res, cli: [cli.status, out(cli).slice(0, 300)] })]; });
  }

  // v2-i4: only ADDED classes are tested: a lane that edits an existing test class is not asked to prove it.
  {
    const x = one('T-414', 'feat/edit', { STUDIO_PROVE_TEST: 'block' });
    await guard('3.40 (v2-i4) ADVERSARIAL: a lane that only edits the existing Alpha.OldTests (declared on the target) adds no test class: queued in block, one by-name run (the door\'s), the event says "no new test class", the message says nothing about proving', () => [
      x.r.ok === true && x.runs.length === 1 && x.meta.prove?.result === 'none' && /no new test class/.test(x.meta.prove.why) && !/without the change|proven/.test(x.r.message) && x.warn.length === 0, J(x)]);
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); } catch { /* temp */ }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); } catch { /* temp */ }
}
