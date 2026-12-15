/**
 * qa/selftest-300k.mjs — 3.00 (k): a lane frozen in the engine train's queue does not block new work on its folders.
 * Queued, it lets go of its folder claims; a new engine task on those folders starts built on it (its worktree cut from
 * the queued head, waiting for it: task after). Base and stacked lane land in one train, base first; a base handed back,
 * parked or closed without landing keeps the stacked lane out (held, told once, shown in train status); one level of
 * stacking by default (engines.<x>.stackDepth). Scaffolding as qa/selftest-298b.mjs (made-up engine repos, a land stub).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readJsonFile as readJson, writeIn as write } from './kit.mjs';

export async function selftest300K({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300k-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_TEST_FREEMEM_MB: '64000',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300k-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `300k-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-300k.jsonl');
  const envOf = () => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-300k-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const reset = () => {
    for (const x of ['train', 'engine', 'tmp', 'locks', 'line']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
    fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true });
    fs.writeFileSync(evFile, '');
  };
  let rn = 0;
  // A made-up engine repo: port/main checked out in a gate worktree; each lane a branch off port/main (or off another lane).
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'a.txt', 'a\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, files, from = 'port/main'] of lanes) {
      g(R, 'checkout', '-q', '-B', br, from);
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, GW, heads };
  };
  // The land stub: merges the branches into the gate worktree; a tree holding RED is a red run (nothing lands).
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs }) + '\\n');
const before = git(gw, 'rev-parse', 'HEAD').stdout.trim();
for (const s of srcs) { const m = git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git(gw, 'merge', '--abort'); git(gw, 'reset', '-q', '--hard', before); console.log('conflict ' + s); process.exit(2); } }
if (fs.existsSync(path.join(gw, 'RED'))) { git(gw, 'reset', '-q', '--hard', before); console.log('red: RED is in the tree'); process.exit(1); }
console.log('landed ' + srcs.join(' '));
`);
  const cfgFor = (E, ctl, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, ...extra });
  const qTasks = () => (readJson(path.join(S, '.studio', 'train', 'unity-queue.json')) || []).map((e) => e.task);
  // Engine tasks on the board: their track, branch and lane (the task.added record laneOf reads).
  const tasks = (list) => `import { emitEvent } from ${u('harness/event.mjs')}; import { setEngineTask } from ${u('harness/engine-tracks.mjs')};
for (const [id, lane, branch] of ${JSON.stringify(list)}) { setEngineTask(id, { engine: 'unity', track: 'engine:unity', ...(branch ? { branch } : {}) }); emitEvent({ type: 'task.added', agent: 't', task: id, msg: 'Queued ' + id + ' [P1] (engine-porter): art in ' + lane, meta: { role: 'engine-porter', track: 'engine:unity', lane } }); }`;
  const queueCode = (task, branch, agent) => `const { queueUnityTask } = await import(${u('harness/unity-train.mjs')}); const r = queueUnityTask(process.cwd(), { engine: 'unity', task: ${JSON.stringify(task)}, agent: ${JSON.stringify(agent)}, branch: ${JSON.stringify(branch)} });`;
  // A train with a board (the task-after holds count only with one); done: tasks closed on the board.
  const TRAIN = ({ inProgress, done = [], only = null }) => `import { runUnityTrain, unityStatusText, heldNow } from ${u('harness/unity-train.mjs')};
const handed = []; const closed = [];
const board = { inProgress: ${JSON.stringify(inProgress)}.map((id) => ({ id, title: id })), backlog: [], done: ${JSON.stringify(done)}.map((id) => ({ id, title: id })) };
const deps = { board: () => board, handBack: (lane) => handed.push(lane.task), close: (lane) => { closed.push(lane.task); return { ok: true }; } };
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps, ${only ? `only: ${JSON.stringify(only)}, ` : ''} });
const status = unityStatusText(process.cwd(), { engine: 'unity', held: await heldNow(process.cwd(), 'unity', board) });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), deferred: r.deferred, held: r.held, handed, closed, status, message: r.message }));`;
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const anc = (R, a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: R, windowsHide: true }).status === 0;

  try {
    // ================= (a, b, f) the stacked start; a lane still worked on; a stack on a stack =================
    {
      reset();
      const E = engineRepo([['port/t-1', { 'Game/Art/Trees/oak.txt': 'oak\n' }]]);
      const ctl = path.join(T, 'ctl-a');
      setEngines({ unity: cfgFor(E, ctl) });
      const r = probe(`${tasks([['T-1', 'Game/Art/Trees', 'port/t-1'], ['T-2', 'Game/Art/Trees/Oak'], ['T-3', 'Game/Fees'], ['T-4', 'Game/Fees/Panel'], ['T-5', 'Game/Art/Trees/Oak/Leaves']])}
const lock = await import(${u('harness/lock.mjs')});
lock.claim('task:T-1', 'porter-a'); lock.claim('path:Game/Art/Trees', 'porter-a'); lock.claim('task:T-3', 'porter-c'); lock.claim('path:Game/Fees', 'porter-c');
const before = lock.claim('path:Game/Art/Trees', 'porter-b');
${queueCode('T-1', 'port/t-1', 'porter-a')}
const after = lock.claim('path:Game/Art/Trees/Oak', 'porter-b');
const busy = lock.claim('path:Game/Fees', 'porter-d');
const ag = await import(${u('harness/agent.mjs')}); const th = await import(${u('harness/task-hold.mjs')});
const lane = ag.launchEngineLane({ task: 'T-2', agent: 'porter-b', role: 'engine-porter' });
const q = { inProgress: [{ id: 'T-1' }, { id: 'T-2' }], backlog: [], done: [] };
const holds = th.readHolds();
const notWorked = th.stackFor('T-4', { q });
const start = th.holdReason('T-2', q);
const show = th.stackLine('T-2', q);
const ov = (await import(${u('harness/task-overlap.mjs')})).findOverlaps({ title: 'more leaves', role: 'engine-porter', meta: { lane: 'Game/Art/Trees/Oak/Bark', track: 'engine:unity' }, board: { inProgress: [{ id: 'T-1', title: 'trees' }], backlog: [], done: [] }, inFlight: [] });
console.log(JSON.stringify({ queued: r.ok, msg: r.message, before: before.ok, after: after.ok, busy: busy.ok, lane: lane && { dir: lane.dir, note: lane.note, refuse: lane.refuse || null }, hold: holds['T-2'] || null, notWorked, start, show, ov: ov.found.map((f) => f.text) }));`);
      const wt = r.lane?.dir || '';
      const head = wt ? g(wt, 'rev-parse', 'HEAD').stdout.trim() : '';
      await guard('3.00 (a1) once T-1 is queued for the engine train its folder claim is let go: another agent claims a folder inside it, which was refused just before ("Lane ... is taken" at launch) (fails before this fix: a queued lane kept its folders until the train landed it, 2 to 4 hours)', () => [
        r.queued === true && r.before === false && r.after === true, J(r)]);
      await guard('3.00 (a2) a new task on those folders starts built on the queued lane: its engine worktree holds T-1\'s queued commit, it is recorded as waiting for T-1 (task after, stackedOn T-1 at its queued head), its start is not held for it, and the brief, the board line and the overlap advice say so (fails before this fix: the worktree was cut from port/main without T-1\'s work, so the two lanes met at landing)', () => [
        Boolean(wt) && anc(E.R, E.heads['port/t-1'], head) && r.hold?.after?.join() === 'T-1' && r.hold?.stackedOn?.head === E.heads['port/t-1'] && r.start === null
          && /Your lane is built on T-1 \(queued\): do not rebase; if T-1 is handed back you will be told/.test(r.lane?.note || '') && /^T-2 is built on T-1 \(queued for the unity train/.test(r.show || '')
          && r.ov.some((t) => /T-1 .*can start now, built on it/.test(t)) && !r.ov.some((t) => /consider stacking/.test(t)), J({ wt, head, lane: r.lane, hold: r.hold, start: r.start })]);
      await guard('3.00 (b1) a lane still being worked on keeps its folder exactly as today: its claim refuses another agent and a task on its folders is not stacked on it (fails before this fix: there was no stack check to ask; the claim refusal itself is today\'s)', () => [
        r.busy === false && r.notWorked === null, J(r)]);
      // T-2 done and queued: a stack on it (T-5) stands two deep.
      g(wt, 'checkout', '-q', '-B', 'unity/t-2');
      write(wt, 'Game/Art/Trees/Oak/leaf.txt', 'leaf\n'); g(wt, 'add', '-A'); g(wt, 'commit', '-qm', 't-2 work');
      const f = probe(`${queueCode('T-2', 'unity/t-2', 'porter-b')} const th = await import(${u('harness/task-hold.mjs')});
const q = { inProgress: [{ id: 'T-1' }, { id: 'T-2' }], backlog: [], done: [] };
const one = th.stackFor('T-5', { q });
const gj = JSON.parse((await import('node:fs')).readFileSync('studio/game.json', 'utf8')); gj.engines.unity.stackDepth = 2; (await import('node:fs')).writeFileSync('studio/game.json', JSON.stringify(gj));
const two = th.stackFor('T-5', { q });
console.log(JSON.stringify({ queued: r.ok, msg: r.message, one, two, order: (await import(${u('harness/unity-train.mjs')})).readUnityQueue(process.cwd()).map((e) => e.task) }));`);
      await guard('3.00 (f1) a stack on a stack is bounded: with engines.unity.stackDepth unset (1) a task on T-2\'s folders, T-2 itself built on queued T-1, is not stacked and says why; with stackDepth 2 it stacks on T-2 at depth 2 (fails before this fix: no stacking at all)', () => [
        f.queued === true && /engines\.unity\.stackDepth is 1: it starts from the target as before/.test(f.one?.not || '') && f.two?.base === 'T-2' && f.two?.depth === 2 && /T-2 is built on T-1/.test(f.msg || ''), J(f)]);
      setEngines({ unity: cfgFor(E, ctl) });
      // ================= (c) base and stacked lane in one train =================
      const c = probe(TRAIN({ inProgress: ['T-1', 'T-2'] }));
      const runs = (() => { try { return fs.readFileSync(`${ctl}-runs.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } })();
      await guard('3.00 (c1) the base and the lane built on it ride one train: both land, the base first, no conflict, nothing deferred or held (fails before this fix: the stacked lane was held until its base\'s task closed, a whole train later)', () => [
        c.landed?.join() === 'T-1,T-2' && !c.dropped?.length && !c.deferred?.length && !(c.held || []).length && c.closed?.join() === 'T-1,T-2' && anc(E.R, head, 'port/main') && runs.length === 1 && !qTasks().length, J({ c, runs })]);
    }

    // ================= (d, e, g) a base handed back, re-queued, parked, closed =================
    {
      reset();
      const E = engineRepo([['port/t-11', { 'Game/Art/Rocks/a.txt': 'a\n', RED: 'red\n' }]]);
      g(E.R, 'checkout', '-q', '-B', 'port/t-12', 'port/t-11'); write(E.R, 'Game/Art/Rocks/b.txt', 'b\n'); g(E.R, 'add', '-A'); g(E.R, 'commit', '-qm', 't-12 work'); g(E.R, 'checkout', '-q', 'dev');
      E.heads['port/t-12'] = g(E.R, 'rev-parse', 'port/t-12').stdout.trim();
      const ctl = path.join(T, 'ctl-d');
      setEngines({ unity: cfgFor(E, ctl) });
      const st = probe(`${tasks([['T-11', 'Game/Art/Rocks', 'port/t-11'], ['T-12', 'Game/Art/Rocks/B', 'port/t-12']])}
const th = await import(${u('harness/task-hold.mjs')});
${queueCode('T-11', 'port/t-11', 'porter-a')}
th.recordStack('T-12', { base: 'T-11', engine: 'unity', branch: 'port/t-11', head: ${JSON.stringify(E.heads['port/t-11'])}, depth: 1 }, 'porter-b');
const r2 = queueUnityTask(process.cwd(), { engine: 'unity', task: 'T-12', agent: 'porter-b', branch: 'port/t-12' });
console.log(JSON.stringify({ a: r.ok, b: r2.ok }));`);
      const d1 = probe(TRAIN({ inProgress: ['T-11', 'T-12'] }));
      const heldEv = () => evs(/^task\.train\.unity\.held$/).filter((e) => e.task === 'T-12');
      const n1 = heldEv().length;
      await guard('3.00 (d1) the base is red and handed back: the lane built on it does not land, is not handed back or blamed, stays queued, its task is told once (one held event to its agent) and train status says "T-12 is built on T-11, which was handed back: it waits" (fails before this fix: no stacked lanes; a lane holding a handed-back lane\'s commits could land without it)', () => [
        st.a && st.b && !d1.landed?.length && d1.handed?.join() === 'T-11' && qTasks().join() === 'T-12' && n1 === 1 && /T-12 held: T-12 is built on T-11, which was handed back: it waits/.test(d1.status || ''), J({ st, d1: { ...d1, status: undefined }, n1, q: qTasks() })]);
      const g1 = probe(TRAIN({ inProgress: ['T-11', 'T-12'], only: 'T-12' }));
      const nAgain = heldEv().length;
      const g2 = probe(TRAIN({ inProgress: ['T-12'], done: ['T-11'] }));
      await guard('3.00 (g1) a stacked lane never lands on a target that does not hold its base: --only T-12 leaves it out, and with T-11 closed on the board but never landed it waits ("closed without landing"); its task is not told again for the same reason (fails before this fix: a closed base let its waiting lane land with the base\'s commits)', () => [
        !g1.landed?.length && !g2.landed?.length && nAgain === n1 && qTasks().join() === 'T-12' && /closed without landing the commits T-12 holds/.test(g2.status || '') && !anc(E.R, E.heads['port/t-12'], 'port/main'), J({ g1: { ...g1, status: undefined }, g2, nAgain })]);
      const e1 = probe(`import fs from 'node:fs'; const th = await import(${u('harness/task-hold.mjs')});
const board = { inProgress: [{ id: 'T-12' }], backlog: [{ id: 'T-11' }], done: [] };
const back = th.laneWaits('T-12', board, ['T-12']);
th.setHold('T-11', { parked: { by: 'producer-1', why: 'not now', at: new Date().toISOString() } });
const parked = th.laneWaits('T-12', board, ['T-12']);
th.setHold('T-11', { parked: null });
console.log(JSON.stringify({ back, parked }));`);
      await guard('3.00 (e1) the base taken out of the queue (cancelled) or parked: the stacked task stays out and is told which, with what a person can do (fails before this fix: no such line)', () => [
        /which was handed back: it waits/.test(e1.back || '') && /which is parked: it waits; .*npm run task -- after T-12 --remove T-11/.test(e1.parked || ''), J(e1)]);
      // The base's fix: RED removed on its branch, queued again: it goes ahead of T-12 and both land in one train.
      g(E.R, 'checkout', '-q', 'port/t-11'); g(E.R, 'rm', '-q', 'RED'); g(E.R, 'commit', '-qm', 'fix'); g(E.R, 'checkout', '-q', 'dev');
      const nBefore = heldEv().length;
      const rq = probe(`${queueCode('T-11', 'port/t-11', 'porter-a')} console.log(JSON.stringify({ ok: r.ok, msg: r.message }));`);
      const order = qTasks().join();
      const d2 = probe(TRAIN({ inProgress: ['T-11', 'T-12'] }));
      await guard('3.00 (d2) the base fixed and queued again goes ahead of the lane built on it; the next train lands both, the base first, the stacked lane merges cleanly and is not told it waits (fails before this fix: a re-queued base went to the back of the queue)', () => [
        rq.ok && order === 'T-11,T-12' && d2.landed?.join() === 'T-11,T-12' && !d2.dropped?.length && anc(E.R, E.heads['port/t-12'], 'port/main') && heldEv().length === nBefore, J({ rq, order, d2: { ...d2, status: undefined }, nBefore, n: heldEv().length })]);
    }
    // ================= (h) a base handed back is started beside the lane built on it =================
    {
      reset();
      setEngines({});
      write(S, 'studio/NEXT.md', '# Studio Task Queue (`studio/NEXT.md`)\n\n## IN_PROGRESS\n\n## BACKLOG\n- [ ] **T-20** [P1] (`builder`) — Fix the base\n\n## DONE\n');
      write(S, 'studio/budget.json', `${JSON.stringify({ order: ['claude'], tools: {} }, null, 2)}\n`);
      write(S, 'studio/mode.json', `${JSON.stringify({ mode: 'extreme', autostart: { on: true, by: 'tester' }, history: [] }, null, 2)}\n`); // the supervisor starts on its own only with auto-start on
      const holds = (stacked) => write(S, 'studio/task-holds.json', `${JSON.stringify({ tasks: { 'T-20': { lane: 'Game/Sim' }, 'T-21': { lane: 'Game/Sim/Fees', ...(stacked ? { after: ['T-20'], stackedOn: { task: 'T-20', engine: 'unity', branch: 'port/t-20', head: 'abc', depth: 1 } } : {}) } } }, null, 2)}\n`);
      const PASS = `const sup = await import(${u('harness/supervisor.mjs')});
const starts = [];
const live = [{ agent: 'porter-s', role: 'builder', task: 'T-21', running: true, lane: 'Game/Sim/Fees', tool: 'claude' }];
const deps = { sessions: () => live, launchableRoles: (r) => r, nextAgentName: (role) => role + '-t', startAgent: (o) => { starts.push(o.task); return { ok: true }; } };
const r = await sup.supervise({ watcher: true, deps }, { startedAt: Date.now(), names: [] });
console.log(JSON.stringify({ starts, why: r.why }));`;
      holds(true);
      const on = probe(PASS);
      holds(false);
      const off = probe(PASS);
      await guard('3.00 (h1) a handed-back base starts beside a running lane recorded as built on it (stackedOn), while a running lane that is not built on it still blocks it by folder (fails before this fix: the supervisor would not start the base while the stacked lane was live)', () => [
        on.starts?.join() === 'T-20' && off.starts?.length === 0 && (off.why || []).some((w) => /porter-s is working in Game\/Sim\/Fees/.test(w)), J({ on, off })]);
    }
  } finally {
    for (const p of [S, T]) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ } }
  }
}
