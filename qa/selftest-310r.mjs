/**
 * qa/selftest-310r.mjs — 3.10 (r): a focus rules check keeps and reuses shard greens. With rules.shards.keep "reads" each
 * part of a focus check is keyed as its shard is (the key shardsRun uses), so a view-only batch with rules.shards.ignore
 * runs no test, the check ahead's greens answer the next train on either road (split parts or one joined command), and the
 * re-check of a land group (a dropped lane, a land part) reuses what it can. Every check has its rules.shards.ignore false
 * control. Scaffolding as qa/selftest-300a.mjs: a studio copy, a made-up engine repo, a stand-in that logs each filter run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, writeIn as write } from './kit.mjs';

export async function selftest310R({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310r-${process.pid}`);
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
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-310r-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `310r-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-310r.jsonl');
  const envOf = () => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S });
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-310r-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 400000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.writeFileSync(evFile, ''); };
  const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const J = (x) => JSON.stringify(x).slice(0, 2800);

  // The engine repo, as 300a: Sim/<system> (mapped shards Cat=Move, Cat=Fees), Game/Rules (loose), Art/View (rules.focus.ignore).
  // Lane branches: lane/fees (Sim/Fees), lane/art (Art/View only).
  let rn = 0;
  const engineRepo = () => {
    const R = path.join(T, `repo-${++rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    for (const [f, t] of Object.entries({ 'Sim/Move/Move.cs': 'class Move { }\n', 'Sim/Fees/Fees.cs': 'class Fees { }\n', 'Game/Rules/Core.cs': 'class Core { }\n', 'Art/View/V.txt': 'v\n', 'Gen/Data.txt': 'd\n' })) write(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    const heads = {};
    for (const [br, files] of Object.entries({ 'lane/fees': { 'Sim/Fees/Fees.cs': 'class Fees { int f; }\n' }, 'lane/art': { 'Art/View/V.txt': 'v2\n' } })) {
      g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', br).stdout.trim();
    }
    g(R, 'checkout', '-q', 'port/main');
    return { R, heads };
  };
  const rulesStub = path.join(T, 'rules-stub.mjs');
  fs.writeFileSync(rulesStub, `import fs from 'node:fs';
const [ctl, filter = 'ALL'] = process.argv.slice(2);
for (const f of filter.split('|')) fs.appendFileSync(ctl + '-rules.jsonl', JSON.stringify({ filter: f, joined: filter.includes('|'), at: Date.now() }) + '\\n');
console.log('  Passed Game.Rules.Tests.Works [1 ms]');
`);
  // fullEveryHours 24: the train's check (owe) is a focus check, not a full one.
  const rulesOf = (ctl, shards = {}, focus = {}) => ({
    test: `node "${fwd(rulesStub)}" "${fwd(ctl)}" ALL`,
    focus: { test: `node "${fwd(rulesStub)}" "${fwd(ctl)}" "{filter}"`, map: [{ match: '^Sim/(Move|Fees)/', filter: 'Cat=$1' }], smoke: 'Cat=Smoke', ignore: ['^Art/'], fullEveryHours: 24, ...focus },
    shards: { keep: 'reads', rest: 'Rest', ...shards },
  });
  // Steps in one process: { warm } a full sharded run on the target; { gate: [branch, ...], ahead?, tip? } the train's rules
  // check (or a check ahead); { plan: [branch, ...] } rulesPlan. Each step's filters run (from the stand-in's log) and logs.
  const STEPS = (R, heads, steps) => `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { rulesConfig, rulesGate, shardsRun, rulesPlan } from ${u('harness/engine-rules.mjs')};
import { chainOnTarget } from ${u('harness/unity-train.mjs')};
const root = process.cwd(); const repo = ${JSON.stringify(R)}; const heads = ${JSON.stringify(heads)};
const cfg = rulesConfig('unity', { root, repo, ref: 'port/main' });
const ctl = process.env.CTL + '-rules.jsonl';
const n = () => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).length; } catch { return 0; } };
const ranSince = (k) => { try { return fs.readFileSync(ctl, 'utf8').trim().split('\\n').filter(Boolean).slice(k).map((l) => JSON.parse(l)); } catch { return []; } };
const tip = String(spawnSync('git', ['rev-parse', 'port/main'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
const out = [];
for (const s of ${JSON.stringify(steps)}) {
  const k = n(); const logs = [];
  let r = null;
  if (s.warm) r = shardsRun({ engine: 'unity', repo, sha: tip, cfg, root, id: 'warm', log: (m) => logs.push(m) });
  else if (s.gate) { const id = s.ahead ? 'T0-ahead' : 'T1'; r = rulesGate({ engine: 'unity', repo, tip, lanes: s.gate.map((b) => ({ task: b, branch: b, head: heads[b] })), cfg, owe: true, root, id, batchOnly: Boolean(s.ahead), log: (m) => logs.push(m), chain: (t, ls) => chainOnTarget(repo, t, ls, id, 'unity') }); }
  else if (s.plan) r = await rulesPlan(root, { engine: 'unity', lanes: s.plan.map((b) => ({ task: b, branch: b, head: heads[b] })) });
  out.push({ ran: ranSince(k).map((x) => x.filter).sort(), joined: ranSince(k).some((x) => x.joined), logs: logs.filter((l) => /kept|no rules test|run:|split|shard/.test(l)), green: Boolean(r?.green), ahead: r?.ahead, why: r?.why, mode: r?.mode, plan: s.plan ? { perPart: r.perPart, parts: r.parts, minutes: r.minutes } : undefined });
}
console.log(JSON.stringify({ steps: out }));`;
  const run = (shards, focus, steps, between = null) => {
    resetState();
    const { R, heads } = engineRepo();
    const ctl = path.join(T, `ctl-${rn}`);
    setEngines({ unity: { land: 'node -e 0 {branch}', target: 'port/main', cwd: fwd(R), timeoutMin: 5, rules: rulesOf(ctl, shards, focus) } });
    const p = (st) => { base.CTL = ctl; const r = probe(STEPS(R, heads, st)); delete base.CTL; return r; };
    const ra = p(steps); const a = ra.steps || ra;
    if (!between) return a;
    between(R);
    const rb = p(between.steps); const b = rb.steps || rb;
    return Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : { a, b };
  };

  try {
    // ================= (r1) A: a batch that changes only rules.focus.ignore files =================
    {
      const on = run({ ignore: true }, {}, [{ warm: true }, { gate: ['lane/art'] }]);
      const off = run({}, {}, [{ warm: true }, { gate: ['lane/art'] }]);
      await guard('3.10 (r1) a focus check of a batch that changes only rules.focus.ignore files (Art/View), with rules.shards.ignore true and a kept Cat=Smoke green whose reads did not change, runs no rules test, says "every shard of this focus check has a kept green (Cat=Smoke): no rules test runs" and is green; with rules.shards.ignore false it runs Cat=Smoke as before (fails before this fix: Cat=Smoke ran with ignore true too: the focus road keyed it by the whole tree and never read the shard greens)', () => [
        Array.isArray(on) && on[0].ran.length === 4 && on[1].ran.length === 0 && on[1].green && on[1].logs.some((l) => /every shard of this focus check has a kept green \(Cat=Smoke\): no rules test runs/.test(l))
        && Array.isArray(off) && off[1].ran.join() === 'Cat=Smoke' && off[1].green, J({ on, off })]);
    }
    // ================= (r2) B: the check ahead's greens answer the train, split parts or one joined command =================
    // The check ahead runs lane/fees alone (Cat=Fees, Cat=Smoke); the train checks lane/fees + lane/art (another tree).
    for (const split of [true, false]) {
      const steps = [{ warm: true }, { gate: ['lane/fees'], ahead: true }, { gate: ['lane/fees', 'lane/art'] }];
      const on = run({ ignore: true }, { split }, steps);
      const off = run({}, { split }, steps);
      await guard(`3.10 (r2${split ? 'a' : 'b'}) ${split ? 'rules.focus.split true (one command per filter)' : 'one joined focus command (no split)'}: the check ahead of lane/fees runs Cat=Fees and Cat=Smoke; the train's check of lane/fees + lane/art (another tree, the extra lane only under rules.focus.ignore) uses both greens and runs nothing with rules.shards.ignore true; with it false it uses Cat=Fees and runs Cat=Smoke only (fails before this fix: the train ran Cat=Fees and Cat=Smoke again: the focus road kept no shard green and read none, "0 shard green(s) of it went to train")`, () => [
        Array.isArray(on) && on[1].ahead === 'pass' && on[1].ran.join() === 'Cat=Fees,Cat=Smoke' && on[1].joined === !split && on[2].ran.length === 0 && on[2].green
        && Array.isArray(off) && off[1].ran.join() === 'Cat=Fees,Cat=Smoke' && off[2].ran.join() === 'Cat=Smoke' && off[2].green && off[2].logs.some((l) => /rules shard Cat=Fees pass kept for .* a green of what it reads, from another tree/.test(l)), J({ on, off })]);
    }
    // ================= (r3) C: a land group's check again reuses greens of the same key =================
    {
      // A lane dropped from the batch (lane/art): the group lane/fees alone on the same target.
      const steps = [{ warm: true }, { gate: ['lane/fees', 'lane/art'] }, { plan: ['lane/fees'] }, { gate: ['lane/fees'] }];
      const on = run({ ignore: true }, {}, steps);
      const off = run({}, {}, steps);
      await guard('3.10 (r3a) after lane/art (rules.focus.ignore files only) is dropped from a checked batch, the check again of lane/fees alone keeps Cat=Fees and Cat=Smoke and runs nothing with rules.shards.ignore true; with it false Cat=Smoke runs again (it reads Art) and Cat=Fees stays kept (fails before this fix: Cat=Fees and Cat=Smoke ran again in both: the focus check of a new tree reused nothing)', () => [
        Array.isArray(on) && on[1].ran.join() === 'Cat=Fees,Cat=Smoke' && on[3].ran.length === 0 && on[3].green
        && Array.isArray(off) && off[3].ran.join() === 'Cat=Smoke' && off[3].green, J({ on, off })]);
      await guard('3.10 (r3b) rulesPlan of that group, which landParts asks before splitting a batch, estimates it per shard as the check again runs it: every part "kept green" with rules.shards.ignore true, Cat=Smoke "runs" with it false (fails before this fix: one whole-run estimate from the median of past runs, whatever was kept)', () => [
        Array.isArray(on) && on[2].plan?.perPart === true && on[2].plan.parts.every((p) => p.batch === 'kept green') && on[2].plan.minutes === 0
        && Array.isArray(off) && off[2].plan?.perPart === true && off[2].plan.parts.find((p) => p.filter === 'Cat=Smoke')?.batch === 'runs' && off[2].plan.parts.find((p) => p.filter === 'Cat=Fees')?.batch === 'kept green', J({ on, off })]);
      // A land part: lane/fees landed, then lane/art on the moved target: the same tree as the checked batch.
      const land = (R) => { g(R, 'merge', '-q', '--no-ff', '-m', 'land lane/fees', 'lane/fees'); };
      land.steps = [{ gate: ['lane/art'] }];
      const on2 = run({ ignore: true }, {}, [{ warm: true }, { gate: ['lane/fees', 'lane/art'] }], land);
      const off2 = run({}, {}, [{ warm: true }, { gate: ['lane/fees', 'lane/art'] }], land);
      await guard('3.10 (r3c) land part 2 (lane/art on the target lane/fees moved, the same tree as the checked batch) keeps Cat=Smoke and runs nothing, with rules.shards.ignore true and false alike (fails before this fix: Cat=Smoke ran again on the very tree it had passed on, its focus key named the batch\'s filter "Cat=Fees|Cat=Smoke")', () => [
        Array.isArray(on2) && on2[2].ran.length === 0 && on2[2].green && Array.isArray(off2) && off2[2].ran.length === 0 && off2[2].green, J({ on2, off2 })]);
    }
    // ================= (r4) C on the train: the check of a land group after a dropped view-only lane =================
    // As 300a (h), but a focus check: T-1 changes Sim/Fees, T-2 only Art/View and its land run is red; T-1 lands alone.
    for (const ignore of [true, false]) {
      resetState();
      const { R } = engineRepo();
      const GW = path.join(T, `gate-${rn}`);
      g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
      const heads = {};
      for (const [br, files] of Object.entries({ 'port/a': { 'Sim/Fees/Bank.cs': 'class Bank { }\n' }, 'port/v': { 'Art/View/V.txt': 'v2\n', 'Art/View/ViewTests.cs': '// LANDRED\n' } })) {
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
      const ctl = path.join(T, `ctl-r4-${ignore}`);
      setEngines({ unity: { land: `node "${fwd(landStub)}" "${fwd(GW)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, batchMax: 8, landParts: false, rules: rulesOf(ctl, { ignore }) } });
      // A full pass on record (no full run is owed) that reused nothing (the backstop is not due), as in a running studio.
      write(S, '.studio/engine/unity-rules.json', `${JSON.stringify({ trees: {}, runs: [], lastFullAt: new Date().toISOString(), shardsFreshAt: new Date().toISOString() })}\n`);
      queueUnityOf(S)({ heads }, [['T-1', 'port/a'], ['T-2', 'port/v']]);
      const r1 = probe(`import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const logs = [];
const deps = { board: () => ({ inProgress: [], backlog: [], done: [] }), handBack: () => {}, markRunning: async () => {} };
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps });
console.log(JSON.stringify({ landed: r.landed, logs: logs.filter((l) => /checked again|focus run|full run|: rules check:|node .*rules-stub/.test(l)).map((l) => l.replace(/^\\[[^\\]]*\\] [^:]*: /, '').slice(0, 220)) }));`);
      const rr = lines(`${ctl}-rules.jsonl`).map((x) => x.filter);
      const again = r1.logs?.find((l) => /checked again on its tree/.test(l)) || '';
      await guard(`3.10 (r4${ignore ? 'a' : 'b'}) on the train, a red view-only lane (Art/View) is dropped after a focus check of Cat=Fees and Cat=Smoke: the check of T-1's tree ${ignore ? 'keeps both ("2 of 2 parts kept, 0 re-run") and runs no shard, with rules.shards.ignore true' : 'runs Cat=Smoke again and keeps Cat=Fees ("1 of 2 parts kept, 1 re-run"), with rules.shards.ignore false'} (fails before this fix: "0 of 1 parts kept, 1 re-run": Cat=Fees and Cat=Smoke ran again as one focus command)`, () => [
        r1.landed?.join() === 'T-1' && (ignore ? /2 of 2 parts kept, 0 re-run/.test(again) && rr.sort().join() === 'Cat=Fees,Cat=Smoke' : /1 of 2 parts kept, 1 re-run/.test(again) && rr.sort().join() === 'Cat=Fees,Cat=Smoke,Cat=Smoke'), J({ r1, rr })]);
      g(R, 'worktree', 'prune');
    }
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
