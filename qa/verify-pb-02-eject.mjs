#!/usr/bin/env node
/**
 * qa/verify-pb-02-eject.mjs — a lane leaves a red batch on evidence only: a storm of one exception goes to the lane that
 * changes its file, an order-dependent red ejects nobody and is quarantined with a fix task, every red says its names and
 * messages, and the culprit is on Studio Status. Real engine trains on a copy of this studio in a temp folder; only the
 * land command is a stand-in (a "test" is a file tests/<Class>.cs with its rule in a comment). worldKit is used by the
 * other verify-pb scripts.   node qa/verify-pb-02-eject.mjs [--root <checkout>]     Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = process.argv.indexOf('--root');
export const REPO = arg > 0 ? path.resolve(process.argv[arg + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const imp = (rel, root = REPO) => import(pathToFileURL(path.join(root, rel)).href);

/** Counts checks: ok(id, what, pass, detail), end(name) prints the summary and sets the exit code. */
export function checker() {
  let n = 0;
  let failed = 0;
  return {
    ok(id, what, pass, detail) {
      n += 1;
      if (!pass) failed += 1;
      console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${what}${pass ? '' : ` -> ${JSON.stringify(detail)?.slice(0, 1800)}`}`);
    },
    end(name) { console.log(`${name} verify summary: ${n - failed}/${n} PASS`); process.exitCode = failed ? 1 : 0; },
  };
}
export const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
  return path.join(dir, rel);
};
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
export const git = (cwd, ...a) => {
  const r = spawnSync('git', [...ID, ...a], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/**
 * The land command: merges the branches on a detached head and runs the tests of that tree, in name order. A test's file:
 * red-if: <file> (red while the tree holds it), red-after: <Class> (red when that class ran before it in this run),
 * red-whole (red in every whole run), throws: <file:line> (the exception and where). It writes NUnit results.
 */
const STUB = `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const target = 'port/main';
git('checkout', '-q', '--detach', target);
const before = git('rev-parse', 'HEAD').stdout.trim();
const list = (v) => (v ? v.split(';').filter(Boolean) : null);
const named = list(E.STUDIO_LAND_RETRY_TESTS);
const probe = E.STUDIO_LAND_PROBE === '1';
const done = (code, x = {}) => { fs.appendFileSync(ctl, JSON.stringify({ srcs, probe, named, code, ...x }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('checkout', '-q', '--detach', before); done(2); }
if (probe && git('cat-file', '-e', 'HEAD:probe-broken').status === 0) done(9);
if (probe) console.log('[land-probe] honoured');
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').filter(Boolean);
const out = files.includes('no-quarantine') ? [] : list(E.STUDIO_QUARANTINE) || [];
if (out.length) console.log('[quarantine] honoured\\n[land-contract] honours: quarantine=yes');
const tests = files.filter((f) => /^tests\\/\\w+\\.cs$/.test(f)).sort().map((f) => { const t = git('show', 'HEAD:' + f).stdout; const at = (k) => new RegExp(k + ':\\\\s*(\\\\S+)').exec(t)?.[1];
  return { cls: path.basename(f, '.cs'), name: 'Game.Tests.' + path.basename(f, '.cs') + '.Run', ifFile: at('red-if'), after: at('red-after'), whole: /red-whole/.test(t), throws: at('throws') }; });
const all = tests.filter((t) => !out.includes(t.name) && (!named || named.includes(t.name)));
const ran = [];
for (const t of all) { t.red = Boolean((t.ifFile && files.includes(t.ifFile)) || (t.after && ran.includes(t.after)) || (t.whole && !named)); ran.push(t.cls); }
const fails = all.filter((t) => t.red);
const body = (t) => '<failure><message><![CDATA[' + (t.throws ? 'IndexOutOfRangeException : Index was outside the bounds of the array.' : 'Expected: 1 But was: 2') + ']]></message><stack-trace><![CDATA[' + (t.throws ? 'at Game.View.Begin () [0x00000] in ' + t.throws : 'at ' + t.name) + ']]></stack-trace></failure>';
const row = (t, i) => '<test-case fullname="' + t.name + '" name="Run" result="' + (t.red ? 'Failed' : 'Passed') + '" start-time="2026-01-01 10:00:' + String(i % 60).padStart(2, '0') + 'Z" duration="1.0"' + (t.red ? '>' + body(t) + '</test-case>' : '/>');
fs.writeFileSync(path.join(gw, 'TestResults.xml'), '<test-run total="' + all.length + '" failed="' + fails.length + '">' + all.map(row).join('\\n') + '</test-run>');
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
if (fails.length) console.log('Test Count: ' + all.length + ', Passed: ' + (all.length - fails.length) + ', Failed: ' + fails.length + '\\n' + fails.length + ' test(s) failed');
if (!fails.length && !probe) git('branch', '-f', target, 'HEAD');
git('checkout', '-q', '--detach', before);
done(fails.length ? 1 : 0, { fails: fails.map((t) => t.name), moved: !fails.length && !probe });
`;

const TRAIN = (S) => `import fs from 'node:fs';
import { runUnityTrain, readUnityQueue } from ${JSON.stringify(pathToFileURL(path.join(S, 'harness', 'unity-train.mjs')).href)};
const { trainDeps } = await import(${JSON.stringify(pathToFileURL(path.join(S, 'harness', 'task.mjs')).href)});
const board = process.argv[2] === 'board';
const handed = []; const logs = [];
const real = board ? trainDeps({ markDoneRunning: async () => {}, clearDoneRunning: async () => {} }, { forDone: true }) : {};
const handBack = (lane, note, o) => { handed.push({ task: lane.task, cause: o?.cause || null, note }); real.handBack?.(lane, note, o); };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { ...(board ? { board: real.board } : {}), handBack } });
console.log(JSON.stringify({ id: r.id, landed: r.landed, held: (r.held || []).map((h) => h.task), dropped: (r.dropped || []).map((d) => d.task), handed, logs, message: r.message, queue: readUnityQueue(process.cwd()).map((e) => e.task) }));
`;

const PASS_ENV = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|LANG|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i;
const SMALL = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off',
  STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1',
  STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off',
  STUDIO_HEAVY_OOM_RETRY: 'off', STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
  STUDIO_GATE_SLOTS: '0', STUDIO_VERIFY_DETACH: 'off' };

/** A copy of this studio in a temp folder (its harness is REPO's), and worlds of an engine repo with queued lanes in it. */
export function worldKit(name) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  const S = path.join(T, 'studio-copy');
  const skip = new Set(['.git', '.studio', '.lanes', 'node_modules', 'bench', 'templates', 'web', 'cartridges', 'docs']);
  fs.cpSync(REPO, S, { recursive: true, filter: (src) => !skip.has(path.relative(REPO, src).split(path.sep)[0]) });
  for (const x of ['studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/mode.json', 'studio/handoffs']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  const stub = write(T, 'land-stub.mjs', STUB);
  const trainFile = write(S, '.studio/train-probe.mjs', TRAIN(S));
  const evFile = path.join(S, '.studio', 'events.jsonl');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => PASS_ENV.test(k))), ...SMALL, AGENT_EVENTS_FILE: evFile,
    STUDIO_MAIN_ROOT: S, STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem') };
  const fwd = (p) => p.split(path.sep).join('/');
  const kit = { T, S, env, m: 0 };
  kit.read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };
  kit.events = (re = /./) => (fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((e) => re.test(e.type));
  kit.node = (args, extra = {}) => spawnSync(process.execPath, args, { cwd: S, env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true, timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  kit.task = (...a) => kit.node([path.join(S, 'harness', 'task.mjs'), ...a]);
  const taskLine = (box) => (t) => `- [${box}] **${t.id}** [${t.p || 'P1'}] (\`engine-porter\`) — ${t.title || `work ${t.id}`}`;
  /** tasks: [{ id, doing, p, title }]: the open board, those with doing in progress. */
  kit.board = (tasks) => {
    const part = (doing, box) => tasks.filter((t) => Boolean(t.doing) === doing).map(taskLine(box)).join('\n');
    write(S, 'studio/NEXT.md', `# Studio Task Queue\n\n## IN_PROGRESS\n${part(true, '>')}\n\n## BACKLOG\n${part(false, ' ')}\n\n## DONE\n`);
  };
  /** files: the target's; lanes: { task: { file: text } }; cfg: engines.unity's extra keys. */
  kit.world = ({ files, lanes, cfg = {}, queue = Object.keys(lanes) }) => {
    for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true });
    for (const x of ['studio/task-holds.json', 'studio/handoffs']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.writeFileSync(evFile, '');
    kit.m += 1;
    const R = path.join(T, `repo-${kit.m}`);
    const GW = path.join(T, `gate-${kit.m}`);
    const ctl = path.join(T, `runs-${kit.m}.jsonl`);
    fs.mkdirSync(R, { recursive: true });
    git(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries(files)) write(R, f, t);
    git(R, 'add', '-A'); git(R, 'commit', '-qm', 'start');
    git(R, 'checkout', '-q', '-b', 'dev'); git(R, 'worktree', 'add', '-q', '--detach', GW, 'port/main');
    const heads = {};
    const commit = (t, fs0) => {
      const br = `feat/${t.toLowerCase()}`;
      git(R, 'checkout', '-q', ...(heads[t] ? [br] : ['-b', br, 'port/main']));
      for (const [f, x] of Object.entries(fs0)) { if (x === null) fs.rmSync(path.join(R, f)); else write(R, f, x); }
      git(R, 'add', '-A'); git(R, 'commit', '-qm', `${br} work`);
      heads[t] = git(R, 'rev-parse', br);
      git(R, 'checkout', '-q', 'dev');
    };
    for (const [t, fs0] of Object.entries(lanes)) commit(t, fs0);
    const land = `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`;
    const unity = { land, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...cfg };
    write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity } }, null, 2)}\n`);
    const entry = (task, i) => ({ task, agent: `porter-${i}`, branch: `feat/${task.toLowerCase()}`, head: heads[task], at: new Date(Date.now() + i).toISOString() });
    write(S, '.studio/train/unity-queue.json', JSON.stringify(queue.map(entry)));
    const runs = () => (fs.existsSync(ctl) ? fs.readFileSync(ctl, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    const said = () => runs().map((r) => `${r.srcs.map((x) => x.split('/').pop()).join('+')}:${r.code}${r.probe ? 'p' : ''}${r.named ? 'n' : ''}${r.moved ? 'M' : ''}`);
    return { R, heads, commit, runs, said };
  };
  kit.train = (mode = '', extra = {}) => {
    const r = kit.node([trainFile, mode], extra);
    const line = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    return line ? JSON.parse(line) : { raw: `${r.stdout}${r.stderr}`.slice(-2500) };
  };
  kit.status = () => kit.node([path.join(S, 'harness', 'unity-train.mjs'), 'status']).stdout;
  kit.end = () => fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return kit;
}

const test = (cls, rule = '') => ({ [`tests/${cls}.cs`]: `class ${cls} {} // ${rule}\n` });
const many = (n, rule) => Object.assign({}, ...Array.from({ length: n }, (_, i) => test(`Storm${String(i + 1).padStart(2, '0')}`, rule)));
const brief = (a, w) => ({ runs: w.said(), landed: a.landed, held: a.held, dropped: a.dropped, message: a.message, raw: a.raw, logs: a.logs?.slice(-14) });

