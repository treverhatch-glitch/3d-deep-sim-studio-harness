/**
 * qa/selftest-330z.mjs — 3.30 (z): five small gaps. `train decide --restart` ends the train and a new one lands the lanes
 * left; own-test hand-backs are not dead ends; the Studio Status post carries the builders-held and named-jobs lines and the
 * holder can be a named job; a cancel file's actor and onBehalfOf reach the cancelled event; whoActed names the owner for
 * the owner proxy. Stand-in studio as qa/selftest-330t.mjs (a land stub that fails a test only a lane's file makes red).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest330Z({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s330z-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const H = (f) => pathToFileURL(path.join(dir, 'harness', f)).href;

  // ================= z2: the overseer's dead ends =================
  const { overseerSheet } = await import(H('overseer.mjs'));
  const at = Date.now();
  const paused = (task, cause, i) => ({ ts: new Date(at - (5 - i) * 60000).toISOString(), type: 'task.paused', agent: 'unity-train', task, msg: `Handed back ${task}: not landed`, meta: { handBackCause: cause } });
  const sheet = await overseerSheet({ root: T, now: at, events: [0, 1, 2].flatMap((i) => [paused('T-901', 'own-tests', i), paused('T-902', 'red', i)]) });
  const dead = (sheet.sections.find((s) => s.key === 'dead-ends')?.items || []).map((x) => x.id);
  await guard('3.30 (z2) the overseer\'s dead ends: a task handed back 3 times with cause own-tests is not listed, one handed back 3 times as red is (fails before this change: both listed)', () => [dead.join() === 'T-902', JSON.stringify(dead)]);

  // ================= z5: the owner proxy named on an event =================
  const P = path.join(T, 'proxy');
  fs.mkdirSync(path.join(P, 'studio'), { recursive: true });
  g(P, 'init', '-q', '-b', 'main');
  write(P, 'studio/delegation.json', `${JSON.stringify({ agent: 'proxy-agent', actions: ['*'], proxy: true, until: new Date(at + 86400000).toISOString(), by: 'Owner Name', at: new Date(at - 60000).toISOString(), why: 'a test' })}\n`);
  g(P, 'add', '-A'); g(P, 'commit', '-qm', 'proxy', '--no-verify');
  const { whoActed } = await import(H('beta-mode.mjs'));
  const envP = (me) => ({ STUDIO_LOCK_OWNER: me, STUDIO_ROLE: '', STUDIO_TASK_PIN: '' });
  const wp = whoActed('proxy-agent', { env: envP('proxy-agent'), root: P, kind: 'protected' });
  const wo = whoActed('person-a', { env: envP(''), root: P, kind: 'protected' });
  await guard('3.30 (z5) whoActed for the owner proxy\'s shell names the owner (actor the proxy, onBehalfOf the grant\'s owner); a person in their own shell has onBehalfOf null (fails before this change: null for the proxy)', () => [
    wp.actor === 'proxy-agent' && wp.onBehalfOf === 'Owner Name' && wo.actor === 'person-a' && wo.onBehalfOf === null, JSON.stringify({ wp, wo })]);

  // ================= a stand-in studio =================
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-330z-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `330z-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-330z.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = (re) => eventsFileOf(evFile)().filter((e) => re.test(e.type));
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const probeAt = (f, code, extra = {}) => { const p = path.join(S, f); fs.writeFileSync(p, code); const r = spawnSync(process.execPath, [p], { windowsHide: true, cwd: S, env: envOf(extra), encoding: 'utf8', timeout: 300000 }); try { fs.rmSync(p, { force: true }); } catch { /* swept */ } return lastJson(r.stdout || out(r)); };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  const cli = (...a) => spawnSync(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...a], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });

  // ================= z3: the memory lines in the Studio Status post =================
  {
    const jd = path.join(S, '.studio', 'heavy', 'jobs');
    fs.mkdirSync(jd, { recursive: true });
    fs.writeFileSync(path.join(jd, 'hj-zzzz01.json'), JSON.stringify({ id: 'hj-zzzz01', kind: 'art', label: 'x', name: 'art-1', command: 'x', at: Date.now() - 7 * 60000, pid: process.pid, log: '.studio/heavy/logs/hj-zzzz01.log' }));
    fs.writeFileSync(path.join(S, '.studio', 'supervisor.json'), JSON.stringify({ status: 'stopped', ramHeld: { since: Date.now(), line: 'Builders held at 1 by memory for 40 min, 5 tasks waiting: the job "art-1" holds 12 GB' } }));
    const r = probeAt('.probe-330z-comm.mjs', `import { commFacts, statusText } from ${u('harness/communicator.mjs')};
const f = await commFacts({ root: process.cwd(), deps: { events: [], needs: [], beta: { on: false }, delegated: false, stuck: null, inProgress: [], engines: [], machine: null } });
const quiet = statusText({ ...f, heldLines: [] });
console.log(JSON.stringify({ lines: f.heldLines, text: statusText(f), quiet }));`);
    await guard('3.30 (z3) the Studio Status post carries the named-jobs line and the builders-held line (from the supervisor record), each only when it has something to say (fails before this change: neither line in the post)', () => [
      /Heavy jobs: art-1 \(art, [67] min\)/.test(r.text || '') && /Builders held at 1 by memory for 40 min/.test(r.text || '') && !/Heavy jobs|Builders held/.test(r.quiet || ''), J(r)]);
    const h = probeAt('.probe-330z-held.mjs', `import fs from 'node:fs'; import path from 'node:path';
const J = await import(${u('harness/heavy-jobs.mjs')}); const B = await import(${u('harness/heavy-budget.mjs')});
const S = process.cwd(); const now = Date.now();
fs.writeFileSync(path.join(S, '.studio', 'heavy', 'jobs', 'hj-zzzz02.json'), JSON.stringify({ id: 'hj-zzzz02', kind: 'art', label: 'x', name: 'art-2', command: 'x', at: now, pid: 4242 }));
const prof = { os: 'linux', ram: { totalGb: 16, freeGb: 10 }, cores: { logical: 8 } };
const holders = [{ pid: 4242, at: now - 20 * 60000, label: 'an art job', claim: { kind: 'art', ramGb: 12.5 } }, { pid: 2, at: now, label: 'verify', claim: { kind: 'verify', ramGb: 1 } }];
const ramCap = B.sessionCap({ configured: 4, profile: prof, holders, root: S, env: { ...process.env, STUDIO_RESERVE_RAM_GB: '2' } });
const st = {}; const a = { ramCap, holders, waiting: 5, root: S, emit: () => {} };
J.ramHeldPass(st, { ...a, now }); const line = J.ramHeldPass(st, { ...a, now: now + 31 * 60000 });
console.log(JSON.stringify({ cap: ramCap.cap, line }));`);
    await guard('3.30 (z3b) builders held by memory and the biggest holder is a named heavy job: the line names the job ("art-2"), not a land run or its kind (fails before this change if the holder was not looked up by name)', () => [h.cap < 2 && /the job "art-2" holds 12.5 GB/.test(h.line || ''), J(h)]);
  }

  // ================= z4: a cancel file's actor reaches the cancelled event =================
  {
    reset();
    const ctl = path.join(T, 'ctl-z4');
    const R = path.join(T, 'repo-z4'); const GW = path.join(T, 'gate-z4');
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'b\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    g(R, 'checkout', '-q', '-B', 'feat/z', 'port/main'); write(R, 'z.txt', 'z\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'z'); g(R, 'checkout', '-q', 'dev');
    const head = g(R, 'rev-parse', 'feat/z').stdout.trim();
    const cstub = path.join(T, 'cancel-stub.mjs');
    fs.writeFileSync(cstub, `import fs from 'node:fs'; import path from 'node:path';
const S = process.argv[2]; const id = JSON.parse(fs.readFileSync(path.join(S, '.studio', 'locks', 'unity-train.lock'), 'utf8')).id;
fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-cancel.json'), JSON.stringify({ train: id, by: 'stand-in-a', onBehalfOf: 'Owner Name', at: new Date().toISOString(), why: 'a test' }));
process.exit(1);
`);
    setEngines({ unity: { land: `node "${fwd(cstub)}" "${fwd(S)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, board: false } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify([{ task: 'T-401', agent: 'porter-0', branch: 'feat/z', head, at: new Date().toISOString() }]));
    probeAt('.probe-330z-cancel.mjs', `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: () => {} } });
