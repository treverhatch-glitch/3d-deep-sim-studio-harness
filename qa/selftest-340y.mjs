/**
 * qa/selftest-340y.mjs — 3.40 (y): the queue door's own-tests check (engines.<x>.queueTests) says "partial" when one
 * runner judged the tests green and another judged nothing, records which and why (notJudged, ran, the train's stage),
 * and a later red on such a lane's class says so (meta.doorMissed). Measurement only: nothing is refused, queued or
 * skipped differently. doorTests is called with stand-in runners; the red event comes from a stand-in studio as in
 * qa/selftest-331e.mjs ("tests/<Class>.cs", "red-if: <file>").
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest340Y({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340y-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const qc = await import(pathToFileURL(path.join(dir, 'harness', 'queue-compile.mjs')).href);

  // ================= doorTests with stand-in runners =================
  const D = path.join(T, 'door-repo');
  fs.mkdirSync(D, { recursive: true });
  g(D, 'init', '-q', '-b', 'main'); write(D, 'x.txt', 'x\n'); g(D, 'add', '-A'); g(D, 'commit', '-qm', 'start');
  const tip = g(D, 'rev-parse', 'main').stdout.trim();
  g(D, 'checkout', '-q', '-b', 'feat/t'); write(D, 'Tests/FeesTests.cs', 'class FeesTests {}\n'); g(D, 'add', '-A'); g(D, 'commit', '-qm', 'lane');
  const head = g(D, 'rev-parse', 'feat/t').stdout.trim();
  const lane = { task: 'T-900', branch: 'feat/t', head };
  const byName = { test: 'rules {filter}', each: 'FullyQualifiedName~{test}', join: '|' };
  // 3.50 (c): STUDIO_DOOR_V2 off: this unit tests the door's say-lines before the switch (units 340p and 340v2 cover DOOR_V2 on).
  const denv = { ...process.env, ...pinnedMachine(), STUDIO_DOOR_V2: 'off', STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_MACHINE_SCAN: 'off' };
  let dn = 0;
  const door = (o) => {
    const root = path.join(T, `door-root-${++dn}`); fs.mkdirSync(root, { recursive: true });
    const lanes = o.lanes || [];
    const r = qc.doorTests({ root, engine: 'unity', s: { cfg: { queueTests: o.mode || 'play', queueCompileMaxMin: o.max || 10 }, repo: D, target: 'main' }, lane, lanes, tip,
      chain: () => ({ head, included: [lane] }), rules: { byName }, env: denv, run: o.rules, probe: o.probe === undefined ? null : o.probe, stageOf: o.stage });
    return { r, file: (() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.studio', 'engine', 'unity-queue-tests.json'), 'utf8')); } catch { return null; } })() };
  };
  const green = () => ({ status: 'pass' });
  const redAt = (names) => ({ status: 'red', failures: names, lines: [] });
  const spin = (ms) => { const t = Date.now(); while (Date.now() - t < ms); };

  // y1: the first runner green, the second judged nothing (an engine run refused: a train runs).
  {
    const x = door({ rules: green, probe: () => ({ status: 'error', why: 'not run: another engine run holds the machine' }), stage: () => 'play mode' });
    const r = x.r;
    await guard('3.40 (y1) the rules runner is green and the Play Mode probe judged nothing: verdict "partial" (not "pass"), notJudged names the probe, its reason and the train\'s stage, ran names the rules runner, the lane is not refused, the record file says partial; the say-line names what did not run (fails before this change: verdict "pass")', () => [
      r.verdict === 'partial' && !r.refused && J(r.ran) === '["rules by name"]' && r.notJudged.length === 1 && r.notJudged[0].runner === 'Play Mode probe' && /another engine run/.test(r.notJudged[0].why) && r.notJudged[0].trainStage === 'play mode'
        && /were not judged by Play Mode probe with the queue/.test(r.say) && /queued as before/.test(r.say) && x.file?.[0]?.verdict === 'partial' && x.file[0].notJudged?.length === 1,
      J({ r, f: x.file })]);
    // the time limit: the first runner uses it all, the second cannot start
    const t = door({ max: 0.05, rules: () => { spin(3300); return green(); }, probe: () => green() });
    await guard('3.40 (y1b) the shared time limit (queueCompileMaxMin) ran out before the second runner: "partial", the reason names engines.unity.queueCompileMaxMin, and no train stage is recorded when none ran (fails before this change: verdict "pass")', () => [
      t.r.verdict === 'partial' && t.r.notJudged[0]?.runner === 'Play Mode probe' && /queueCompileMaxMin/.test(t.r.notJudged[0]?.why || '') && !('trainStage' in (t.r.notJudged[0] || {})), J(t.r)]);
  }

  // y2: the other verdicts are as they were.
  {
    const both = door({ rules: green, probe: () => green() });
    const none = door({ rules: () => ({ status: 'error', why: 'timed out' }), probe: () => ({ status: 'error', why: 'no editor' }) });
    const edit = door({ mode: 'edit', rules: green });
    const alone = door({ rules: () => redAt(['FeesTests']), probe: () => green() });
    await guard('3.40 (y2) both runners green: "pass" with no notJudged; none judged: "not-run" (ran empty, both named); edit mode with its one runner green: "pass"; the lane\'s own tests red alone: "own-red" and refused, unchanged', () => [
      both.r.verdict === 'pass' && !both.r.notJudged.length && both.r.ran.length === 2 && none.r.verdict === 'not-run' && !none.r.ran.length && none.r.notJudged.length === 2 && !none.r.refused
        && edit.r.verdict === 'pass' && alone.r.verdict === 'own-red' && alone.r.refused === true,
      J({ both: both.r.verdict, none: none.r, edit: edit.r.verdict, alone: alone.r.verdict })]);
  }

  // y-i1 (b): a runner that is red after the first was green is never "partial".
  {
    const calls = [];
    const redAlone = door({ rules: green, probe: () => redAt(['FeesTests']) });
    const ahead = [{ task: 'T-899', branch: 'feat/a', head }];
    const redAhead = door({ lanes: ahead, rules: green, probe: (sha) => { calls.push(sha); return calls.length === 1 ? redAt(['FeesTests']) : green(); } });
    await guard('3.40 (y-i1) ADVERSARIAL (b): the rules runner is green, then the Play Mode probe is red: with the lane alone it is refused as "own-red" (never "partial"); red with a lane queued ahead and green alone it is refused as "red" naming that lane, never "partial" and never "pass"', () => [
      redAlone.r.verdict === 'own-red' && redAlone.r.refused === true && redAhead.r.verdict === 'red' && redAhead.r.refused === true && J(redAhead.r.with) === '["T-899"]',
      J({ a: redAlone.r.verdict, b: redAhead.r })]);
  }

  // y4: the digest line, and the "door missed" lookup.
  {
    const now = Date.parse('2026-12-04T12:00:00Z'); const ts = (m) => new Date(now - m * 60000).toISOString();
    const q = (verdict, why, m = 5) => ({ ts: ts(m), type: 'task.train.unity.queue_tests', meta: { verdict, notJudged: why ? [{ runner: 'Play Mode probe', why }] : [] } });
    const ev = [q('pass'), q('partial', 'queueCompileMaxMin, 10 min'), q('partial', 'queueCompileMaxMin, 10 min'), q('not-run', 'not run: a train runs'), q('red'), q('partial', 'old', 3000),
      { ts: ts(9), type: 'task.train.unity.red', meta: { doorMissed: [{ task: 'T-1', verdict: 'partial', why: 'x' }] } }, { ts: ts(9), type: 'task.train.unity.red', meta: {} }];
    const line = qc.doorDigestLine(ev, now);
    const none = qc.doorDigestLine([{ ts: ts(9), type: 'task.train.unity.red', meta: {} }], now);
    await guard('3.40 (y4) the digest line counts the last 24 h: 1 judged in full, 2 partial, 1 not run (top reason: queueCompileMaxMin, 10 min), 1 land red on a class the door did not judge; a day with none gives no line', () => [
      line === 'Own tests at the queue door: 1 judged in full, 2 partial, 1 not run (top reason: queueCompileMaxMin, 10 min); 1 land red on classes the door did not judge.' && none === '', J({ line, none })]);
  }

  // ================= the red event and the land run, in a stand-in studio =================
  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340y-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340y-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340y.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  const trainFile = path.join(S, '.probe-340y.mjs');
  fs.writeFileSync(trainFile, `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).filter((h) => h.at === 'own').map((h) => h.task), handed, logs }));`);
  const parse = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2500) }; } };
  const brief = (a) => ({ landed: a?.landed, dropped: a?.dropped, held: a?.held, handed: a?.handed, raw: a?._raw, logs: (a?.logs || []).filter((l) => /owner|red in|retry|leave|held|not safe/.test(l)).slice(-6).map((l) => l.slice(0, 300)) });
  const train = () => { const r = spawnSync(process.execPath, [trainFile], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 300000 }); return parse(r.stdout) || { _raw: out(r) }; };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };

  // The land stub: merges the branches, runs every tests/<Class>.cs, prints "Failed : <name>"; with a results folder it writes an
  // NUnit file there whose stack traces name the "stack:" files (as absolute paths in the gate worktree), else it prints them.
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const [gw, ctl, resDir, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const rec = { srcs, probe: E.STUDIO_LAND_PROBE ?? null, named: E.STUDIO_LAND_RETRY_TESTS || null };
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const read = (f) => { try { return fs.readFileSync(path.join(gw, f), 'utf8'); } catch { return ''; } };
const tests = files.filter((f) => /^tests\\/\\w+\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*([^~\\s]+)(?:~(\\S+))?/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run' + ((/name:\\s*(\\S+)/.exec(t) || [])[1] || ''), stack: ((/stack:\\s*(\\S+)/.exec(t) || [])[1] || '').split(',').filter(Boolean), red: Boolean(r && files.includes(r[1]) && (!r[2] || read(r[1]).includes(r[2]))) }; });
const fails = tests.filter((t) => t.red && (!named || named.includes(t.name)));
rec.fails = fails.length; rec.lanes = files.filter((f) => /^lane-\\w+\\.txt$/.test(f)).map((f) => f.slice(5, -4));
const frames = (t) => t.stack.map((f, i) => '  at Game.Code.Step' + i + ' () [0x00012] in ' + path.join(gw, f) + ':' + (10 + i));
const esc = (x) => x.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
if (resDir !== '-' && fails.length) { fs.mkdirSync(resDir, { recursive: true }); fs.writeFileSync(path.join(resDir, 'TestResults.xml'), '<test-run>' + fails.map((t) => '<test-case fullname="' + esc(t.name) + '" result="Failed"><failure><message><![CDATA[Expected: 1  But was: 2]]></message><stack-trace><![CDATA[' + frames(t).join('\\n') + ']]></stack-trace></failure></test-case>').join('') + '</test-run>'); }
for (const t of fails) console.log(['Failed : ' + t.name, '  Expected: 1  But was: 2', ...(resDir === '-' ? frames(t) : [])].join('\\n'));
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ gates: { play: { status: fails.length ? 'fail' : 'pass', seconds: 1 } } }));
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(fails.length ? 1 : 0);
`);
  let rn = 0;
  const repo = (lanesOf, onTarget = {}) => {
    const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n');
    for (const [f, t] of Object.entries(onTarget)) write(R, f, t);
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
  const Q4 = [['T-001', 'feat/a'], ['T-002', 'feat/b'], ['T-003', 'feat/c'], ['T-004', 'feat/d']];
  const putQueue = (E) => { fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true }); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Q4.map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch], at: new Date(Date.now() + i).toISOString() })))); };
  const cfgOf = (E, ctl, res = null, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" "${res ? fwd(res) : '-'}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...(res ? { results: [`${fwd(res)}/TestResults*.xml`] } : {}), ...extra });
  const testFiles = (prefix, n, body) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`tests/${prefix}${i + 1}Tests.cs`, `class ${prefix}${i + 1}Tests {}\n${body(`tests/${prefix}${i + 1}Tests.cs`)}`]));
  const run = (lanes, onTarget, ctlName, { res = false, extra = {} } = {}) => {
    reset();
    const E = repo(Object.fromEntries(Object.entries(lanes).map(([br, fs]) => [br, { ...fs, [`lane-${br.slice(5)}.txt`]: 'x\n' }])), onTarget);
    const ctl = path.join(T, ctlName);
    setEngines({ unity: cfgOf(E, ctl, res ? path.join(T, `res-${ctlName}`) : null, extra) });
    putQueue(E);
    const a = train();
    return { a, runs: runsOf(ctl), rd: evs(/^task\.train\.unity\.red$/), retry: evs(/^task\.train\.unity\.retry$/) };
  };
  const sorted = (x) => (x || []).slice().sort().join();

  const doorFile = path.join(S, '.studio', 'engine', 'unity-queue-tests.json');
  const seed = (rec) => { fs.mkdirSync(path.dirname(doorFile), { recursive: true }); fs.writeFileSync(doorFile, JSON.stringify(Object.entries(rec).map(([task, verdict]) => ({ task, verdict, with: [], ran: ['rules by name'], notJudged: verdict === 'pass' ? [] : [{ runner: 'Play Mode probe', why: 'queueCompileMaxMin, 10 min' }], at: new Date().toISOString() })))); };
  // Lanes: T-002 and T-003 each add a test that is red with the batch (their own class).
  const lanesOwn = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': testFiles('B', 1, (f) => `// red-if: ${f}\n`), 'feat/c': testFiles('C', 1, (f) => `// red-if: ${f}\n`), 'feat/d': { 'd.txt': 'd\n' } };
  const withDoor = (rec) => { reset(); const E = repo(Object.fromEntries(Object.entries(lanesOwn).map(([br, fs2]) => [br, { ...fs2, [`lane-${br.slice(5)}.txt`]: 'x\n' }])), {}); const ctl = path.join(T, `ctl-${++rn}`); setEngines({ unity: cfgOf(E, ctl) }); putQueue(E); seed(rec); const a = train(); return { a, runs: runsOf(ctl), rd: evs(/^task\.train\.unity\.red$/) }; };

  // y3: T-003 (door "partial") and T-002 (door "pass") both have a test red with the batch.
  const y3 = withDoor({ 'T-002': 'pass', 'T-003': 'partial' });
  {
    const m = y3.rd[0]?.meta || {};
    await guard('3.40 (y3) a land run is red on the own tests of T-002 (door verdict pass) and T-003 (door verdict partial): the red event has doorMissed for T-003 only (task, verdict, why) and its message ends "(its own tests were not judged at hand-in: ...)"; with only pass records there is no doorMissed and no such words (fails before this change: no doorMissed)', () => {
      const clean = withDoor({ 'T-002': 'pass', 'T-003': 'pass' });
      const cm = clean.rd[0]?.meta || {};
      return [y3.rd.length >= 1 && m.doorMissed?.length === 1 && m.doorMissed[0].task === 'T-003' && m.doorMissed[0].verdict === 'partial' && /queueCompileMaxMin/.test(m.doorMissed[0].why)
        && /\(its own tests were not judged at hand-in: queueCompileMaxMin, 10 min\)$/.test(y3.rd[0].msg) && clean.rd.length >= 1 && !('doorMissed' in cm) && !/not judged at hand-in/.test(clean.rd[0].msg),
        J({ m: { ...m, owners: undefined, tests: undefined }, msg: y3.rd[0]?.msg, cm: { ...cm, owners: undefined } })];
    });
  }

  // y-i1 (a): the land runs are the same whatever the door said, and red on the lane's own test.
  {
    const sel = (x) => x.runs.map((r) => ({ lanes: r.lanes, probe: r.probe, named: r.named, fails: r.fails, code: r.code }));
    const pass = withDoor({ 'T-002': 'pass', 'T-003': 'pass' }); const part = y3; const nr = withDoor({ 'T-002': 'not-run', 'T-003': 'not-run' });
    const res = (x) => ({ landed: sorted(x.a.landed), held: sorted(x.a.held), dropped: sorted(x.a.dropped) });
    await guard('3.40 (y-i1) ADVERSARIAL (a): the same batch with the door verdict pass, partial and not-run for the lanes with a red own test: the land runs the stand-in recorded (lanes, named tests, probe flag, failures, exit code) and the outcome are identical, and the first land run is red on the own tests: nothing is shortened or skipped for a door verdict', () => [
      pass.runs.length >= 1 && pass.runs[0].code !== 0 && pass.runs[0].fails >= 2 && J(sel(pass)) === J(sel(part)) && J(sel(pass)) === J(sel(nr)) && J(res(pass)) === J(res(part)) && J(res(pass)) === J(res(nr)),
      J({ pass: sel(pass), part: sel(part), nr: sel(nr), r: [res(pass), res(part), res(nr)] })]);
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the runner's sweep */ }
}
