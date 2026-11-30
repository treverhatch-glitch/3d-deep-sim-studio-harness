/**
 * qa/selftest-320h.mjs — 3.20 (h): a lane held off trains (task train hold) is skipped by every pick, keeps its place
 * and is restored by release or --until; a time block keeps a queued lane off too; a hold written before the pick (after
 * the train began) is honoured; after a person's cancel the automatic start waits engines.<x>.cancelGapMin.
 * Scaffolding as qa/selftest-296c.mjs: a studio copy, a made-up engine repo, a stand-in for the land script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readJsonFile as readJson, writeIn as write } from './kit.mjs';

export async function selftest320H({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320h-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_TEST_FREEMEM_MB: '64000',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-320h-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `320h-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-320h.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  const holdsFile = path.join(S, 'studio', 'task-holds.json');
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-320h-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const task = (...args) => spawnSync(process.execPath, ['harness/task.mjs', ...args], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 120000 });
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); fs.rmSync(holdsFile, { force: true }); };
  const boardFile = path.join(S, '.studio', 'board-320h.json');
  fs.writeFileSync(boardFile, JSON.stringify({ inProgress: [], backlog: [], done: [] }));
  const setHolds = (tasks) => write(S, 'studio/task-holds.json', `${JSON.stringify({ tasks }, null, 2)}\n`);
  const holdsNow = () => readJson(holdsFile)?.tasks || {};

  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', 'b\n');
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
  fs.writeFileSync(landStub, `import { spawnSync } from 'node:child_process';
const [gw, ...srcs] = process.argv.slice(2);
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
for (const s of srcs) git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s);
console.log('landed ' + srcs.join(' '));
`);
  const cfgFor = (E, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, ...extra });
  const queue = queueUnityOf(S);
  const qTasks = () => (readJson(path.join(S, '.studio', 'train', 'unity-queue.json')) || []).map((e) => e.task);
  // pre: code run (in the probe) after the train began and before its pick (deps.drained): a hold written at that moment.
  const TRAIN = (pre = '') => `import fs from 'node:fs'; import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const deps = { board: () => JSON.parse(fs.readFileSync(${JSON.stringify(boardFile)}, 'utf8')), handBack: (lane) => handed.push(lane.task), drained: () => { ${pre} return null; } };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: r.dropped, deferred: r.deferred, held: r.held || null, handed, logs: logs.filter((l) => /held/.test(l)) }));`;
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const lanes4 = { 'port/a': { 'a.txt': 'a\n' }, 'port/b': { 'b.txt': 'b\n' }, 'port/c': { 'c.txt': 'c\n' }, 'port/d': { 'd.txt': 'd\n' } };
  const q4 = [['T-11', 'port/a'], ['T-12', 'port/b'], ['T-13', 'port/c'], ['T-14', 'port/d']];
  const statusOf = () => out(task('train', 'status', '--engine', 'unity'));

  try {
    // ================= (h1-h3) hold, release, --until =================
    {
      resetState();
      const E = engineRepo(lanes4);
      setEngines({ unity: cfgFor(E, { batchMax: 2 }) });
      queue(E, q4);
      const bad = task('train', 'hold', 'T-99', '--why', 'x', '--by', 'person-a', '--engine', 'unity');
      const h = task('train', 'hold', 'T-11', '--why', 'red test', '--until', '30m', '--by', 'person-a', '--engine', 'unity');
      const st = statusOf();
      const r1 = probe(TRAIN());
      await guard('3.20 (h1) train hold: T-11 is refused when not queued; held with who, why and until it is shown in train status, takes no seat (T-12, T-13 land with cap 2) and keeps its place at the head of the queue (fails before this change: no train hold command; the head was picked first)', () => [
        bad.status !== 0 && /not queued/.test(out(bad)) && h.status === 0 && /^\s*T-11 held: train hold by person-a: red test \(until \d\d:\d\d UTC\)/m.test(st)
          && r1.landed?.join() === 'T-12,T-13' && !r1.deferred?.length && !r1.handed?.length && qTasks().join() === 'T-11,T-14' && evs(/^task\.train\.hold$/).length === 1, J({ bad: out(bad), h: out(h), st, r1, q: qTasks() })]);
      const rel = task('train', 'release', 'T-11', '--by', 'person-a');
      const r2 = probe(TRAIN());
      await guard('3.20 (h2) train release: the next train takes the lane again and it lands with the next (fails before this change: no release of a train hold)', () => [
        rel.status === 0 && r2.landed?.join() === 'T-11,T-14' && !holdsNow()['T-11']?.trainHold && evs(/^task\.train\.release$/).length === 1, J({ rel: out(rel), r2 })]);
    }
    {
      resetState();
      const E = engineRepo(lanes4);
      setEngines({ unity: cfgFor(E, { batchMax: 2 }) });
      queue(E, q4);
      task('train', 'hold', 'T-11', '--why', 'wait', '--until', '30m', '--by', 'person-a');
      const past = holdsNow();
      past['T-11'].trainHold.until = new Date(Date.now() - 60000).toISOString(); // the time has come
      setHolds(past);
      const r1 = probe(TRAIN());
      await guard('3.20 (h3) --until passed: the hold lifts by itself with one task.train.hold_lifted event, and T-11 (the head) lands (fails before this change: no hold, no lifted event)', () => [
        r1.landed?.join() === 'T-11,T-12' && !holdsNow()['T-11']?.trainHold && evs(/^task\.train\.hold_lifted$/).length === 1, J({ r1, ev: evs(/^task\.train/).map((e) => e.type) })]);
    }

    // ================= (h4) a time block keeps a queued lane off =================
    {
      resetState();
      const E = engineRepo(lanes4);
      setEngines({ unity: cfgFor(E, { batchMax: 2 }) });
      queue(E, q4);
      const added = task('add', 'Sample change for the block check', '--by', 'person-a');
      const id = (out(added).match(/\b([A-Z]+-\d+)\b/) || [])[1] || 'T-11';
      const b = task('block', id, '--until', new Date(Date.now() + 3600000).toISOString(), '--why', 'red test', '--by', 'person-a');
      const hs = holdsNow();
      if (id !== 'T-11') { hs['T-11'] = hs[id]; delete hs[id]; setHolds(hs); } // the block as recorded, on the queued task
      const st = statusOf();
      const r1 = probe(TRAIN());
      await guard('3.20 (h4) task block --until <time> keeps a queued lane off the train (it stays queued, takes no seat; status says "blocked until"), and the command says so (fails before this change: the blocked head was picked and landed)', () => [
        /stays out of trains/.test(out(b)) && /T-11 held: blocked until \d\d:\d\d UTC: red test/.test(st) && r1.landed?.join() === 'T-12,T-13' && qTasks().join() === 'T-11,T-14', J({ added: out(added), b: out(b), st, r1 })]);
    }

    // ================= (h5) a hold written after the train began, before its pick =================
    {
      resetState();
      const E = engineRepo(lanes4);
      setEngines({ unity: cfgFor(E, { batchMax: 2 }) });
      queue(E, q4);
      const hold = JSON.stringify({ tasks: { 'T-11': { trainHold: { by: 'person-a', why: 'late', at: new Date().toISOString() } } } });
      const r1 = probe(TRAIN(`fs.writeFileSync(${JSON.stringify(holdsFile)}, ${JSON.stringify(hold)});`));
      await guard('3.20 (h5) a hold recorded after the train began but before its pick is honoured by that pick (T-11 left out, T-12 and T-13 land) (fails before this change: a lane held for a train was not read at all)', () => [
        r1.landed?.join() === 'T-12,T-13' && qTasks().join() === 'T-11,T-14' && r1.held?.[0]?.task === 'T-11', J({ r1 })]);
    }

    // ================= (h6-h7) auto-start waits after a person's cancel =================
    {
      resetState();
      const E = engineRepo(lanes4);
      setEngines({ unity: cfgFor(E) });
      queue(E, q4);
      const cancelF = path.join(S, '.studio', 'train', 'unity-cancel.json');
      const rowOf = () => probe(`import { enginePass } from ${u('harness/line-producer.mjs')};
const rows = await enginePass({ dryRun: true, deps: { root: process.cwd(), rigBudget: async () => ({ running: [], freeGb: 50 }), machine: { cpu: { busy: 0.1 } }, webTrain: false, drain: null } });
const r = rows.find((x) => x.engine === 'unity') || {}; console.log(JSON.stringify({ start: r.start, why: r.why }));`);
      const free = rowOf();
      fs.writeFileSync(cancelF, JSON.stringify({ train: 't-1', by: 'person-a', at: new Date().toISOString(), why: 'x' }));
      const gap = rowOf();
      fs.writeFileSync(cancelF, JSON.stringify({ train: 't-1', by: 'person-a', at: new Date(Date.now() - 600000).toISOString(), why: 'x' }));
      const later = rowOf();
      await guard('3.20 (h6) a train cancelled by a person just now: the automatic start does not start the next train and says "auto-start waits until HH:MM UTC after the cancel"; with no cancel, or one older than cancelGapMin (2), it starts (fails before this change: it started seconds after the cancel)', () => [
        free.start === true && gap.start === false && /auto-start waits until \d\d:\d\d UTC after the cancel by person-a/.test(gap.why || '') && later.start === true, J({ free, gap, later })]);
      fs.writeFileSync(cancelF, JSON.stringify({ train: 't-1', by: 'person-a', at: new Date().toISOString(), why: 'x' }));
      const st = statusOf();
      setEngines({ unity: cfgFor(E, { cancelGapMin: 0 }) });
      const off = rowOf();
      await guard('3.20 (h7) train status carries the same line, and engines.<x>.cancelGapMin 0 turns the wait off (fails before this change: no line, no setting)', () => [
        /auto-start waits until \d\d:\d\d UTC after the cancel by person-a/.test(st) && off.start === true, J({ st: st.slice(-600), off })]);
    }
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