console.log(JSON.stringify({ ok: r.ok }));`);
    const cx = evs(/^task\.train\.unity\.cancelled$/);
    await guard('3.30 (z4) a train that notices the cancel file writes the cancelled event with meta.actor from the file\'s by and onBehalfOf from the file (the stand-in\'s owner); with none in the file, null (fails before this change: no actor, no onBehalfOf)', () => [
      cx.length === 1 && cx[0].meta?.actor === 'stand-in-a' && cx[0].meta.onBehalfOf === 'Owner Name', J(cx)]);
  }

  // ================= z1: `train decide --restart` =================
  {
    reset();
    const testsOf = `const tests = (files, read) => files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = read(f); const r = /red-if:\\s*(\\S+)/.exec(t); return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1])) }; });`;
    const stub = path.join(T, 'land-stub.mjs');
    fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
${testsOf}
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, code, ...extra }) + '\\n'); if (code === 2) process.exit(2); process.exitCode = code; }; // a pipe: exit() would drop the lines still queued
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const fails = tests(files, (f) => git('show', 'HEAD:' + f).stdout).filter((t) => t.red);
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) { console.log(fails.length + ' test(s) failed'); git('reset', '-q', '--hard', before); }
done(fails.length ? 1 : 0);
`);
    const R = path.join(T, 'repo-z1'); const GW = path.join(T, 'gate-z1');
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); write(R, 'tests/OldTests.cs', 'class OldTests {} // red-if: src/break.txt\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const lanes = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'b.txt': 'b\n', 'src/break.txt': 'x\n' }, 'feat/c': { 'c.txt': 'c\n' }, 'feat/d': { 'd.txt': 'd\n' } };
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    const ctl = path.join(T, 'ctl-z1');
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, overseerWindowMin: 5 } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(Object.keys(lanes).map((br, i) => ({ task: `T-00${i + 1}`, agent: `porter-${i}`, branch: br, head: heads[br], at: new Date(Date.now() + i).toISOString() }))));
    const trainFile = path.join(S, '.probe-330z-train.mjs');
    fs.writeFileSync(trainFile, `import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ id: r.id, first: r.first?.id || null, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, logs }));`);
    const child = spawn(process.execPath, [trainFile], { windowsHide: true, cwd: S, env: envOf(), stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    child.stdout.on('data', (d) => { so += d; });
    const ended = new Promise((r) => child.on('close', r));
    let rdEv = null;
    for (const t0 = Date.now(); !rdEv && Date.now() - t0 < 240000;) { rdEv = evs(/^task\.train\.unity\.red$/)[0] || null; if (!rdEv) await new Promise((r) => setTimeout(r, 200)); }
    const inWindow = () => { try { return fs.readdirSync(path.join(S, '.studio', 'locks')).some((f) => /overseer window/.test(fs.readFileSync(path.join(S, '.studio', 'locks', f), 'utf8'))); } catch { return false; } };
    for (const t0 = Date.now(); rdEv && Date.now() - t0 < 60000 && !inWindow();) await new Promise((r) => setTimeout(r, 200));
    const d = cli('train', 'decide', rdEv?.meta?.train || 'none', '--hold', 'T-002', '--restart', '--by', 'owner', '--why', 'its source breaks the old test', '--engine', 'unity');
    await ended;
    const a = lastJson(so);
    const q = (readJ('.studio/train/unity-queue.json') || []).map((e) => e.task);
    const runs = runsOf(ctl);
    await guard('3.30 (z1) overseerWindowMin 5, `train decide <train> --hold T-002 --restart --by owner --why …` in the window: the train ends, T-002 is held (handed back own-tests), and ONE new train (another id) lands the other three on one more land run; nobody dropped (fails before this change if the restart did not start a new train)', () => [
      d.status === 0 && Boolean(a.first) && a.id !== a.first && a.landed?.slice().sort().join() === 'T-001,T-003,T-004' && a.handed?.map((x) => `${x.task}:${x.cause}`).join() === 'T-002:own-tests' && !a.dropped?.length
        && runs.length === 2 && q.join() === 'T-002' && Boolean(readJ('studio/task-holds.json')?.tasks?.['T-002']?.trainHold) && a.logs?.some((l) => /restarted by the overseer's decision/.test(l)),
      J({ d: out(d).slice(0, 400), a: { ...a, logs: (a.logs || []).filter((l) => /decision|restart|window/.test(l)).slice(-5) }, q, runs })]);
  }

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