async function main() {
  const { ok, end } = checker();
  const kit = worldKit('pb02');
  try {
    // ---------- a storm: 22 reds, one exception, one lane that changes its file ----------
    {
      const spam = 'red-if: Assets/View.on throws: Assets/View.cs:42';
      const w = kit.world({ files: { 'Assets/View.cs': 'class View {}\n', 'base.txt': 'b\n', ...many(21, spam) },
        lanes: { 'T-101': { 'a.txt': 'a\n' }, 'T-102': { 'Assets/View.cs': 'class View { int broken; }\n', 'Assets/View.on': 'x\n' }, 'T-103': test('Own', spam) } });
      const a = kit.train();
      const runs = w.said();
      ok('PB02-STORM', '22 reds of one exception in a file one lane changed: that lane is held after one by-name run, no search, the others land in the same train',
        a.held?.join() === 'T-102' && a.landed?.join() === 'T-101,T-103' && !a.dropped.length && runs.length === 3 && runs[1] === 't-102:1pn' && w.runs()[0].fails.length === 22, brief(a, w));
      const red = kit.events(/\.red$/)[0];
      ok('PB02-SAID', 'the red line has five test names and the message with its file', /Storm03\.Run/.test(red?.msg) && /IndexOutOfRangeException[^)]*\(View\.cs\)/.test(red?.msg), red?.msg);
      const land = kit.events(/^engine\.land$/)[0];
      ok('PB02-SAID-LAND', 'the land event of the red says names and message too', /IndexOutOfRangeException/.test(land?.msg), land?.msg);
      const st = kit.status();
      ok('PB02-STATUS', 'train status shows the red and "culprit: T-102 (red with it alone on the target)"', /Red in train/.test(st) && /culprit: T-102 \(red with it alone on the target\)/.test(st), st.slice(0, 1500));
      const { truthFacts } = await imp('harness/status-truth.mjs', kit.S);
      const line = truthFacts(null, { workers: [], events: kit.events(), now: Date.now() }).culpritVerdict;
      ok('PB02-STUDIO-STATUS', 'the next Studio Status pass has the culprit and its proof', /T-102 \(red with it alone/.test(line), line);
      ok('PB02-BRIEF', 'the held lane\'s hand-back names its tests, their message and the log', /Red: Game\.Tests\.Own|Red: Game\.Tests\.Storm/.test(a.handed?.[0]?.note) && /They say: 22 tests: IndexOutOfRange/.test(a.handed?.[0]?.note)
        && /Its log: /.test(a.handed?.[0]?.note), a.handed);
    }
    // ---------- two culprits, each with its own red test ----------
    {
      const files = { 'base.txt': 'b\n', ...many(3, '') };
      const w = kit.world({ files, lanes: { 'T-111': { ...test('OwnA', 'red-if: a.on'), 'a.on': 'x\n' }, 'T-112': { 'ok.txt': 'x\n' }, 'T-113': { ...test('OwnC', 'red-if: c.on'), 'c.on': 'x\n' } } });
      const a = kit.train();
      ok('PB02-MANY', 'two lanes that each own a red test leave together: one complete run after them, not one per culprit', a.held?.slice().sort().join() === 'T-111,T-113' && a.landed?.join() === 'T-112'
        && w.runs().filter((r) => !r.named && !r.probe).length === 2, brief(a, w));
    }
    // ---------- a red on a test no lane changed ----------
    {
      const w = kit.world({ files: { 'base.txt': 'b\n', 'broken.on': 'x\n', ...test('Rules', 'red-if: broken.on') }, lanes: { 'T-121': { 'a.txt': 'a\n' }, 'T-122': { 'b.txt': 'b\n' } } });
      const a = kit.train();
      ok('PB02-MAIN-ALONE', 'a red on a test no lane changed ejects nobody: the target alone is probed by name and the lanes wait for it', !a.held?.length && !a.dropped?.length && a.queue?.length === 2
        && w.runs().some((r) => r.probe && r.named && /-target$/.test(r.srcs[0])), brief(a, w));
    }
    // ---------- order pollution ----------
    const order = (cfg, only) => {
      const lanes = { 'T-131': { ...test('Apollute'), 'tests/Zebra.cs': 'class Zebra {} // red-after: Apollute\n// a clearer message\n' }, 'T-132': { 'b.txt': 'b\n' } };
      if (only) delete lanes['T-132'];
      kit.board([{ id: 'T-131', doing: true }, { id: 'T-132', doing: true }]);
      return kit.world({ files: { 'base.txt': 'b\n', ...test('Zebra', 'red-after: Apollute') }, lanes, cfg });
    };
    for (const [id, cfg, only] of [['', {}, false], ['-NO-RETRY', { retryStages: [], ownTestsRed: 'hunt' }, false], ['-ONE-LANE', { retryStages: [] }, true]]) {
      const w = order(cfg, only);
      const a = kit.train();
      const q = kit.read('studio/game.json')?.engines?.unity?.quarantine || [];
      ok(`PB02-ORDER${id}`, `red only after another test ran, green alone on the batch's tree${id ? ` (${JSON.stringify(cfg)}${only ? ', a batch of one' : ''})` : ''}: nobody is ejected and the batch lands`,
        !a.held?.length && !a.dropped?.length && a.landed?.length === (only ? 1 : 2), brief(a, w));
      const task = q[0]?.task;
      const note = task && fs.existsSync(path.join(kit.S, 'studio', 'handoffs', `${task}.md`)) ? fs.readFileSync(path.join(kit.S, 'studio', 'handoffs', `${task}.md`), 'utf8') : '';
      ok(`PB02-ORDER-QUARANTINE${id}`, 'the test is quarantined as order_dependent for at most 48 h, with an open fix task on the board that names the test that ran before it', q.length === 1 && q[0].rule === 'order_dependent'
        && q[0].test === 'Game.Tests.Zebra.Run' && Date.parse(q[0].until) - Date.now() <= 48 * 3600000 && fs.readFileSync(path.join(kit.S, 'studio', 'NEXT.md'), 'utf8').includes(`**${task}**`)
        && /right after Game\.Tests\.Apollute\.Run/.test(note), { q, note: note.slice(0, 300), ev: kit.events(/quarantine|order/).map((e) => e.msg) });
    }
    // ---------- the same after a guilty lane left: nothing may land by name any more ----------
    for (const [id, more] of [['', {}], ['-IGNORED', { 'no-quarantine': 'x\n' }]]) {
      kit.board([{ id: 'T-131', doing: true }, { id: 'T-132', doing: true }, { id: 'T-133', doing: true }]);
      const w = kit.world({ files: { 'base.txt': 'b\n', ...more, ...test('Zebra', 'red-after: Apollute') },
        lanes: { 'T-131': test('Apollute'), 'T-132': { 'b.txt': 'b\n' }, 'T-133': { ...test('Own', 'red-if: own.on'), 'own.on': 'x\n' } } });
      const a = kit.train();
      const good = id ? !a.landed?.length && a.queue?.length === 3 : a.landed?.join() === 'T-131,T-132';
      ok(`PB02-ORDER-ROUND${id}`, id ? 'and with a land script that ignores the quarantine: the lanes stay queued, nobody is blamed, and the train does not go round again'
        : 'an order-dependent red beside a real one: the lane with the real one leaves, the rest land on a complete run without the order-dependent test',
      a.held?.join() === 'T-133' && !a.dropped?.length && good && w.runs().length <= 8, brief(a, w));
    }
    await caps(ok, kit);
    await steps(ok);
  } finally { kit.end(); }
  end('PB-02');
}

