/**
 * qa/selftest-300a.mjs — 3.00 (a): a shard is run again only when a file it reads changed. One rule says what moves a
 * shard's key (rules.focus.ignore with rules.shards.ignore, rules.shards.looseRestOnly, rules.shards.reads); a shard that
 * runs again says which files moved it; the check ahead is waited for only for a shard whose key is the same; the check
 * of a land group's tree keeps by reads; a shard past twice its usual time raises one alarm. Scaffolding as
 * qa/selftest-299a.mjs: a studio copy, a made-up engine repo, a stand-in for the rules tests that logs each filter it runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, writeIn as write } from './kit.mjs';

export async function selftest300A({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300a-${process.pid}`);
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
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300a-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `300a-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-300a.jsonl');
  const envOf = () => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S });
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-300a-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const events = (re) => { try { return fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => re.test(e.type || '')); } catch { return []; } };
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  // The engine repo: Sim/<system> (one mapped shard each), Game/Rules (loose: no shard takes it), Art/View (rules.focus.ignore),
  // Gen (generated files only the whole-tree shards read). Shards: Cat=Smoke, Cat=Fees, Cat=Move, Rest.
  let rn = 0;
  const engineRepo = () => {
    const R = path.join(T, `repo-${++rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Game/Rules/Core.cs': 'class Core { }\n', 'Art/View/V.txt': 'v\n', 'Gen/Data.txt': 'd\n' })) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    return R;
  };
  const commit = (R, files) => { for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'change'); return g(R, 'rev-parse', 'HEAD').stdout.trim(); };
  // The rules tests' stand-in: logs the filter it ran (and who ran it); a filter named in STUB_SLEEP sleeps that many seconds first.
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs';
const [ctl, filter = 'ALL'] = process.argv.slice(2);
let sl = {}; try { sl = JSON.parse(process.env.STUB_SLEEP || '{}'); } catch {}
if (sl[filter]) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sl[filter] * 1000);
fs.appendFileSync(ctl + '-rules.jsonl', JSON.stringify({ filter, at: Date.now(), by: process.env.STUB_BY || 'train' }) + '\\n');
console.log('  Passed Game.Rules.Tests.Works [1 ms]');
`);
  const rulesOf = (ctl, shards = {}, focus = {}) => ({
    test: `node "${fwd(rulesStub)}" "${fwd(ctl)}" ALL`,
    focus: { test: `node "${fwd(rulesStub)}" "${fwd(ctl)}" "{filter}"`, map: [{ match: '^Sim/(Move|Fees)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', ignore: ['^Art/'], fullEveryHours: 0, ...focus },
    shards: { keep: 'reads', rest: 'Rest', ...shards },
  });
  const setRules = (R, rules) => setEngines({ unity: { land: 'node -e 0 {branch}', target: 'port/main', cwd: fwd(R), timeoutMin: 5, rules } });
  // One sharded full run on each commit in turn: { runs: [[filter, ...] per commit], logs, bad (config errors) }.
  const SHARDS = (R, shas) => `import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
const cfg = rulesConfig('unity', { root: process.cwd(), repo: ${JSON.stringify(R)}, ref: 'port/main' });
const runs = []; const logs = []; const res = [];
for (const sha of ${JSON.stringify(shas)}) { const r = shardsRun({ engine: 'unity', repo: ${JSON.stringify(R)}, sha, cfg, root: process.cwd(), id: 't', log: (m) => logs.push(m) }); res.push({ status: r.status, shards: r.shards }); }
console.log(JSON.stringify({ logs, res, bad: cfg.focusBad || [] }));`;
  // Runs a full run on the start commit, then one on each change: the filters each change ran.
  const ranAfter = (shards, focus, ...changes) => {
    resetState();
    const R = engineRepo();
    const ctl = path.join(T, `ctl-${rn}`);
    setRules(R, rulesOf(ctl, shards, focus));
    const shas = [g(R, 'rev-parse', 'HEAD').stdout.trim(), ...changes.map((c) => commit(R, c))];
    const before = [];
    const r = probe(SHARDS(R, shas.slice(0, 1)));
    before.push(lines(`${ctl}-rules.jsonl`).length);
    const r2 = changes.length ? probe(SHARDS(R, shas.slice(1))) : { logs: [] };
    const all = lines(`${ctl}-rules.jsonl`).map((x) => x.filter);
    return { first: all.slice(0, before[0]), ran: all.slice(before[0]).sort(), logs: r2.logs || [], res: r2.res, bad: r.bad, ctl, R, shas, raw: r._raw || r2._raw };
  };
  const ART = { 'Art/View/V.txt': 'v2\n' };

  try {
    // ================= (a) a change only under rules.focus.ignore =================
    {
      const on = ranAfter({ ignore: true }, {}, ART);
      const off = ranAfter({}, {}, ART);
      await guard('3.00 (a1) with rules.shards.ignore true, a change only under a rules.focus.ignore path (Art/View/V.txt) keeps every shard, the whole-tree ones (Cat=Smoke, Rest) too: no shard runs (fails before this fix: Cat=Smoke and Rest ran, the whole-tree key did not leave rules.focus.ignore out)', () => [
        on.first.length === 4 && on.ran.length === 0 && on.res?.[0]?.shards?.kept === 4, J(on)]);
      await guard('3.00 (a2) without rules.shards.ignore (the default), the same change runs Cat=Smoke and Rest and keeps the mapped shards, as on 2.99: a studio that set no new setting gets no green it would not have had (fails before this fix: it did the same; this pins the default)', () => [
        off.ran.join() === 'Cat=Smoke,Rest', J(off)]);
    }
    // ================= (b) rules.shards.looseRestOnly =================
    {
      const ro = ranAfter({ looseRestOnly: ['^Gen/'] }, {}, { 'Gen/Data.txt': 'd2\n' });
      const none = ranAfter({}, {}, { 'Gen/Data.txt': 'd2\n' });
      const bad = ranAfter({ looseRestOnly: ['^Gen/', '(['] }, {});
      await guard('3.00 (b1) rules.shards.looseRestOnly ["^Gen/"]: a changed loose file it matches keeps the mapped shards (Cat=Fees, Cat=Move) and runs the whole-tree shards (Cat=Smoke, Rest) (fails before this fix: the setting did not exist, every shard ran)', () => [
        ro.ran.join() === 'Cat=Smoke,Rest' && none.ran.join() === 'Cat=Fees,Cat=Move,Cat=Smoke,Rest', J({ ro, none })]);
      await guard('3.00 (b2) a looseRestOnly entry that is not a valid regex refuses the setting as config: rules.focus errors name it ("rules.shards.looseRestOnly is not usable"), shards still run (fails before this fix: the setting did not exist)', () => [
        bad.bad.some((b) => /rules\.shards\.looseRestOnly is not usable: "\(\[" is not a valid regex/.test(b)) && bad.first.length === 4, J(bad)]);
    }
    // ================= (c) a file a mapped shard owns =================
    {
      const c = ranAfter({ ignore: true, looseRestOnly: ['^Gen/'] }, {}, { 'Sim/Fees/Fees.cs': 'class Fees { int y; }\n' });
      await guard('3.00 (c) a changed file under Sim/Fees runs Cat=Fees and the whole-tree shards only; Cat=Move stays kept (fails before this fix: it did the same; with the new settings on this pins that they narrow nothing a shard reads)', () => [
        c.ran.join() === 'Cat=Fees,Cat=Smoke,Rest', J(c)]);
    }
    // ================= (d) why a shard ran again: in the log and in rules show =================
    {
      const d = ranAfter({}, {}, { 'Sim/Fees/Fees.cs': 'class Fees { int y; }\n', 'Sim/Fees/More.cs': 'class More { }\n' });
      commit(d.R, { 'Sim/Move/Move.cs': 'class Move { int q; }\n' });
      const sh = spawnSync(process.execPath, [path.join(S, 'harness', 'engine-rules.mjs'), 'show'], { cwd: S, env: envOf(), encoding: 'utf8', windowsHide: true, timeout: 120000 });
      const show = out(sh);
      await guard('3.00 (d1) the log says why each shard ran again: "rules shard Cat=Fees ran again: 2 file(s) it reads changed since its last green: Sim/Fees/Fees.cs, Sim/Fees/More.cs", the whole-tree ones end "(whole tree)", and one summary line says "4 shards: 1 kept, 3 ran (Cat=Smoke: 2 file(s) changed under Sim/Fees/, Cat=Fees: ..." (fails before this fix: the log said only how many ran)', () => [
        d.logs.some((l) => /rules shard Cat=Fees ran again: 2 file\(s\) it reads changed since its last green: Sim\/Fees\/Fees\.cs, Sim\/Fees\/More\.cs$/.test(l)) && d.logs.some((l) => /rules shard Rest ran again: 2 file\(s\) .*\(whole tree\)$/.test(l)) && d.logs.some((l) => /4 shards: 1 kept, 3 ran \(Cat=Smoke: 2 file\(s\) changed under Sim\/Fees\/, Cat=Fees: /.test(l)) && !d.logs.some((l) => /Cat=Move ran again/.test(l)), J(d.logs.filter((l) => /ran again|shards:/.test(l)))]);
      await guard('3.00 (d2) rules show names, for a shard not kept on the target, the file that moved its key: "shard Cat=Move: no kept green on port/main: it would run again: 1 file(s) it reads changed since its last green: Sim/Move/Move.cs" (fails before this fix: it said only "no kept green")', () => [
        /shard Cat=Move: no kept green on port\/main: it would run again: 1 file\(s\) it reads changed since its last green: Sim\/Move\/Move\.cs;/.test(show) && /shard Cat=Fees: kept green on port\/main/.test(show), show.slice(-2500)]);
    }
    // ================= (e, f, g) the check ahead is waited for only for a shard whose key is the same =================
    // The check ahead (a detached child, as rules-ahead.mjs starts one) runs Cat=Smoke on its tree B (A + a Sim/Move change)
    // for 5 s; this train checks C (B + a Game/Rules change). Its record says it was kept, keyed by reads, running Cat=Smoke.
    const AHEAD = (R, shas) => `import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
import { rulesConfig, shardsRun, rulesCacheKeys } from ${u('harness/engine-rules.mjs')};
import { aheadFor } from ${u('harness/rules-ahead.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)}; const [A, B, C] = ${JSON.stringify(shas)};
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
shardsRun({ engine: 'unity', repo, sha: A, cfg, root, id: 't0' });
const before = rulesCacheKeys(root, 'unity');
const kid = path.join(root, '.ahead-kid.mjs');
fs.writeFileSync(kid, "import { rulesConfig, shardsRun } from " + JSON.stringify(${u('harness/engine-rules.mjs')}) + "; const cfg = rulesConfig('unity', { root: process.cwd(), repo: " + JSON.stringify(repo) + ", ref: 'port/main' }); shardsRun({ engine: 'unity', repo: " + JSON.stringify(repo) + ", sha: " + JSON.stringify(B) + ", cfg, only: ['Cat=Smoke'], root: process.cwd(), id: 'T0-ahead' });");
const c = spawn(process.execPath, [kid], { cwd: root, env: { ...process.env, STUB_SLEEP: JSON.stringify({ 'Cat=Smoke': 5 }), STUB_BY: 'ahead' }, detached: true, stdio: 'ignore', windowsHide: true });
c.unref();
const E = path.join(root, '.studio', 'engine'); fs.mkdirSync(E, { recursive: true });
const put = (k, v) => fs.writeFileSync(path.join(E, 'unity-rules-ahead' + k + '.json'), JSON.stringify(v));
put('', { train: 'T0', pid: c.pid, tasks: ['T-9'], heads: [], head: A, next: B, reads: true, key: 'its-own', baseKey: 'x', at: new Date().toISOString(), told: 0, verdict: 'kept', toldDone: true });
put('-out', { state: 'running', running: 'Cat=Smoke', lines: [], before, limitMs: 600000 });
put('-job', { repo, from: [], extraFrom: [], lanes: [] });
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
const logs = []; const t0 = Date.now();
const aw = await aheadFor(root, 'unity', { train: 'T1', key: () => 'mine', tree: { repo, cfg, from: [], extraFrom: [], head: () => C }, log: (m) => logs.push(m) });
const aheadMs = Date.now() - t0;
const r = shardsRun({ engine: 'unity', repo, sha: C, cfg, root, id: 'T1', log: (m) => logs.push(m), ...(aw?.admit ? { admit: aw.admit, later: aw.later } : {}) });
const st = aw?.settle ? await aw.settle() : aw;
await new Promise((res) => setTimeout(res, Math.max(0, t0 + 6500 - Date.now())));
let alive = true; try { process.kill(c.pid, 0); } catch { alive = false; }
if (alive) { try { process.kill(-c.pid, 'SIGKILL'); } catch { try { process.kill(c.pid); } catch {} } }
console.log(JSON.stringify({ logs, aheadMs, status: r.status, shards: r.shards, lent: st?.shards, alive, last: JSON.parse(fs.readFileSync(path.join(E, 'unity-ahead-last.json'), 'utf8')) }));`;
    const aheadCase = (shards) => {
      resetState();
      const R = engineRepo();
      const ctl = path.join(T, `ctl-${rn}`);
      setRules(R, rulesOf(ctl, shards));
      const A = g(R, 'rev-parse', 'HEAD').stdout.trim();
      const B = commit(R, { 'Sim/Move/Move.cs': 'class Move { int b; }\n' });
      const C = commit(R, { 'Game/Rules/Core.cs': 'class Core { int c; }\n' });
      const r = probe(AHEAD(R, [A, B, C]));
      return { ...r, runs: lines(`${ctl}-rules.jsonl`).slice(4) };
    };
    {
      const e = aheadCase({ reads: { smoke: ['^Sim/'] } });
      const sm = e.runs?.filter((x) => x.filter === 'Cat=Smoke') || [];
      const mine = e.runs?.filter((x) => x.by === 'train') || [];
      await guard('3.00 (e) the check ahead runs Cat=Smoke, whose key is the same in this train\'s tree (it reads Sim only): the train waits for that shard only ("waits for Cat=Smoke only"), runs Cat=Fees, Cat=Move and Rest before the check ahead\'s Cat=Smoke ends, and does not run Cat=Smoke itself (fails before this fix: the train waited for the whole check ahead, then ran its own shards after it)', () => [
        e.status === 'pass' && e.logs?.some((l) => /runs shard Cat=Smoke, whose key is the same in this train's tree: this train runs its other shards now and waits for Cat=Smoke only/.test(l)) && sm.length === 1 && sm[0].by === 'ahead' && mine.map((x) => x.filter).sort().join() === 'Cat=Fees,Cat=Move,Rest' && mine.every((x) => x.at < sm[0].at) && e.aheadMs < 2500, J(e)]);
      await guard('3.00 (g) the count of lent shards is the real overlap: "1 shard green(s) of it went to train T1", and rules show\'s last outcome holds 1 (fails before this fix: it counted every green the check ahead added, whatever this train\'s tree)', () => [
        e.lent === 1 && e.logs?.some((l) => /1 shard green\(s\) of it went to train T1/.test(l)) && e.last?.lent?.shards === 1 && e.last?.outcome === 'lent', J(e)]);
      const f = aheadCase({});
      const fm = f.runs?.filter((x) => x.by === 'train') || [];
      await guard('3.00 (f) no shard key the same (Cat=Smoke reads the whole tree, which differs): no wait, the check ahead is ended at once and its line says why ("was ended at once: its running shard Cat=Smoke reads files this train\'s tree changes"), and the train runs its 4 shards (fails before this fix: the train waited for the check ahead to finish, then ran Cat=Smoke again)', () => [
        f.status === 'pass' && f.aheadMs < 4000 && f.logs?.some((l) => /was ended at once: its running shard Cat=Smoke reads files this train's tree changes/.test(l)) && fm.length === 4 && !f.runs.some((x) => x.by === 'ahead') && f.lent === 0, J(f)]);
    }
    // ================= (h) the check of a land group after a dropped view-only lane, fullEveryHours 0 =================
    // As 299a (a1): T-2 changes only Art/View (rules.focus.ignore) and its land run is red; T-1 lands without it.
    {
      resetState();
      const R = engineRepo();
      const GW = path.join(T, `gate-${rn}`);
      g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
      const heads = {};
      for (const [br, files] of Object.entries({ 'port/a': { 'Game/Rules/Bank.cs': 'class Bank { }\n' }, 'port/v': { 'Art/View/V.txt': 'v2\n', 'Art/View/ViewTests.cs': '// LANDRED\n' } })) {
        g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev');
      }
      const landStub = path.join(T, 'land-stub.mjs');
      fs.writeFileSync(landStub, `import { spawnSync } from 'node:child_process';
const [gw, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
for (const s of srcs) git('merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s);
const red = git('grep', '-l', 'LANDRED', 'HEAD').stdout.trim();
if (red) git('reset', '-q', '--hard', before);
process.exit(red ? 1 : 0);
`);
      const ctl = path.join(T, 'ctl-h');
      setEngines({ unity: { land: `node "${fwd(landStub)}" "${fwd(GW)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, batchMax: 8, rules: rulesOf(ctl, { ignore: true }) } });
      queueUnityOf(S)({ heads }, [['T-1', 'port/a'], ['T-2', 'port/v']]);
      const r1 = probe(`import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const logs = [];
const deps = { board: () => ({ inProgress: [], backlog: [], done: [] }), handBack: () => {}, markRunning: async () => {} };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps });
console.log(JSON.stringify({ landed: r.landed, logs: logs.filter((l) => /rules|shard/.test(l)) }));`);
      const rr = lines(`${ctl}-rules.jsonl`).map((x) => x.filter);
      const again = r1.logs?.find((l) => /checked again on its tree/.test(l)) || '';
      await guard('3.00 (h) a red view-only lane (Art/View, under rules.focus.ignore, with rules.shards.ignore) is dropped with fullEveryHours 0: the check of the land group\'s tree keeps all 4 shards ("4 of 4 shards kept, 0 re-run"), the whole-tree ones too, and runs no shard (fails before this fix: Cat=Smoke and Rest ran again: the whole-tree key held the view files)', () => [
        r1.landed?.join() === 'T-1' && /4 of 4 shards kept, 0 re-run/.test(again) && rr.length === 4, J({ r1, rr })]);
      g(R, 'worktree', 'prune');
    }
    // ================= (i) a shard past twice its usual time raises one alarm =================
    {
      resetState();
      const R = engineRepo();
      const ctl = path.join(T, 'ctl-i');
      setRules(R, rulesOf(ctl));
      const A = g(R, 'rev-parse', 'HEAD').stdout.trim();
      const B = commit(R, { 'Sim/Move/Move.cs': 'class Move { int i; }\n' });
      const r = probe(`import fs from 'node:fs'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process';
import { rulesConfig, shardsRun } from ${u('harness/engine-rules.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)};
const evs = () => { try { return fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'engine.rules.slow'); } catch { return []; } };
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
shardsRun({ engine: 'unity', repo, sha: ${JSON.stringify(A)}, cfg, root, id: 'i1', env: { ...process.env, STUB_SLEEP: JSON.stringify({ 'Cat=Smoke': 2 }) } });
const first = evs().length;
const kid = path.join(root, '.slow-kid.mjs');
fs.writeFileSync(kid, "import { rulesConfig, shardsRun } from " + JSON.stringify(${u('harness/engine-rules.mjs')}) + "; const cfg = rulesConfig('unity', { root: process.cwd(), repo: " + JSON.stringify(repo) + ", ref: 'port/main' }); shardsRun({ engine: 'unity', repo: " + JSON.stringify(repo) + ", sha: " + JSON.stringify(${JSON.stringify(B)}) + ", cfg, root: process.cwd(), id: 'i2' });");
const c = spawn(process.execPath, [kid], { cwd: root, env: { ...process.env, STUB_SLEEP: JSON.stringify({ 'Cat=Smoke': 8 }) }, stdio: 'ignore', windowsHide: true });
const ended = new Promise((res) => c.on('exit', res));
let show = ''; let status = '';
for (const t0 = Date.now(); Date.now() - t0 < 20000 && !evs().length;) await new Promise((res) => setTimeout(res, 200));
if (evs().length) { show = String(spawnSync(process.execPath, [path.join(root, 'harness', 'engine-rules.mjs'), 'show'], { cwd: root, env: process.env, encoding: 'utf8', windowsHide: true }).stdout); status = String(spawnSync(process.execPath, [path.join(root, 'harness', 'unity-train.mjs'), 'status'], { cwd: root, env: process.env, encoding: 'utf8', windowsHide: true }).stdout); }
await ended;
await new Promise((res) => setTimeout(res, 500));
const after = String(spawnSync(process.execPath, [path.join(root, 'harness', 'engine-rules.mjs'), 'show'], { cwd: root, env: process.env, encoding: 'utf8', windowsHide: true }).stdout);
console.log(JSON.stringify({ first, events: evs(), show: show.split('\\n').filter((l) => /slow/.test(l)), status: status.split('\\n').filter((l) => /slow/.test(l)), after: after.split('\\n').filter((l) => /running slow/.test(l)) }));`);
      await guard('3.00 (i1) Cat=Smoke (usual 2 s on record) runs 8 s: one engine.rules.slow event, "Cat=Smoke has run ... min, ... times its usual ...", and the same line in rules show and train status while it runs; none once it ended (fails before this fix: no alarm; a slow shard was seen only when the check ended)', () => [
        r.events?.length === 1 && /Cat=Smoke has run [0-9.]+ min, 2(\.[0-9])? times its usual 0\.03/.test(r.events[0].msg) && r.show?.some((l) => /running slow: Cat=Smoke has run/.test(l)) && r.status?.some((l) => /Rules check running slow: Cat=Smoke has run/.test(l)) && !r.after?.length, J(r)]);
      await guard('3.00 (i2) the first run of a shard, with no time on record, raises no alarm however long it runs (fails before this fix: there was no alarm at all; this pins "none without a record")', () => [
        r.first === 0, J(r)]);
    }
    // ================= (j) what must not happen =================
    {
      const loose = ranAfter({ ignore: true, looseRestOnly: ['^Gen/'] }, {}, { 'Game/Rules/Core.cs': 'class Core { int z; }\n' });
      const reads = ranAfter({ ignore: true, reads: { smoke: ['^Sim/'] } }, {}, { 'Game/Rules/Core.cs': 'class Core { int z; }\n' }, { 'Sim/Move/Move.cs': 'class Move { int z; }\n' });
      const plain = ranAfter({}, { ignore: undefined }, ART);
      await guard('3.00 (j1) a changed file every shard reads (Game/Rules, loose, not ignored, not rest-only) runs every shard with all the new settings on (fails before this fix: it did too; this pins that no setting leaves a shard kept over a file it reads)', () => [
        loose.ran.join() === 'Cat=Fees,Cat=Move,Cat=Smoke,Rest', J(loose)]);
      await guard('3.00 (j2) rules.shards.reads { smoke: ["^Sim/"] }: a Game/Rules change keeps Cat=Smoke (it reads only Sim), a Sim/Move change runs it again (fails before this fix: the setting did not exist; Cat=Smoke ran on every change)', () => [
        reads.ran.join() === 'Cat=Fees,Cat=Move,Cat=Move,Cat=Smoke,Rest,Rest', J(reads)]);
      await guard('3.00 (j3) a studio with no rules.focus.ignore and no new setting: an Art change runs every shard, as on 2.99 (fails before this fix: the same; this pins the default)', () => [
        plain.ran.join() === 'Cat=Fees,Cat=Move,Cat=Smoke,Rest', J(plain)]);
    }
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
