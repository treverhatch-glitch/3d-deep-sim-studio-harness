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
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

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
  // The rules tests' stand-in: logs the filter it ran; a filter named in <ctl>-sleep sleeps that many seconds first.
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs';
const [ctl, filter = 'ALL'] = process.argv.slice(2);
let sl = {}; try { sl = JSON.parse(fs.readFileSync(ctl + '-sleep', 'utf8')); } catch {}
if (sl[filter]) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sl[filter] * 1000);
fs.appendFileSync(ctl + '-rules.jsonl', JSON.stringify({ filter, at: Date.now() }) + '\\n');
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