/** The train may quarantine only what its own records hold, three tests at most. */
async function caps(ok, kit) {
  const { quarantineOnRecord } = await imp('harness/pipelines/train-verify/own-quarantine.mjs', kit.S);
  const { noteOrder } = await imp('harness/engine-flakes.mjs', kit.S);
  kit.world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-141': { 'a.txt': 'a\n' } } });
  const emit = () => {};
  const ask = (tests, train = 'tr-9') => quarantineOnRecord({ root: kit.S, tests, rule: 'order_dependent', train, why: 'x', title: 'Fix x', emit, createTask: () => 'T-141' });
  const bare = await ask(['A.B.C']);
  noteOrder(kit.S, 'unity', { train: 'tr-9', lanes: ['T-141'], found: ['A.B.C', 'A.B.D', 'A.B.E', 'A.B.F'].map((t) => ({ test: t, after: 'A.B.Z' })) });
  const other = await ask(['A.B.C'], 'tr-10');
  const four = await ask(['A.B.C', 'A.B.D', 'A.B.E', 'A.B.F']);
  const noTask = await quarantineOnRecord({ root: kit.S, tests: ['A.B.C'], rule: 'order_dependent', train: 'tr-9', why: 'x', title: 'Fix x', emit, createTask: () => 'T-999' });
  ok('PB02-ORDER-CAPS', 'no record, another train\'s record, four tests, or a fix task that is not on the board: nothing is quarantined, with the reason', [bare, other, four, noTask].every((r) => r.ok === false && r.why)
    && !(kit.read('studio/game.json').engines.unity.quarantine || []).length, [bare, other, four, noTask]);
}

