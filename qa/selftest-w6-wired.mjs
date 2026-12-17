/**
 * qa/selftest-w6-wired.mjs — the W6 modules are called by the engine train (unit w6-wired). Text checks that
 * harness/unity-train.mjs, harness/train-extra.mjs and harness/supervisor-extra.mjs make each call; module checks of the
 * wiring helpers (harness/train-extra2.mjs) on a made-up git repo; and real trains in a stand-in engine studio (a land
 * stub that lands by merge and records its STUDIO_ENGINE_TUNE): an ignore-only batch runs no rules check and records the
 * debt, the next code batch's check runs in full, a queue with an art-only pair and a code lane boards the pair together.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const H = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const text = (f) => fs.readFileSync(path.join(dir, 'harness', f), 'utf8').replace(/\r\n/g, '\n');

  // ---- W6W-1: the calls are in place ----
  const ut = text('unity-train.mjs');
  const calls = {
    rulesSkip: /withRulesSkip\(deps\.rulesGate \|\| rulesGate\)\(/.test(ut),
    fullSettle: /settledFull\(deps, \{/.test(ut),
    compileKey: /compiledKeyed\(px, \{ tree: cfTree/.test(ut),
    hints: /runHints\(group, play, cfTree \? \{ tree: cfTree, command: cfKey \} : null\)/.test(ut),
    culprit: /ownersWith\(owners, capped, \{ repo, tip, lanes: ls, on: s\.cfg\.instantCulprit !== false \}\)/.test(ut),
    preVerify: /handInVerify\(\{ root, engine, task, br, s, qt, crowded \}/.test(ut),
    shape: /return shapePick\(selectBatch, queued, \{/.test(ut),
    play: (ut.match(/playVia\(s\.folder \|\| repo, \(playSelection\) => playSelection\(\{ changed: (changedPaths|batchPaths)/g) || []).length === 2,
    bench: ut.includes('quarantineTargetRed(') && ut.includes('preLandStep('),
    hintsOf: /costHints\(px, play, built\)/.test(text('train-extra.mjs')),
    tuning: /stage-tuning\.mjs'\)\)\.tuningTick\(\{ now \}\)/.test(text('supervisor-extra.mjs')),
    contract: /row\('run\.playTier'/.test(text('land-contract.mjs')),
  };
  report('W6W-1: unity-train.mjs, train-extra.mjs, supervisor-extra.mjs and land-contract.mjs make every W6 call',
    Object.values(calls).every(Boolean), JSON.stringify(calls));

  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const T = path.join(tmpRoot, `w6w-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  let X;
  try { X = await H('train-extra2.mjs'); } catch (e) { report('W6W-2: train-extra2.mjs loads', false, String(e?.message || e)); return; }

  // ---- W6W-2: the culprit facts ride on the owners, read on first use ----
  {
    const R = path.join(T, 'culprit');
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'main'); write(R, 'base.txt', 'x\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'base');
    const tip = g(R, 'rev-parse', 'HEAD').stdout.trim();
    g(R, 'checkout', '-q', '-b', 'feat/a');
    write(R, 'Code/Foo.cs', 'namespace Game.Economy { public class Foo { } }\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'a');
    const head = g(R, 'rev-parse', 'HEAD').stdout.trim();
    const owners = X.ownersWith({ 'Game.Economy.FooTests.T1': [] }, ['x'], { repo: R, tip, lanes: [{ task: 'A', head }], on: true });
    const off = X.ownersWith({}, [], { repo: R, tip, lanes: [{ task: 'A', head }], on: false });
    const keys = Object.keys(owners);
    await guard('W6W-2: owners carry capped and the lanes\' facts (namespaces, files), not enumerable; instantCulprit false gives {}', () => [
      owners.capped.join() === 'x' && owners.facts.files?.A?.join() === 'Code/Foo.cs' && owners.facts.namespaces?.A?.join() === 'Game.Economy'
        && keys.join() === 'Game.Economy.FooTests.T1' && JSON.stringify(off.facts) === '{}',
      JSON.stringify({ facts: owners.facts, keys, off: off.facts })]);
  }

  // ---- W6W-3: one compile per tree: the train's record gets its key; the land run is told only when the script echoes ----
  {
    const S = path.join(T, 'compile');
    fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
    g(S, 'init', '-q', '-b', 'main'); write(S, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.1f1\n');
    write(S, 'b.txt', 'b\n'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'v');
    const tree1 = g(S, 'rev-parse', 'HEAD^{tree}').stdout.trim();
    const cfg = { compileReuse: { versionFile: 'ProjectSettings/ProjectVersion.txt' } };
    const px = { root: S, engine: 'unity', repo: S, s: { cfg } };
    X.compiledKeyed(px, { tree: tree1, command: 'land:x', status: 'pass', tasks: ['A'], target: 'tip', by: 'train t1' });
    const recs = () => JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-compiled.json'), 'utf8'));
    const rec = recs().find((r) => r.tree === tree1);
    const before = X.costHints(px, null, { tree: tree1, command: 'land:x' });
    (await H('land-contract.mjs')).recordEcho(S, 'unity', '[land-contract] honours v1: run.skipCompile\n');
    const after = X.costHints(px, null, { tree: tree1, command: 'land:x' });
    const other = X.costHints(px, null, { tree: 'tree2', command: 'land:x' });
    const offH = X.costHints({ ...px, s: { cfg: { ...cfg, compileReuse: false } } }, null, { tree: tree1, command: 'land:x' });
    await guard('W6W-3: a compile-first green is keyed (version, defines); run.skipCompile goes only to an echoing script, same tree, switch on', () => [
      rec?.status === 'pass' && rec.version === 'm_EditorVersion: 6000.0.1f1' && rec.defines === '' && !before.skipCompile && after.skipCompile === true
        && !other.skipCompile && !offH.skipCompile,
      JSON.stringify({ rec, before, after, other, offH })]);
    // With no versionFile the engine version is unknown: no key is written and nothing is skipped.
    write(S, 'c.txt', 'c\n'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'c');
    const tree3 = g(S, 'rev-parse', 'HEAD^{tree}').stdout.trim();
    const bare = { ...px, s: { cfg: {} } };
    X.compiledKeyed(bare, { tree: tree3, command: 'land:x', status: 'pass', tasks: ['A'], target: 'tip', by: 'train t2' });
    const rec3 = recs().find((r) => r.tree === tree3);
    const hint3 = X.costHints(bare, null, { tree: tree3, command: 'land:x' });
    await guard('W6W-3: no compileReuse.versionFile: the record carries no key and run.skipCompile is not sent', () => [
      rec3?.status === 'pass' && !('version' in rec3) && !('defines' in rec3) && !hint3.skipCompile,
      JSON.stringify({ rec3, hint3 })]);
  }

  // ---- W6W-4: play tiers: the selection carries a tier and the hint follows it ----
  {
    const px = { root: T, engine: 'unity', repo: T, s: { cfg: {} } };
    const sel = X.playPick({ changed: ['Shaders/Water.shader'], cfg: {}, dir: T });
    const h = X.costHints(px, sel, null);
    const offSel = X.playPick({ changed: ['Shaders/Water.shader'], cfg: { play: { tiers: false } }, dir: T });
    const offH = X.costHints({ ...px, s: { cfg: { play: { tiers: false } } } }, offSel, null);
    await guard('W6W-4: playPick adds the graphics tier (a shader path is full) and run.playTier carries it; play.tiers false: neither', () => [
      sel.tier === 'full' && h.playTier?.tier === 'full' && offSel.tier === undefined && offH.playTier === undefined,
      JSON.stringify({ sel, h, offSel, offH })]);
  }

  // ---- W6W-5: the hand-in pre-verify: off says nothing, and the crowded files are still said ----
  {
    const r = X.handInVerify({ root: T, engine: 'unity', task: 'A', br: 'feat/a', s: { cfg: { preVerify: false }, target: 'main' }, qt: null,
      crowded: {} }, {});
    const q = X.handInVerify({ root: T, engine: 'unity', task: 'A', br: 'feat/a', s: { cfg: {}, target: 'main' }, qt: { verdict: 'pass' },
      crowded: {} }, {});
    const pv = await H('pre-verify.mjs');
    const spawned = [];
    const fake = (cmd, args, o) => { spawned.push({ args, o }); return { pid: 42, on() {}, unref() {} }; };
    const pid = pv.preVerifyGroupStart(T, 'unity', {}, { run: fake });
    const none = pv.preVerifyGroupStart(T, 'unity', { preVerify: false }, { run: fake });
    await guard('W6W-5: preVerify false or a queueTests door that ran adds nothing; the group start is detached and hidden, off when false', () => [
      r.stop === null && r.say === '' && q.stop === null && q.say === '' && pid === 42 && none === null && spawned.length === 1
        && spawned[0].args.slice(1).join() === `group,unity,${T}` && spawned[0].o.detached && spawned[0].o.windowsHide,
      JSON.stringify({ r, q, spawned })]);
  }

  await trains({ dir, guard, g, T, tmpRoot });
}

/** Real trains in a stand-in engine studio: the rules skip and its debt, and batch shaping. */
async function trains({ dir, guard, g, T, tmpRoot }) {
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off',
    STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100',
    STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1',
    STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-w6w-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `w6w-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) {
    fs.rmSync(path.join(S, x), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-w6w.jsonl');
  const u = fileUrlOf(S);
  const TRAIN = `import fs from 'node:fs';
import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const gates = []; const fulls = [];
const rulesGate = (o) => { gates.push({ full: Boolean(o.full), lanes: o.lanes.map((l) => l.task) });
  return { ran: true, kept: o.lanes.slice(), dropped: [], owned: [], runs: 1, ms: 0, why: 'stand-in', mode: o.full ? 'full' : 'focus', filter: '', ...(o.full ? { status: 'pass' } : {}) }; };
const fullRulesRun = () => { fulls.push(1); return { status: 'error', why: 'stand-in' }; };
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { handBack: () => {}, rulesGate, fullRulesRun } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, gates, fulls: fulls.length }));`;
  const train = () => {
    const f = path.join(S, '.probe-w6w.mjs');
    fs.writeFileSync(f, TRAIN);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S },
      encoding: 'utf8', timeout: 300000 });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const reset = () => {
    for (const x of ['train', 'engine', 'gates', 'tmp', 'locks', 'heavy']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true });
    fs.writeFileSync(evFile, '');
  };
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
let tune = null; try { tune = JSON.parse(process.env.STUDIO_ENGINE_TUNE || 'null'); } catch { tune = null; }
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, run: tune?.run || null, code }) + '\\n'); process.exitCode = code; };
let bad = false;
for (const s of srcs) if (!bad && git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); bad = true; }
if (!bad && process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
done(bad ? 2 : 0);
`);
  let rn = 0;
  const repo = (lanesOf) => {
    const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n');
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
  const rules = { test: 'node -e "process.exit(0)"', focus: { test: 'node -e "process.exit(0)" {filter}', map: [{ match: '^Code/', filter: 'Code' }],
    ignore: ['^Art/'], fullEveryHours: 100000 } };
  const cfgOf = (E, ctl, extra = {}) => ({ land: `node "${fwd(stub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R),
    gateWorktree: fwd(E.GW), timeoutMin: 5, rules, batchMax: 4, landProbe: true, board: false, preVerify: false, ...extra });
  const queue = (E, lanes) => {
    fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true });
    const q = lanes.map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch], at: new Date(Date.now() + i).toISOString() }));
    fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(q));
  };
  const owed = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-rules-owed.json'), 'utf8')); } catch { return null; } };

  // W6W-6: the ignore-only skip through a real train, then the owed full check of the next code batch
  {
    reset();
    const E = repo({ 'feat/a1': { 'Art/a.png': 'a\n' }, 'feat/a2': { 'Art/b.png': 'b\n' }, 'feat/c': { 'Code/x.cs': 'c\n' } });
    const ctl = path.join(T, 'ctl-skip');
    setEngines({ unity: cfgOf(E, ctl) });
    queue(E, [['T-001', 'feat/a1'], ['T-002', 'feat/a2']]);
    const a = train();
    const debt = owed();
    const tier = runsOf(ctl).map((x) => x.run?.playTier?.tier || null);
    queue(E, [['T-003', 'feat/c']]);
    const b = train();
    const after = owed();
    await guard('W6W-6: an ignore-only batch lands with 0 rules checks and owes a full run; it carries run.playTier', () => [
      a.landed?.join() === 'T-001,T-002' && a.gates?.length === 0 && debt?.owe === 'full' && tier.length >= 1 && tier.every(Boolean),
      JSON.stringify({ a, debt, tier, runs: runsOf(ctl) }).slice(0, 2500)]);
    await guard('W6W-6: the next batch with a code path runs its rules check in full and lands; the stand-in full green pays the debt', () => [
      b.landed?.join() === 'T-003' && b.gates?.length === 1 && b.gates[0].full === true && (after === null || after.owe !== 'full'),
      JSON.stringify({ b, after }).slice(0, 2500)]);
  }

  // W6W-7: an art-only pair and a code lane: the pair boards together; batchShape false: plain FIFO
  for (const shape of [true, false]) {
    reset();
    const E = repo({ 'feat/a1': { 'Art/a.png': 'a\n' }, 'feat/c': { 'Code/x.cs': 'c\n' }, 'feat/a2': { 'Art/b.png': 'b\n' } });
    const ctl = path.join(T, `ctl-shape-${shape}`);
    setEngines({ unity: cfgOf(E, ctl, shape ? {} : { batchShape: false }) });
    queue(E, [['T-011', 'feat/a1'], ['T-012', 'feat/c'], ['T-013', 'feat/a2']]);
    const a = train();
    const first = (runsOf(ctl)[0]?.run?.lanes || []).join();
    const want = shape ? 'T-011,T-013' : 'T-011,T-012,T-013';
    await guard(`W6W-7: ${shape ? 'the art-only pair boards together ahead of the code lane' : 'batchShape false: the FIFO batch of all three'}`, () => [
      first === want && (a.landed || []).slice(0, 3 - (shape ? 1 : 0)).join() === want,
      JSON.stringify({ a, runs: runsOf(ctl) }).slice(0, 2500)]);
  }
}
