/**
 * qa/selftest-340v.mjs — 3.40 (v): `train status` says a rules re-check is a rules check, and how far a split check is.
 * v1 the re-check of the lanes left (after a held lane) sets stage "rules check"; v2 the progress line of a split of
 * fake parts; v3 a dead owner's record gives no line; v-i1 an unwritable or lying progress record changes nothing the
 * train decides. Stand-in studio as qa/selftest-340a.mjs (a land stub, a rules stub that turns red without a lane's file).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest340V({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340v-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const sleepA = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 60000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await sleepA(100); } return false; };
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  // ================= v2, v3: the progress line of a split check =================
  {
    const R = path.join(T, 'root'); const W = path.join(T, 'work');
    fs.mkdirSync(path.join(R, '.studio', 'engine'), { recursive: true }); fs.mkdirSync(W, { recursive: true });
    const part = path.join(T, 'part.mjs');
    fs.writeFileSync(part, `import fs from 'node:fs'; import path from 'node:path';
const [w, name] = process.argv.slice(2);
fs.writeFileSync(path.join(w, 'start-' + name), '1');
for (const t0 = Date.now(); !fs.existsSync(path.join(w, 'go-' + name)) && Date.now() - t0 < 240000;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
`);
    const names = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const job = { parts: names.map((n) => ({ filter: n, command: `node "${fwd(part)}" "${fwd(W)}" ${n}` })), root: R, engine: 'unity', train: 'T-x', cwd: W, env: { ...process.env, STUDIO_HEAVY_PROGRAMS: 'off' }, timeoutMs: 240000, infra: [], max: 2, gb: 0.1, floorGb: 0, freeGb: 64, pollMs: 50 };
    const runLine = (await import(pathToFileURL(path.join(dir, 'harness', 'rules-slow.mjs')).href)).runLine || (() => 'no runLine');
    const child = spawn(process.execPath, [path.join(dir, 'harness', 'rules-parts.mjs')], { windowsHide: true, cwd: W, stdio: ['pipe', 'pipe', 'pipe'] });
    let so = ''; child.stdout.on('data', (d) => { so += d; }); child.stderr.on('data', (d) => { so += d; });
    const ended = new Promise((res) => child.on('close', res));
    child.stdin.end(JSON.stringify(job));
    const go = (n) => fs.writeFileSync(path.join(W, `go-${n}`), '1');
    const line = () => runLine(R, 'unity');
    const first = await until(() => line() === 'rules check: 0 of 6 parts done, 2 running (p1, p2)');
    const l1 = line();
    go('p1');
    const second = await until(() => line() === 'rules check: 1 of 6 parts done, 2 running (p2, p3)');
    const l2 = line();
    go('p2');
    const third = await until(() => line() === 'rules check: 2 of 6 parts done, 2 running (p3, p4)');
    const l3 = line();
    for (const n of names) go(n);
    await ended;
    const after = line();
    await guard('3.40 (v2) a split of 6 fake parts, 2 at once: train status\'s line reads "N of 6 parts done, 2 running (names)" with the right N and names between starts (0, 1, 2 done), and no line after the check (fails before this change: no such line)', () => [
      first && second && third && after === '' && /"results"/.test(so), J({ l1, l2, l3, after, so: so.slice(-300) })]);
    const dead = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true });
    fs.writeFileSync(path.join(R, '.studio', 'engine', 'unity-rules-running.json'), JSON.stringify({ _run: { owner: 0x7ffffff0, total: 69, done: 41, names: ['a', 'b', 'c'] }, x: { owner: dead.pid, filter: 'a', since: 1, usual: 1 } }));
    const live = JSON.stringify({ _run: { owner: process.pid, total: 69, done: 41, names: ['a', 'b', 'c'] } });
    const deadLine = line();
    fs.writeFileSync(path.join(R, '.studio', 'engine', 'unity-rules-running.json'), live);
    await guard('3.40 (v3) a record left by a dead owner gives no line; the same record with a live owner reads "41 of 69 parts done, 3 running (a, b, c)"', () => [
      deadLine === '' && line() === 'rules check: 41 of 69 parts done, 3 running (a, b, c)', J({ deadLine, live: line() })]);
  }

  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340v-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340v-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340v.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const cli = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });
  const testsOf = `const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])) }; });`;
  // The land stub: one "play" stage. Named tests (STUDIO_LAND_RETRY_TESTS) of which none fails: the stage reports "skipped",
  // total 0 (no test ran). <ctl>-empty: a landing retry reports "skipped" whatever its names; <ctl>-keep: it lands anyway.
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
${testsOf}
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const named = E.STUDIO_LAND_RETRY_TESTS ? E.STUDIO_LAND_RETRY_TESTS.split(';') : null;
const rec = { srcs, probe: E.STUDIO_LAND_PROBE || null, named };
const report = (status, total) => { if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status, seconds: 1, total }] })); };
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ ...rec, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
if (named && E.STUDIO_LAND_PROBE !== '1' && fs.existsSync(ctl + '-empty')) { report('skipped', 0); if (!fs.existsSync(ctl + '-keep')) git('reset', '-q', '--hard', before); done(0, { empty: true }); }
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const all = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => !named || named.includes(t.name));
const fails = all.filter((t) => t.red);
if (named && !fails.length) { report('skipped', 0); if (E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before); done(0, { skipped: true }); }
report(fails.length ? 'fail' : 'pass', all.length);
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (fails.length || E.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(fails.length ? 1 : 0);
`);
  // The rules stub: red when Sim/Fees/needs.txt is in the tree without Sim/Fees/v2.txt (a lane's file makes it green).
  const rstub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rstub, `import fs from 'node:fs'; import path from 'node:path';
const [calls, filter = 'ALL'] = process.argv.slice(2);
const has = (f) => fs.existsSync(path.join('Sim', 'Fees', f));
const bad = has('needs.txt') && !has('v2.txt');
fs.appendFileSync(calls, JSON.stringify({ filter, bad }) + '\\n');
console.log(bad ? 'Failed : Game.Rules.NeedsTests.Run' : 'Passed!');
process.exit(bad ? 1 : 0);
`);
  const trainCode = `import fs from 'node:fs'; import { runUnityTrain } from ${u('harness/unity-train.mjs')}; import { rulesGate } from ${u('harness/engine-rules.mjs')};
const handed = []; const logs = []; const ctl = process.env.V_CTL;
const deps = { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }),
  rulesGate: (o) => { if (/-again$/.test(o.id) && fs.existsSync(ctl + '-slow')) { fs.writeFileSync(ctl + '-again-started', '1'); for (const t0 = Date.now(); !fs.existsSync(ctl + '-go') && Date.now() - t0 < 240000;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } return rulesGate(o); } };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps });
console.log(JSON.stringify({ id: r.id, first: r.first ? { id: r.first.id, landed: r.first.landed } : null, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), handed, logs }));`;
  // Four queued lanes. T-002 (feat/b) breaks the target's LandTests (no lane owns them: a window opens) and brings
  // Sim/Fees/v2.txt; with `needs`, T-003 adds Sim/Fees/needs.txt, which the rules are red on without v2.txt. With
  // `own`, T-002 adds a test of its own that is red with it: it leaves at once, no window.
  let n = 0;
  const world = (cfg = {}, { needs = false, own = false } = {}) => {
    reset();
    n += 1;
    const R = path.join(T, `repo-${n}`); const GW = path.join(T, `gate-${n}`); const ctl = path.join(T, `ctl-${n}`); const calls = `${ctl}-rules.jsonl`;
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); write(R, 'Sim/Move/Move.cs', 'class Move { }\n'); write(R, 'Sim/Fees/Fees.cs', 'class Fees { }\n');
    write(R, 'tests/LandTests.cs', 'class LandTests {} // red-if: Sim/Move/break.txt\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const lanes = { 'feat/a': { 'Sim/Move/a.cs': 'a\n' }, 'feat/b': { 'Sim/Fees/v2.txt': 'v\n', 'Sim/Move/break.txt': 'x\n', ...(own ? { 'tests/OwnTests.cs': 'class OwnTests {} // red-if: Sim/Move/break.txt\n' } : {}) }, 'feat/c': { 'Sim/Fees/c.cs': 'c\n', ...(needs ? { 'Sim/Fees/needs.txt': 'n\n' } : {}) }, 'feat/d': { 'Sim/Move/d.cs': 'd\n' } };
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    const rt = `node "${fwd(rstub)}" "${fwd(calls)}"`;
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, batchMax: 12, landProbe: true, board: false, retryStages: [],
      rules: { test: rt, focus: { test: `${rt} "{filter}"`, auto: [{ root: 'Sim', paths: ['Sim/{name}/'], filter: 'Cat={name}' }], fullEveryHours: 0, ...(cfg.splitMax ? { split: true, splitMax: cfg.splitMax } : {}) }, shards: { keep: 'reads' }, timeoutMin: 5 }, ...(cfg.window ? { overseerWindowMin: cfg.window } : {}) } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Object.keys(lanes).map((br, i) => ({ task: `T-00${i + 1}`, agent: `porter-${i}`, branch: br, head: heads[br], at: new Date(Date.now() + i).toISOString() }))));
    return { R, ctl, rules: () => { try { return fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } } };
  };
  const startTrain = (name, ctl) => {
    const f = path.join(S, `.probe-340v-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf({ V_CTL: ctl }), stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { so: '', ended: null };
    child.stdout.on('data', (d) => { r.so += d; });
    r.ended = new Promise((res) => child.on('close', res));
    return r;
  };
  const stageNow = () => { try { for (const f of fs.readdirSync(path.join(S, '.studio', 'locks'))) { const j = readJ(`.studio/locks/${f}`); if (j?.stage?.name) return { stage: j.stage.name, now: String(j.now || '') }; } } catch { /* none */ } return { stage: '', now: '' }; };
  const windowRec = () => readJ('.studio/train/unity-window.json');
  const queue = () => readJ('.studio/train/unity-queue.json') || [];
  const rrFile = path.join(S, '.studio', 'engine', 'unity-rules-running.json');

  // ================= v1: the re-check after a lane left says "rules check" =================
  {
    const w = world({ window: 2 });
    fs.writeFileSync(`${w.ctl}-slow`, '1');
    const t = startTrain('v1', w.ctl);
    await until(() => Boolean(windowRec()));
    const during = stageNow();
    const d = cli('train', 'decide', windowRec()?.train || 'none', '--hold', 'T-002', '--by', 'owner', '--why', 'its source breaks the old test', '--engine', 'unity');
    const started = await until(() => fs.existsSync(`${w.ctl}-again-started`));
    const s1 = stageNow();
    const text = out(cli('train', 'status', '--engine', 'unity'));
    fs.writeFileSync(`${w.ctl}-go`, '1');
    await t.ended;
    const a = lastJson(t.so);
    await guard('3.40 (v1) a land run red, T-002 held by decision, the lanes left checked again (slow re-check): while it runs status says stage "rules check" and names T-001, T-003, T-004 (fails before this change: "overseer window")', () => [
      d.status === 0 && started && s1.stage === 'rules check' && /rules check again before the land run: T-001, T-003, T-004/.test(s1.now) && /overseer window/.test(during.stage) && /Stage now: rules check/.test(text)
        && (a.landed || []).slice().sort().join() === 'T-001,T-003,T-004', J({ d: out(d).slice(0, 200), during, s1, text: text.slice(-500), landed: a.landed, logs: (a.logs || []).filter((l) => /again|window/.test(l)).slice(-4) })]);
  }

  // ================= v-i1: a progress record that is unwritable or lies changes nothing the train decides =================
  {
    const norm = () => eventsFileOf(evFile)().filter((e) => /^task\.(train|paused)/.test(e.type)).map((e) => `${e.type}|${e.task || ''}|${String(e.msg || '').replace(/[0-9a-f]{7,}|\d+(\.\d+)?/g, '#').slice(0, 160)}`).sort();
    const result = async (name, needs, mode) => {
      const w = world({ splitMax: 2 }, { needs, own: true });
      fs.mkdirSync(path.dirname(rrFile), { recursive: true });
      if (mode === 'dir') fs.mkdirSync(rrFile);
      if (mode === 'garbage') fs.writeFileSync(rrFile, JSON.stringify({ _run: { owner: process.pid, total: 69, done: 69, names: ['x'] } }));
      const t = startTrain(`i1-${name}-${mode}`, w.ctl); await t.ended;
      const a = lastJson(t.so);
      return { landed: (a.landed || []).slice().sort().join(), dropped: (a.dropped || []).slice().sort().join(), handed: (a.handed || []).map((x) => `${x.task}:${x.cause}`).sort().join(), q: queue().map((e) => `${e.task}:${Boolean(e.alone)}`).sort().join(), holds: Object.keys(readJ('studio/task-holds.json')?.tasks || {}).sort().join(), ev: norm(), split: (a.logs || []).some((l) => /split of \d+ part/.test(l)), again: (a.logs || []).filter((l) => /checked again on its tree/.test(l)).length, runs: runsOf(w.ctl).length };
    };
    const red = { clean: await result('red', true, 'clean') };
    red.dir = await result('red', true, 'dir'); red.garbage = await result('red', true, 'garbage');
    const green = { clean: await result('green', false, 'clean') };
    green.dir = await result('green', false, 'dir'); green.garbage = await result('green', false, 'garbage');
    const same = (x) => J(x.dir) === J(x.clean) && J(x.garbage) === J(x.clean);
    await guard('3.40 (v-i1) ADVERSARIAL: the progress record made unwritable (a directory where the file goes) or lying "69 of 69 done": a red re-check still refuses the lane it is red without (T-003 handed back as a rules red, never landed) and a green one lands the same lanes, the normalised events and the queue equal those of a run with a sound record', () => [
      (red.clean.split || green.clean.split) && red.clean.again >= 1 && red.clean.dropped === 'T-003' && /T-003:rules/.test(red.clean.handed) && red.clean.landed === 'T-001,T-004' && green.clean.again === 1 && green.clean.landed === 'T-001,T-003,T-004' && green.clean.runs >= 1 && same(red) && same(green),
      J({ sans: [red, green].map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, { ...v, ev: v.ev.length }]))), evDiff: [red, green].map((x) => ['dir', 'garbage'].map((k) => x[k].ev.filter((e) => !x.clean.ev.includes(e)).map((e) => e.slice(0, 200)))) })]);
  }
}