/** nextStep over made-up outcomes: a red that is green by name on the whole batch's tree never hands a lane back. */
async function steps(ok) {
  const { nextStep, stepInput } = await imp('harness/engine-steps.mjs');
  const T = 'Game.Tests.Zebra.Run';
  const bad = [];
  let cases = 0;
  for (const n of [1, 2, 3, 5]) for (const retryOn of [true, false]) for (const suspect of [null, 'L1', `L${n}`]) for (const own of [true, false]) {
    const lanes = Array.from({ length: n }, (_, i) => `L${i + 1}`);
    const results = [];
    const ties = suspect && n > 1 ? { suspect, tied: [suspect], untied: lanes.filter((x) => x !== suspect), sp: {} } : null;
    cases += 1;
    for (let i = 0; i < 40; i += 1) {
      const st = nextStep(stepInput({ cfg: {}, lanes, results, ties, owners: { [T]: own && suspect ? [suspect] : [] }, state: { probeHonoured: true, targetChecked: false, stageRetryOn: retryOn, stageRetried: results.some((r) => r.kind === 'retry') }, live: { byNameOk: true } }));
      if (['handback', 'own'].includes(st.step)) bad.push({ n, retryOn, suspect, own, step: st.step, cause: st.cause });
      if (!st.group && st.step !== 'probe') break;
      const named = st.run === 'name';
      results.push({ kind: st.step, group: st.group || [], status: named ? 'pass' : 'red', failures: named ? [] : [T], byName: Boolean(st.byName), r: named ? {} : { failureFacts: { [T]: { prev: 'Game.Tests.Apollute.Run' } } },
        ...(st.check ? { check: true } : {}), ...(st.alone ? { alone: true } : {}), ...(st.step === 'retry' && named ? { named: true } : {}), ...(st.suspect ? { suspect: st.suspect } : {}) });
    }
  }
  ok('PB02-STEPS', `${cases} made-up rounds whose red is never red by name: no lane is handed back or held in any of them`, !bad.length, bad.slice(0, 6));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
