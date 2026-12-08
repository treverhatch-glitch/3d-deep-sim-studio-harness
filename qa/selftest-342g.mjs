/**
 * qa/selftest-342g.mjs — 3.42 (g): the queue core in shadow (harness/train-shadow.mjs) compares the engine train's steps
 * with STUDIO_GUILTY_LANE on too. g1 the guilty-lane trains of qa/selftest-341b.mjs: every step compared and agreeing;
 * g2 a core given another policy for one step: the mismatch with both answers; g3 the other U-3 switches' inputs reach
 * the core; g4 the coverage text; g-off guilty unset: the records of today; g-i1 no core changes what the live train
 * does; g-i2 the core's imports are pure. Stand-in repos only (the land stub of qa/selftest-341b.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, pinnedMachine, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest342G({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const Q = await imp('harness/queue-core.mjs');
  const SH = await imp('harness/train-shadow.mjs');
  const { nextStep } = await imp('harness/engine-steps.mjs');
  const T = path.join(tmpRoot, `s342g-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, ...pinnedMachine(), STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_HEAVY_OOM_RETRY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_ENGINE_RETRY_STAGES: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-342g-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `342g-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-342g.jsonl');
  const ON = { STUDIO_GUILTY_LANE: 'on' };
  const evAll = () => eventsFileOf(evFile)();
  const evs = (re) => evAll().filter((e) => re.test(e.type));
  const shadowEv = () => evs(/^train\.shadow$/).map((e) => e.meta || {});
  const u = fileUrlOf(S);
  const lastJson = (txt) => { const l = String(txt || '').split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { _raw: String(txt).slice(-2000) }; } };
  const readJ = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8')); } catch { return null; } };

  // The land stub of qa/selftest-341b.mjs: tests/<Class>.cs fails when its "red-if:" file is in the tree.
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
const done = (code, extra = {}) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, probe, named, code, ...extra }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('checkout', '-q', '--detach', before); done(2); }
if (probe) console.log('[land-probe] honoured');
const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
const files = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\\n').map((x) => x.trim()).filter(Boolean);
const complete = !named && !probe;
const once = complete && !fs.existsSync(ctl + '-once');
const tests = files.filter((f) => /^tests\\/[A-Za-z_]\\w*\\.cs$/.test(f)).map((f) => { const t = git('show', 'HEAD:' + f).stdout; const r = /red-if:\\s*(\\S+)/.exec(t); const n = /red-unless:\\s*(\\S+)/.exec(t); const o = /red-once(?::\\s*(\\S+))?/.exec(t);
  return { name: 'Game.Tests.' + /class\\s+(\\w+)/.exec(t)[1] + '.Run', red: Boolean(r && files.includes(r[1]) && !(n && files.includes(n[1]))) || Boolean(o && once && !(o[1] && srcs.includes(o[1]))) }; });
const all = tests.filter((t) => !named || named.includes(t.name));
const fails = all.filter((t) => t.red);
if (once && tests.some((t) => t.red && /red-once/.test(git('show', 'HEAD:tests/' + t.name.split('.')[2] + '.cs').stdout))) fs.writeFileSync(ctl + '-once', '1');
if (E.STUDIO_LAND_RESULT) fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'play', status: fails.length ? 'fail' : 'pass', seconds: 1, total: all.length }] }));
for (const t of fails) console.log('Failed : ' + t.name + '\\n  Expected: 1  But was: 2');
if (fails.length) console.log(fails.length + ' test(s) failed');
if (!fails.length && !probe) git('branch', '-f', target, 'HEAD');
git('checkout', '-q', '--detach', before);
done(fails.length ? 1 : 0, { tree, fails: fails.map((t) => t.name), moved: !fails.length && !probe });
`);
  // The cores a train can run with (SHADOW_CORE_342G): real, throw, none (no answer), other (another step), policy (guilty
  // off for the first step that knows its owners: a test seam, never a production path).
  const trainCode = `import * as Q from ${u('harness/queue-core.mjs')};
import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const kind = process.env.SHADOW_CORE_342G || 'real';
let bent = 0;
const engineNext = (x) => {
  if (kind === 'throw') throw new Error('a core that throws');
  if (kind === 'none') return undefined;
  if (kind === 'other') return { ...Q.engineNext(x), step: 'stop-made-up' };
  if (kind === 'policy' && !bent && x.guilty && x.owners !== undefined) { bent += 1; return Q.engineNext({ ...x, guilty: false }); }
  return Q.engineNext(x);
};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { shadowCore: { ...Q, engineNext }, handBack: (lane, note, o) => handed.push({ task: lane.task, cause: o?.cause || null }) } });
console.log(JSON.stringify({ landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), held: (r.held || []).map((h) => h.task), handed, logs, bent }));`;
  const runTrain = async (name, extra = {}) => {
    const f = path.join(S, `.probe-342g-${name}.mjs`);
    fs.writeFileSync(f, trainCode);
    const child = spawn(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    child.stdout.on('data', (d) => { so += d; });
    await new Promise((res) => child.on('close', res));
    return lastJson(so);
  };
  const reset = () => { for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy', 'decisions.jsonl']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); };
  let m = 0;
  const world = ({ files, lanes, cfg = {} }) => {
    reset();
    m += 1;
    const R = path.join(T, `repo-${m}`); const GW = path.join(T, `gate-${m}`); const ctl = path.join(T, `ctl-${m}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries(files)) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start'); g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', '--detach', GW, 'port/main');
    const heads = {};
    const tasks = Object.keys(lanes);
    for (const [t, fs0] of Object.entries(lanes)) { const br = `feat/${t.toLowerCase()}`; g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, x] of Object.entries(fs0)) write(R, f, x); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[t] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
    setEngines({ unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branches}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false, ...cfg } });
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(tasks.map((task, i) => ({ task, agent: `porter-${i}`, branch: `feat/${task.toLowerCase()}`, head: heads[task], at: new Date(Date.now() + i).toISOString() }))));
    return { R, ctl };
  };
  const back = (a) => (a.handed || []).filter((h) => h.cause !== 'own-tests').map((h) => h.task).sort();
  const targetFiles = (R) => g(R, 'ls-tree', '-r', '--name-only', 'port/main').stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  const red = (c) => `class ${c} {} // red-if: shared.txt\n`;
  // The scenarios of qa/selftest-341b.mjs (b1, b2, b3, b4, b5, b6), each with what shows its guilty-lane path ran.
  const SC = [
    ['an owner proven by an alone run', () => world({ files: { 'base.txt': 'b\n', 'tests/Xtest.cs': 'class Xtest {} // red-if: y-break.txt\n' }, lanes: { 'T-101': { 'tests/Xtest.cs': 'class Xtest {} // red-if: y-break.txt\n// a clearer message\n' }, 'T-102': { 'y-break.txt': 'x\n' }, 'T-103': { 'c.txt': 'c\n' } } }), {}, (a) => back(a).join() === 'T-102'],
    ['one of five lanes guilty', () => world({ files: { 'base.txt': 'b\n', 'tests/Core1.cs': red('Core1'), 'tests/Core2.cs': red('Core2'), 'tests/Core3.cs': red('Core3') }, lanes: { 'T-201': { 'shared.txt': 'broken\n' }, 'T-202': { 'tests/LaneB1.cs': red('LaneB1'), 'tests/LaneB2.cs': red('LaneB2') }, 'T-203': { 'tests/LaneC1.cs': red('LaneC1'), 'tests/LaneC2.cs': red('LaneC2') }, 'T-204': { 'd.txt': 'd\n' }, 'T-205': { 'e.txt': 'e\n' } } }), {}, (a) => back(a).join() === 'T-201' && (a.handed || []).length === 1],
    ['the complete run after a lane left', () => world({ files: { 'base.txt': 'b\n', 'tests/Core1.cs': 'class Core1 {} // red-if: brk.txt\n', 'tests/Flk.cs': 'class Flk {} // red-once: feat/t-301\n' }, lanes: { 'T-301': { 'brk.txt': 'x\n' }, 'T-302': { 'b.txt': 'b\n' }, 'T-303': { 'c.txt': 'c\n' }, 'T-304': { 'd.txt': 'd\n' }, 'T-305': { 'e.txt': 'e\n' } }, cfg: { flakyTests: ['Game.Tests.Flk.Run'] } }), {}, (a) => back(a).join() === 'T-301' && ['T-302', 'T-303', 'T-304', 'T-305'].every((t) => (a.landed || []).includes(t))],
    ['the combination', () => world({ files: { 'base.txt': 'b\n' }, lanes: { 'T-401': { 'tests/Newt.cs': 'class Newt {} // red-if: y.txt\n' }, 'T-402': { 'y.txt': 'y\n' }, 'T-403': { 'c.txt': 'c\n' } } }), {}, () => evs(/\.blame$/).filter((e) => e.meta?.rule === 'combination').length === 1],
    ['the flaky repeat', () => world({ files: { 'base.txt': 'b\n', 'tests/Flaky.cs': 'class Flaky {} // red-once\n' }, lanes: { 'T-501': { 'a.txt': 'a\n' }, 'T-502': { 'b.txt': 'b\n' }, 'T-503': { 'c.txt': 'c\n' } } }), {}, () => evs(/\.flaky$/).filter((e) => e.meta?.rule === 'flaky').length === 1],
    ['the cap', () => world({ files: { 'base.txt': 'b\n', 'tests/Pone.cs': 'class Pone {} // red-if: z.txt\n', 'tests/Ptwo.cs': 'class Ptwo {} // red-if: z.txt\n' }, lanes: { 'T-601': { 'tests/Pone.cs': 'class Pone {} // red-if: z.txt\n// one\n' }, 'T-602': { 'tests/Ptwo.cs': 'class Ptwo {} // red-if: z.txt\n// two\n' }, 'T-603': { 'z.txt': 'z\n' } } }), { STUDIO_ENGINE_BISECT_MAX: '1' }, () => evs(/\.blame$/).filter((e) => e.meta?.rule === 'capped').length === 1],
  ];
  // Identical runs differ in clocks, durations, ids, commit ids and the stand-in's paths: those are cut (as qa/selftest-340s.mjs).
  const norm = (list) => {
    const ids = [...new Set(list.map((e) => e.meta?.train).filter(Boolean))].sort((a, b) => b.length - a.length);
    const drop = new Set(['ts', 'ms', 'at', 'since', 'eta', 'pid', 'seconds', 'minutes', 'elapsedMs', 'durationMs', 'startedAt', 'endedAt', 'wallMs']);
    const str = (v) => ids.reduce((s, id, i) => s.split(id).join(`<train${i}>`), v).replace(/\b\d{8}-\d{6}-\d+\b/g, '<id>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<ts>').replace(/(repo|gate|ctl)-\d+/g, '$1-N').replace(/\b\d+(\.\d+)?\s?(ms|s|sec|min|minutes|seconds)\b/g, 'N$2').replace(/pid \d+/g, 'pid N').replace(/\b[0-9a-f]{7,40}\b/g, '<sha>');
    const walk = (v) => (Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !drop.has(k) && !/(Ms|Gb|Pct|Sec)$/.test(k)).map(([k, x]) => [k, walk(x)])) : typeof v === 'string' ? str(v) : v);
    return list.filter((e) => !/^train\.shadow/.test(e.type)).map(({ id: _id, ...e }) => walk(e));
  };
  const firstDiff = (a, b) => { const A = a.map((x) => JSON.stringify(x)); const B = b.map((x) => JSON.stringify(x)); for (let i = 0; i < Math.max(A.length, B.length); i += 1) if (A[i] !== B[i]) { let c = 0; while (c < (A[i] || '').length && A[i][c] === (B[i] || '')[c]) c += 1; return { i, a: (A[i] || '').slice(Math.max(0, c - 200), c + 300), b: (B[i] || '').slice(Math.max(0, c - 200), c + 300) }; } return null; };
  const sheet = (a, w) => { const events = evAll(); const [x] = norm([{ type: 'sheet', meta: { train: events.find((e) => e.meta?.train)?.meta.train }, result: { landed: a.landed, dropped: a.dropped, held: a.held, handed: a.handed }, runs: runsOf(w.ctl).map(({ srcs, probe, named, code, tree, fails, moved }) => ({ srcs, probe, named, code, tree, fails, moved })), target: g(w.R, 'log', '--topo-order', '--format=%T %s', 'port/main').stdout, holds: readJ('studio/task-holds.json') }]); return { ...x, events: norm(events) }; };
  const shadowOk = (sh) => sh.length >= 1 && sh.every((r) => r.track === 'unity' && r.compared > 0 && r.matched === r.compared && r.skipped === 0 && !r.failed && !(r.notCompared || []).length);
  const brief = (a, sh) => ({ shadow: sh, landed: a.landed, handed: a.handed, raw: a._raw });

  // In-process calls of the shadow write their event here, not to the runner's own event file.
  const evIn = path.join(T, 'events-in-process.jsonl');
  const prevEv = process.env.AGENT_EVENTS_FILE;
  const sroot = path.join(T, 'shadow-root');
  try {
    // ---- g1: every step of each guilty-lane train is compared and agrees ----
    let owner = null;
    for (const [name, make, env, did] of SC) {
      make();
      const a = await runTrain(`g1-${SC.findIndex((x) => x[0] === name)}`, { ...ON, ...env });
      const sh = shadowEv();
      if (!owner) owner = a;
      await guard(`3.42 (g1) STUDIO_GUILTY_LANE on, ${name} (qa/selftest-341b.mjs): the guilty-lane path ran, and the shadow compared every step of the engine train and each agreed (no step "not compared"; fails before: every step was "not compared: STUDIO_GUILTY_LANE")`, () => [
        did(a) && shadowOk(sh), J(brief(a, sh))]);
    }

    // ---- g2: a core given another policy for one step: the mismatch is recorded with both answers ----
    {
      SC[0][1]();
      const a = await runTrain('g2', { ...ON, SHADOW_CORE_342G: 'policy' });
      const sh = shadowEv();
      const mm = sh.flatMap((r) => r.mismatches || []);
      await guard('3.42 (g2) STUDIO_GUILTY_LANE on, the owner scenario, a core that answers one step without the guilty rule (a test seam): exactly one engine.next mismatch, the live answer is not the hold and the core\'s is the hold of T-101; the live train is unchanged (fails before: the step was not compared; a core that echoes the live answer fails it too)', () => [
        a.bent === 1 && mm.length === 1 && mm[0].point === 'engine.next' && mm[0].live !== mm[0].core && /"step":"own"/.test(mm[0].core) && /T-101/.test(mm[0].core) && !/"step":"own"/.test(mm[0].live)
          && sh.reduce((n, r) => n + r.mismatched, 0) === 1 && back(a).join() === back(owner).join() && JSON.stringify(a.landed) === JSON.stringify(owner.landed), J({ mm, sh, a: brief(a, []) })]);
    }

    // ---- g-i1: no core changes what the live train does (the combination: bisect, confirm, repeat, hand-back) ----
    {
      const make = SC[3][1];
      let w = make();
      const off = sheet(await runTrain('i1-off', { ...ON, STUDIO_TRAIN_SHADOW: 'off' }), w);
      const offShadow = shadowEv();
      const got = {};
      for (const k of ['throw', 'none', 'other']) { w = make(); const s = sheet(await runTrain(`i1-${k}`, { ...ON, SHADOW_CORE_342G: k }), w); got[k] = { s, sh: shadowEv() }; }
      const diffs = Object.fromEntries(Object.entries(got).map(([k, x]) => [k, firstDiff([off.result, off.runs, off.target, off.holds], [x.s.result, x.s.runs, x.s.target, x.s.holds]) || firstDiff(off.events, x.s.events)]));
      const asked = got.throw.sh.some((r) => r.failed && (r.notCompared || []).some((n) => /shadow failed: a core that throws/.test(n.why))) && ['none', 'other'].every((k) => got[k].sh.some((r) => r.mismatched > 0));
      await guard('3.42 (g-i1) STUDIO_GUILTY_LANE on, the combination: with a core that throws, one that answers nothing and one that answers another step, the live train\'s result, land runs (lanes, by name, code, tree, moved), target, holds and events (train.shadow removed) are identical to a run with STUDIO_TRAIN_SHADOW=off, and the shadow did ask each core (fails before: the core was never asked with the switch on)', () => [
        !offShadow.length && off.result.handed?.length === 1 && Object.values(diffs).every((d) => !d) && asked, J({ sh: Object.fromEntries(Object.entries(got).map(([k, x]) => [k, x.sh.map((r) => ({ compared: r.compared, mismatched: r.mismatched, skipped: r.skipped, failed: r.failed }))])), off: off.result, diffs })]);
    }

    // ---- g-off: STUDIO_GUILTY_LANE unset: the records of today, field for field ----
    process.env.AGENT_EVENTS_FILE = evIn;
    const recOf = (r) => { const { ts: _t, train: _n, ms: _m, ...x } = r || {}; return JSON.stringify(x); };
    {
      // The engine train of qa/selftest-340s.mjs (s2): three lanes, the second red on a test it does not own.
      world({ files: { 'base.txt': 'b\n', 'tests/Xtests.cs': 'class Xtests {} // red-if: src/bad.txt\n' }, lanes: { 'T-A': { 'a.txt': 'a\n' }, 'T-B': { 'src/bad.txt': 'b\n' }, 'T-C': { 'c.txt': 'c\n' } } });
      const a = await runTrain('off-s2', {});
      const sh = shadowEv().map(recOf);
      // The generated rounds of qa/selftest-340s.mjs (s5), guilty unset: each train's line, digested.
      let seed = 34005;
      const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
      const pick = (x) => x[Math.floor(rnd() * x.length)];
      const lines = [];
      for (let c = 0; c < 40; c += 1) {
        const lanes = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) => `L${i}`);
        const bad = lanes.filter(() => rnd() < 0.3);
        const opts = { flakyRetries: pick([0, 1, 2]), bisectMax: pick([2, 3, 9]), byNameOk: rnd() < 0.5, pair: rnd() < 0.3, targetCheck: rnd() < 0.4, knownRed: rnd() < 0.3, ownTestsRed: pick([undefined, 'hold', 'hunt']) };
        const results = []; let ties; let owners;
        for (let k = 0; k < 30; k += 1) {
          const args = { lanes, results, ties, owners, ...opts, flaky: (x) => x === 'Made.Flaky' };
          const st = nextStep(args);
          SH.engineShadow(`off-${c}`, args, st);
          if (['done', 'handback', 'next-round', 'wait-target', 'own'].includes(st.step)) break;
          if (st.step === 'ties') { ties = rnd() < 0.5 ? null : { suspect: pick([null, ...lanes]), tied: lanes.slice(0, 2), untied: lanes.slice(2) }; continue; }
          if (st.step === 'owners') { owners = rnd() < 0.5 ? {} : { 'Made.Red': [pick(lanes)] }; continue; }
          const grp = st.group || [];
          const isRed = grp.some((x) => bad.includes(x));
          results.push({ kind: st.step, group: grp, status: isRed ? 'red' : 'pass', failures: isRed ? ['Made.Red'] : [], byName: Boolean(st.byName), ...(st.check ? { check: true } : {}), ...(st.suspect ? { suspect: st.suspect } : {}), ...(st.prefix ? { n: st.prefix.length } : {}) });
        }
        lines.push(recOf(SH.shadowFlush(sroot, `off-${c}`, { track: 'gen' })));
      }
      const digest = crypto.createHash('sha1').update(lines.join('\n')).digest('hex');
      const TODAY_S2 = ['{"track":"unity","compared":10,"matched":10,"mismatched":0,"skipped":0,"mismatches":[],"notCompared":[]}'];
      const TODAY_S5 = 'aed888f0fa2072a8501f89bc5286734f87a2ed59';
      await guard('3.42 (g-off) STUDIO_GUILTY_LANE unset: the shadow\'s line for qa/selftest-340s.mjs\'s engine train (s2) and the digest of its generated rounds (s5, 40 trains) are those of 3.4.1, field for field (clock, train id and ms aside)', () => [
        JSON.stringify(sh) === JSON.stringify(TODAY_S2) && digest === TODAY_S5 && back(a).join() === 'T-B', J({ sh, digest, lines: lines.slice(0, 3), a: brief(a, []) })]);
    }

    // ---- g3: the other U-3 switches reach the engine step only as data the core gets ----
    {
      const seen = [];
      const rec = { engineNext: (x) => { seen.push(x); return Q.engineNext(x); } };
      const one = (id, args) => { const st = nextStep(args); SH.engineShadow(id, args, st, rec); const r = SH.shadowFlush(sroot, id, { track: 'g3' }); return { st, r, x: seen[seen.length - 1] }; };
      const ok = (o) => o.r?.compared === 1 && o.r.matched === 1 && o.r.skipped === 0 && !o.r.failed && Boolean(o.x);
      const srt = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
      const L = ['A', 'B', 'C', 'D', 'E', 'F'];
      const redRun = (r, failures = ['Game.T.First']) => ({ kind: 'land', group: L.slice(0, 3), status: 'red', failures, byName: false, compileOnly: false, r });
      const noR = (a) => ({ ...a, results: a.results.map(({ r: _r, ...x }) => x) });
      const same = (a) => { const b = noR(a); const st = nextStep(a); const st2 = nextStep(b); const ix = (x, R) => ({ ...x, ...(x.red ? { red: R.indexOf(x.red) } : {}) }); return srt(ix(st, a.results)) === srt(ix(st2, b.results)); };
      // Each case once without and once with STUDIO_GUILTY_LANE (the owner turns them on together).
      const cases = {
        STUDIO_EARLY_RED: (gl) => { const a = { lanes: L.slice(0, 3), results: [redRun({ status: 'red', failures: ['Game.T.First'], early: { test: 'Game.T.First', minute: 2, fails: 1 } })], owners: {}, ownTestsRed: 'hold', byNameOk: true, ...gl }; const o = one(`g3-early-${Boolean(gl.guilty)}`, a); return ok(o) && same(a) && !('r' in o.x.results[0]) && o.x.results[0].failures.join() === 'Game.T.First' && o.x.guilty === gl.guilty; },
        STUDIO_RIG_LIVE: (gl) => { const a = { lanes: L, results: [{ ...redRun(null, ['Game.T.Red']), group: L }], ties: { suspect: null, tied: [], untied: L }, byNameOk: true, pair: true, ...gl }; const o = one(`g3-rig-${Boolean(gl.guilty)}`, a); return ok(o) && o.st.step === 'bisect' && Boolean(o.st.also) && o.x.pair === true && !nextStep({ ...a, pair: false }).also; },
        STUDIO_PLAY_MAP_FILL: (gl) => { const a = { lanes: L.slice(0, 3), results: [redRun({ status: 'red', full: true, play: { mode: 'full' }, playPaths: ['src/x.cs'] })], owners: {}, ownTestsRed: 'hold', byNameOk: true, ...gl }; const o = one(`g3-map-${Boolean(gl.guilty)}`, a); return ok(o) && same(a) && !('r' in o.x.results[0]); },
        STUDIO_FULL_RED_LANES: (gl) => { const a = { lanes: L.slice(0, 3), results: [redRun({ status: 'red' }, ['Game.T.Kept'])], flaky: (n) => n === 'Game.T.Kept', knownRed: true, targetRed: [], byNameOk: true, ...gl }; const o = one(`g3-full-${Boolean(gl.guilty)}`, a); return ok(o) && o.x.knownRed === true && o.x.flaky.join() === 'Game.T.Kept' && o.x.results[0].failures.join() === 'Game.T.Kept'; },
      };
      const src = nextStep.toString();
      const got = Object.fromEntries(Object.entries(cases).map(([k, f]) => [k, [f({}), f({ guilty: true })]]));
      await guard('3.42 (g3) the other U-3 switches, each once with STUDIO_GUILTY_LANE off and on: the data they change before an engine step (a red cut at its first failure, pair from the live slots, the Play Mode run\'s fields, the known-red allowance) is in what the core gets, and the core agrees; nextStep never reads a result\'s `r` (where the run\'s own fields stay, cut from the core\'s copy) (fails before with the guilty switch on: not compared)', () => [
        Object.values(got).every((x) => x[0] && x[1]) && !/\.r\b/.test(src), J({ got, readsR: /\.r\b/.test(src) })]);
    }

    // ---- g4: the coverage text ----
    {
      const doc = fs.readFileSync(path.join(dir, 'docs', 'WORK-ORGANIZATION.md'), 'utf8');
      const sec = (doc.split('### The queue core in shadow')[1] || '').split('\n## ')[0];
      const shadowSrc = fs.readFileSync(path.join(dir, 'harness', 'train-shadow.mjs'), 'utf8');
      const want = [/owner-alone/, /repeat/, /combination/, /STUDIO_GUILTY_LANE/, /STUDIO_EARLY_RED/, /STUDIO_RIG_LIVE/, /STUDIO_PLAY_MAP_FILL/, /STUDIO_FULL_RED_LANES/, /complete (land )?run/];
      await guard('3.42 (g4) docs/WORK-ORGANIZATION.md\'s shadow section names the guilty-lane steps as compared, says what each other U-3 switch changes for the core, and that a by-name step the train turns into a complete run afterwards is outside the comparison; harness/train-shadow.mjs no longer says the core does not know STUDIO_GUILTY_LANE (fails before: none of it)', () => [
        want.every((re) => re.test(sec)) && !/the core does not know it/.test(shadowSrc), J({ missing: want.filter((re) => !re.test(sec)).map(String), skipLine: /the core does not know it/.test(shadowSrc) })]);
    }

    // ---- g-i2: the core imports nothing that touches git, files, processes, the clock or the environment ----
    {
      const reach = new Map();
      const walk = (rel) => {
        if (reach.has(rel)) return;
        const text = fs.readFileSync(path.join(dir, rel), 'utf8');
        const specs = [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"`]?([^'"`)]*)/g)].map((x) => x[1] || x[2] || x[3]);
        reach.set(rel, { specs, impure: (text.match(/\bprocess\.|\bDate\.now\b|\bnew Date\b|\bperformance\.|\bMath\.random\b|\brequire\(|\bimport\s*\(/g) || []) });
        for (const s of specs) if (s.startsWith('.')) walk(path.posix.join(path.posix.dirname(rel), s));
      };
      walk('harness/queue-core.mjs');
      const outside = [...reach.values()].flatMap((x) => x.specs.filter((s) => !s.startsWith('.')));
      const impure = [...reach.entries()].filter(([, x]) => x.impure.length).map(([f, x]) => `${f}: ${x.impure.join(', ')}`);
      await guard('3.42 (g-i2) the queue core stays pure: every module harness/queue-core.mjs reaches (imports followed to the end) is harness/ code with no node: or package import, no process, clock, random or dynamic import (fails before: harness/engine-steps.mjs took PLAY_FILTER_SAFE from harness/engine-rules.mjs, which reaches node:fs, node:child_process and the event log)', () => [
        reach.size >= 2 && !outside.length && !impure.length, J({ files: [...reach.keys()], outside, impure })]);
    }
  } catch (e) { report?.('3.42 (g) the unit crashed', false, String(e?.stack || e).slice(0, 1500)); } finally {
    if (prevEv === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = prevEv;
  }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
