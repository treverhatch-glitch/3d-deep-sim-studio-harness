/**
 * qa/selftest-341d.mjs — 3.41 (d): the Play Mode map is filled from its gap log; the full run stays mandatory
 * (STUDIO_PLAY_MAP_FILL, on by default since 3.5.0). play-plan --propose fills a map entry's filter from the tests beside the code
 * (a), the test assemblies that reference the folder's assembly (b) and the red Play Mode tests of the gap log's runs (c);
 * play-map --apply writes those entries as a studio proposal; a full run red on a class a landed focus or skip left out
 * is a map miss (event, gap-log line, proposal); an overdue or switched-off full run suspends the selection.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest341D({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s341d-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_PLAY_MAP_FILL: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_ENGINE_TARGET_RED_TASK: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-341d-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `341d-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio-proposals']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setGame = (game) => write(S, 'studio/game.json', `${JSON.stringify(game, null, 2)}\n`);
  setGame({ engines: {} });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-341d.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  const ON = { STUDIO_PLAY_MAP_FILL: '1' };
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-341d-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const cli = (args, env = {}) => { const r = spawnSync(process.execPath, [path.join(S, 'harness', 'unity-train.mjs'), ...args], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 }); return { code: r.status, text: out(r) }; };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); fs.rmSync(path.join(S, 'studio-proposals'), { recursive: true, force: true }); };

  try {
    // ================= the stand-in engine repo with assembly definitions =================
    const A = path.join(T, 'asm-repo');
    fs.mkdirSync(A, { recursive: true });
    g(A, 'init', '-q', '-b', 'port/main');
    const asm = (rel, j) => write(A, rel, `${JSON.stringify(j, null, 2)}\n`);
    const cs = (rel, ns, cls, attr = 'Test') => write(A, rel, `using NUnit.Framework;\nnamespace ${ns}\n{\n    public class ${cls}\n    {\n        [${attr}]\n        public void Works() { Assert.Pass(); }\n    }\n}\n`);
    asm('Assets/Code/Core/Core.asmdef', { name: 'Game.Core' });
    write(A, 'Assets/Code/Core/Core.asmdef.meta', 'fileFormatVersion: 2\nguid: 0a1b2c3d4e5f60718293a4b5c6d7e8f9\n');
    write(A, 'Assets/Code/Core/Core.cs', 'namespace Game.Core { public class Clock {} }\n');
    asm('Assets/Code/Shop/Shop.asmdef', { name: 'Game.Shop', references: ['GUID:0a1b2c3d4e5f60718293a4b5c6d7e8f9'] });
    write(A, 'Assets/Code/Shop/Shop.cs', 'namespace Game.Shop { public class Till {} }\n');
    cs('Assets/Code/Shop/ShopSelfTests.cs', 'Game.Shop', 'ShopSelfTests');
    asm('Assets/Code/Hud/Hud.asmdef', { name: 'Game.Hud' });
    write(A, 'Assets/Code/Hud/Hud.cs', 'namespace Game.Hud { public class Bar {} }\n');
    cs('Assets/Code/Hud/Tests/HudTests.cs', 'Game.Hud.Tests', 'HudTests', 'UnityTest');
    // test assemblies: one references Game.Shop (and so Game.Core), one references Game.Core only, one is Edit Mode only
    asm('Assets/Tests/Shop/ShopTests.asmdef', { name: 'Game.Shop.Tests', references: ['Game.Shop', 'UnityEngine.TestRunner'], defineConstraints: ['UNITY_INCLUDE_TESTS'] });
    cs('Assets/Tests/Shop/BuyTests.cs', 'Game.Shop.Tests', 'BuyTests', 'UnityTest');
    asm('Assets/Tests/Ui/UiTests.asmdef', { name: 'Game.Ui.Tests', references: ['Game.Core'], optionalUnityReferences: ['TestAssemblies'] });
    cs('Assets/Tests/Ui/PanelTests.cs', 'Game.Ui.Tests', 'PanelTests');
    asm('Assets/Tests/Editor/EditTests.asmdef', { name: 'Game.Edit.Tests', references: ['Game.Shop'], includePlatforms: ['Editor'], defineConstraints: ['UNITY_INCLUDE_TESTS'] });
    cs('Assets/Tests/Editor/LedgerEditTests.cs', 'Game.Edit.Tests', 'LedgerEditTests');
    g(A, 'add', '-A'); g(A, 'commit', '-qm', 'start');
    const FOCUS0 = { map: [{ match: '^Assets/Ui/', filter: 'Game.Ui.Tests' }], skip: ['^Docs/'] };
    const asmGame = { engines: { unity: { land: 'node land.mjs {branch}', target: 'port/main', cwd: fwd(A), play: { focus: FOCUS0 }, rules: { test: 'node -e "0"', focus: { test: 'node -e "0" {filter}', map: [{ match: '^Sim/', filter: 'Cat=Sim' }] } } } } };
    resetState();
    setGame(asmGame);
    const gameText = fs.readFileSync(path.join(S, 'studio', 'game.json'), 'utf8');
    const PATHS = 'Assets/Code/Shop/Shop.cs,Assets/Code/Hud/Hud.cs,Assets/Code/Core/Core.cs';
    const propJson = (env) => { const r = cli(['play-plan', '--propose', '--json', '--paths', PATHS], env); try { return JSON.parse(r.text.split('\n').filter((l) => l.startsWith('[')).pop()); } catch { return { _raw: r.text.slice(-1500) }; } };
    const on = cli(['play-plan', '--propose', '--paths', PATHS], ON);
    const onJ = propJson(ON);
    const grp = (j, f) => (Array.isArray(j) ? j.find((x) => x.folder === f) : null);
    const hud = grp(onJ, 'Assets/Code/Hud/'); const shop = grp(onJ, 'Assets/Code/Shop/'); const core = grp(onJ, 'Assets/Code/Core/');
    await guard('3.41 (d1) with STUDIO_PLAY_MAP_FILL a folder with tests beside the code gets a map entry whose filter names them (a), with the evidence line and the one line on what it cannot see (fails before: the filter was a placeholder for a person)', () => [
      on.code === 0 && hud?.kind === 'map' && hud.entry?.filter === 'Game.Hud.Tests.HudTests' && /\(a\) 1 test class\(es\) under the folder: Game\.Hud\.Tests\.HudTests/.test(on.text)
        && /add to engines\.unity\.play\.focus\.map: \{"match":"\^Assets\/Code\/Hud\/","filter":"Game\.Hud\.Tests\.HudTests"\}/.test(on.text) && /compile-time links only/.test(on.text) && !/Hud\/"[^\n]*fill in the filter/.test(on.text),
      JSON.stringify({ on: on.text.slice(-2000), hud })]);
    await guard('3.41 (d2) evidence (b): the folder of an assembly one Play Mode test assembly references (through a GUID and by name) gets that assembly\'s classes and its own, not another test assembly\'s nor an Edit Mode one\'s; a folder every Play Mode test assembly references gets no entry and the "runs everything" line (fails before: placeholders for both)', () => [
      shop?.kind === 'map' && shop.entry?.filter === 'Game.Shop.ShopSelfTests;Game.Shop.Tests.BuyTests' && /\(b\) 1 test class\(es\) from 1 test assembl[a-z()]* that reference Game\.Shop: Game\.Shop\.Tests/.test(on.text)
        && core?.kind === 'all' && !core.entry && /Assets\/Code\/Core\/[^\n]*\n[^\n]*runs everything; to narrow it, split the folder or move tests beside the code/.test(on.text) && !/"match":"\^Assets\/Code\/Core\//.test(on.text),
      JSON.stringify({ shop, core, text: on.text.slice(-2000) })]);
    // (c): a full run in the gap log that changed Hud and was red in Play Mode on a class; an edit-stage red does not count
    fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(path.join(S, '.studio', 'engine', 'unity-play-gaps.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), train: 'tr-c1', paths: ['Assets/Code/Hud/Hud.cs'] })}\n`);
    fs.appendFileSync(evFile, `${JSON.stringify({ type: 'task.train.unity.red', ts: new Date().toISOString(), meta: { train: 'tr-c1', engine: 'unity', stage: 'play', tests: ['Game.Hud.Extra.GlowTests.Glows(1)'] } })}\n${JSON.stringify({ type: 'task.train.unity.red', ts: new Date().toISOString(), meta: { train: 'tr-c1', engine: 'unity', stage: 'edit', tests: ['Game.Hud.Edit.NotPlayTests.X'] } })}\n`);
    const c3 = cli(['play-plan', '--propose', '--paths', PATHS], ON);
    const c3J = propJson(ON);
    await guard('3.41 (d3) evidence (c): a Play Mode class red in a recorded full run (gap log train joined to its task.train.<x>.red event) whose changes took the folder is added to its filter (an edit-stage red is not), and the output says what (c) cannot see (fails before: no evidence (c))', () => [
      grp(c3J, 'Assets/Code/Hud/')?.entry?.filter === 'Game.Hud.Extra.GlowTests;Game.Hud.Tests.HudTests' && /\(c\) 1 class\(es\) red in Play Mode in 1 recorded full run\(s\) that changed the folder: Game\.Hud\.Extra\.GlowTests/.test(c3.text)
        && !/NotPlayTests/.test(c3.text) && /a red cannot be put on one lane of a batch/.test(c3.text),
      JSON.stringify({ c3: c3.text.slice(-2000), hud: grp(c3J, 'Assets/Code/Hud/') })]);

    // apply: the gaps of the last 7 days hold Shop, Hud, Core and a folder the rules tests judge
    resetState();
    setGame(asmGame);
    probe(`import { noteUnmatched } from ${u('harness/play-gaps.mjs')};
noteUnmatched(${JSON.stringify(S)}, 'unity', { train: 'a', paths: ['Assets/Code/Shop/Shop.cs', 'Assets/Code/Hud/Hud.cs', 'Assets/Code/Core/Core.cs', 'Sim/Fees/F.cs'] });
console.log('{}');`);
    const propFile = path.join(S, 'studio-proposals', 'play-map-unity.json');
    const ap = cli(['play-map', '--apply'], ON);
    let doc = null; try { doc = JSON.parse(fs.readFileSync(propFile, 'utf8')); } catch { /* checked below */ }
    const set = doc?.changes?.[0]?.set || {};
    const wantMap = [...FOCUS0.map, { match: '^Assets/Code/Hud/', filter: 'Game.Hud.Tests.HudTests' }, { match: '^Assets/Code/Shop/', filter: 'Game.Shop.ShopSelfTests;Game.Shop.Tests.BuyTests' }];
    await guard('3.41 (d4) play-map --apply writes the proposed map entries (with their filters, after the existing ones) and the skip entries into the one studio proposal, never an entry for the folder that runs everything; studio/game.json is untouched (fails before: skip entries only)', () => [
      ap.code === 0 && doc?.changes?.length === 1 && doc.changes[0].file === 'studio/game.json' && JSON.stringify(set['engines.unity.play.focus.skip']) === JSON.stringify(['^Docs/', '^Sim/Fees/'])
        && JSON.stringify(set['engines.unity.play.focus.map']) === JSON.stringify(wantMap) && fs.readFileSync(path.join(S, 'studio', 'game.json'), 'utf8') === gameText && /2 map entr/.test(ap.text),
      JSON.stringify({ ap: ap.text.slice(-1500), doc })]);

    // ---- d-i1: a map built only from accepted proposals never lets an unmapped path run less than everything ----
    const sweep = probe(`import { playSelection } from ${u('harness/engine-rules.mjs')};
const set = ${JSON.stringify(set)};
const focus = { map: set['engines.unity.play.focus.map'] || [], skip: set['engines.unity.play.focus.skip'] || [], smoke: 'Game.Smoke', unmatched: 'full' }; // this check is about the full behaviour (the default is "smoke")
const mapped = ['Assets/Code/Shop/A.cs', 'Assets/Code/Hud/B.cs', 'Assets/Ui/C.cs', 'Docs/d.md', 'Sim/Fees/e.cs'];
const unmapped = ['Assets/Code/Core/Core.cs', 'Assets/Other/x.cs', 'Assets/Code/ShopX/y.cs', 'top.cs', 'Assets/Code/Shop2.cs'];
let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
let bad = []; let n = 0;
for (const extra of [{}, { view: ['^Art/'] }]) for (let i = 0; i < 400; i += 1) {
  const pick = Array.from({ length: rnd(5) }, () => mapped[rnd(mapped.length)]);
  const um = Array.from({ length: 1 + rnd(2) }, () => unmapped[rnd(unmapped.length)]);
  const ch = [...pick, ...um].sort(() => rnd(3) - 1);
  const s = playSelection({ changed: ch, cfg: { play: { focus: { ...focus, ...extra } } } }); n += 1;
  if (s.mode !== 'full') bad.push({ ch, s });
}
const allMapped = playSelection({ changed: mapped.slice(0, 3), cfg: { play: { focus } } });
console.log(JSON.stringify({ n, bad: bad.slice(0, 3), nBad: bad.length, allMapped: allMapped.mode }));`);
    await guard('3.41 (d-i1) adversarial: with a map built only from the accepted proposal, 800 changed-path sets that hold at least one unmapped path (the folder that runs everything, a sibling folder, a top file) all run the Play Mode stage in full; the mapped paths alone focus', () => [
      sweep.n === 800 && sweep.nBad === 0 && sweep.allMapped === 'focus' && (set['engines.unity.play.focus.map'] || []).length === 3, JSON.stringify(sweep).slice(0, 2500)]);

    // ---- d-i2: no proposal is narrower than (a)+(b); a class declared under the changed folder is always in its filter ----
    const i2 = probe(`import fs from 'node:fs'; import path from 'node:path';
const groups = ${JSON.stringify(Array.isArray(onJ) ? onJ : [])};
const A = ${JSON.stringify(A)};
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const classesUnder = (rel) => walk(path.join(A, rel)).filter((f) => f.endsWith('.cs')).map((f) => fs.readFileSync(f, 'utf8')).filter((t) => /\\[(Unity)?Test\\]/.test(t)).map((t) => /namespace ([\\w.]+)/.exec(t)[1] + '.' + /class (\\w+)/.exec(t)[1]);
const bad = [];
for (const g0 of groups) {
  if (g0.kind !== 'map' || !g0.entry || g0.entry.filter.startsWith('<')) continue;
  const f = g0.entry.filter.split(';');
  for (const c of classesUnder(g0.folder)) if (!f.includes(c)) bad.push([g0.folder, c, 'a']);
  for (const c of (g0.evidence?.b || [])) if (!f.includes(c)) bad.push([g0.folder, c, 'b']);
}
console.log(JSON.stringify({ bad, n: groups.filter((x) => x.kind === 'map').length }));`);
    await guard('3.41 (d-i2) adversarial: every proposed filter holds every test class declared under its folder (scanned independently of the harness) and every class evidence (b) gave', () => [
      i2.n === 2 && i2.bad?.length === 0 && shop?.evidence?.b?.includes('Game.Shop.Tests.BuyTests'), JSON.stringify({ i2, shop })]);

    // ---- d-off for propose and apply ----
    resetState();
    setGame(asmGame);
    probe(`import { noteUnmatched } from ${u('harness/play-gaps.mjs')};
noteUnmatched(${JSON.stringify(S)}, 'unity', { train: 'a', paths: ['Assets/Code/Shop/Shop.cs', 'Assets/Code/Hud/Hud.cs', 'Assets/Code/Core/Core.cs', 'Sim/Fees/F.cs'] });
console.log('{}');`);
    const offP = cli(['play-plan', '--propose', '--paths', PATHS]);
    const offA = cli(['play-map', '--apply']);
    let offDoc = null; try { offDoc = JSON.parse(fs.readFileSync(propFile, 'utf8')); } catch { /* checked below */ }
    const offPropose = /Assets\/Code\/Shop\/ \(1 path;[^\n]*\n {2}add to engines\.unity\.play\.focus\.map: \{"match":"\^Assets\/Code\/Shop\/","filter":"<the Play Mode tests for this folder>"\} {3}\(fill in the filter\)/.test(offP.text)
      && /"match":"\^Assets\/Code\/Core\/","filter":"<the Play Mode tests for this folder>"/.test(offP.text) && !/\(a\)|\(b\)|runs everything|compile-time/.test(offP.text);
    const offApply = Object.keys(offDoc?.changes?.[0]?.set || {}).join() === 'engines.unity.play.focus.skip' && /map entry needs a filter \(not written by --apply\)/.test(offA.text) && /Wrote studio-proposals\/play-map-unity\.json with 1 skip entry\./.test(offA.text);

    // ================= the train: map misses and the mandatory full run =================
    const landStub = path.join(T, 'land-stub.mjs');
    // The stand-in records what it was told; Docs/play-bad.txt names a Play Mode test that fails when that test runs
    // (STUDIO_PLAY_MODE full, or a focus filter that covers it; a skip runs none).
    fs.writeFileSync(landStub, `import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
const mode = process.env.STUDIO_PLAY_MODE ?? null; const filter = process.env.STUDIO_PLAY_FILTER ?? null;
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, full: process.env.STUDIO_LAND_FULL || '', playMode: mode, playFilter: filter }) + '\\n');
const before = git(gw, 'rev-parse', 'HEAD').stdout.trim();
const stages = (bad) => { if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: Object.fromEntries(['merge', 'rules', 'edit', 'play', 'build'].map((n, i, all) => [n, bad && all.indexOf(bad) < i ? null : { status: n === bad ? 'fail' : 'pass', seconds: 10 }]).filter(([, v]) => v)) })); };
for (const s of srcs) { const m = git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git(gw, 'merge', '--abort'); git(gw, 'reset', '-q', '--hard', before); console.log('conflict ' + s); process.exit(2); } }
const f = path.join(gw, 'Docs', 'play-bad.txt');
if (fs.existsSync(f)) { const t = fs.readFileSync(f, 'utf8').trim(); const runs = mode === 'full' || (mode === 'focus' && String(filter).split(';').some((p) => t === p || t.startsWith(p + '.'))); if (runs) { git(gw, 'reset', '-q', '--hard', before); stages('play'); console.log('  Failed ' + t + ' [3 ms]'); console.log('1 test failed'); process.exit(1); } }
stages(null);
console.log('landed ' + srcs.join(' '));
`);
    let rn = 0;
    const engineRepo = (lanes) => {
      const R = path.join(T, `repo-${++rn}`); const GW = path.join(T, `gate-${rn}`);
      fs.mkdirSync(R, { recursive: true });
      g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'base\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
      g(R, 'checkout', '-q', '-b', 'dev'); g(R, 'worktree', 'add', '-q', GW, 'port/main');
      const heads = {};
      for (const [br, files] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', br, 'port/main'); for (const [f, t] of Object.entries(files)) write(R, f, t); g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`); heads[br] = g(R, 'rev-parse', br).stdout.trim(); g(R, 'checkout', '-q', 'dev'); }
      return { R, GW, heads };
    };
    const PLAY = { focus: { map: [{ match: '^Assets/Scripts/([A-Za-z]+)/', filter: 'Game.PlayTests.$1' }], smoke: 'Game.PlayTests.Smoke', skip: ['^Docs/'] } };
    const cfgFor = (E, ctl) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, play: PLAY });
    const queue = (E, lanes) => { fs.mkdirSync(path.join(S, '.studio', 'train'), { recursive: true }); fs.writeFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), JSON.stringify(lanes.map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: E.heads[branch], at: new Date(Date.now() + i).toISOString() })))); };
    const TRAIN = `import fs from 'node:fs'; import { runUnityTrain } from ${u('harness/unity-train.mjs')};
const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: () => {} } });
console.log(JSON.stringify({ ok: r.ok, landed: r.landed, fullLand: r.fullLand || 0, playMode: r.playMode ?? null, red: r.fullRedOnTarget || null, msg: String(r.message || '').slice(0, 300), rec: (() => { try { return JSON.parse(fs.readFileSync('.studio/engine/unity-full-land.json', 'utf8')); } catch { return null; } })() }));`;
    const fullAt = (h) => { fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true }); fs.writeFileSync(path.join(S, '.studio', 'engine', 'unity-full-land.json'), JSON.stringify({ at: new Date(Date.now() - h * 3600000).toISOString(), id: null })); };
    const H24 = { STUDIO_ENGINE_FULL_LAND_HOURS: '24' };
    const lanesD5 = { 'feat/a': { 'Assets/Scripts/Economy/Fees.cs': 'class Fees {}\n', 'Docs/play-bad.txt': 'Game.PlayTests.Hangar.DoorTests.Opens\n' } };
    const missRun = (env) => {
      resetState();
      const E = engineRepo(lanesD5);
      const ctl = path.join(T, `ctl-miss-${rn}`);
      setGame({ engines: { unity: cfgFor(E, ctl) } });
      fullAt(25); // due, not overdue: the lane lands first, the full run waits for the empty queue
      queue(E, [['T-501', 'feat/a']]);
      const r1 = probe(TRAIN, { ...H24, ...env });
      const r2 = probe(TRAIN, { ...H24, ...env });
      const gaps = (() => { try { return fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-play-gaps.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
      const prop = cli(['play-plan', '--propose'], env);
      return { r1, r2, runs: runsOf(ctl), miss: evs(/^task\.train\.unity\.play_map_miss$/), landed: evs(/^task\.train\.unity\.landed$/).map((e) => e.meta), gaps, prop: prop.text };
    };
    const d5 = missRun(ON);
    const m0 = d5.miss[0]?.meta || {};
    await guard('3.41 (d5) a lane lands under a focus that left class C out, then the owed full run is red on C: one task.train.<x>.play_map_miss event (the class, the lane, its changed paths, its selection), one gap-log line marked "miss", and play-plan --propose proposes adding C to the map entry and the skip entry that took those paths (fails before: nothing)', () => [
      d5.r1.landed?.join() === 'T-501' && d5.runs[0]?.playMode === 'focus' && d5.r2.fullLand === 1 && d5.runs[1]?.playMode === 'full'
        && d5.miss.length === 1 && m0.class === 'Game.PlayTests.Hangar.DoorTests' && m0.lanes?.join() === 'T-501' && m0.paths?.includes('Assets/Scripts/Economy/Fees.cs') && m0.selections?.[0]?.mode === 'focus' && m0.selections[0].filter === 'Game.PlayTests.Economy;Game.PlayTests.Smoke'
        && d5.gaps.filter((x) => x.mode === 'miss').length === 1 && d5.gaps.find((x) => x.mode === 'miss')?.class === 'Game.PlayTests.Hangar.DoorTests'
        && /change engines\.unity\.play\.focus\.map entry "\^Assets\/Scripts\/\(\[A-Za-z\]\+\)\/" to the filter "Game\.PlayTests\.\$1;Game\.PlayTests\.Hangar\.DoorTests"/.test(d5.prop)
        && /move "\^Docs\/" from engines\.unity\.play\.focus\.skip to play\.focus\.map with the filter "Game\.PlayTests\.Hangar\.DoorTests"/.test(d5.prop),
      JSON.stringify({ ...d5, prop: d5.prop.slice(-1200) }).slice(0, 3000)]);
    const d5off = missRun({});

    // ---- d6 / d-i3: the full run overdue or switched off suspends the selection ----
    const lanesD6 = { 'feat/a': { 'Assets/Scripts/Economy/Fees.cs': 'class Fees {}\n' }, 'feat/b': { 'Docs/readme.md': 'doc\n' }, 'feat/c': { 'Assets/Scripts/Hangar/Doors.cs': 'class Doors {}\n' } };
    const heldRun = (env, hours, first = ['T-601', 'feat/a'], second = ['T-602', 'feat/b']) => {
      resetState();
      const E = engineRepo(lanesD6);
      const ctl = path.join(T, `ctl-held-${rn}`);
      setGame({ engines: { unity: cfgFor(E, ctl) } });
      fullAt(49);
      queue(E, [first]);
      const a = probe(TRAIN, { STUDIO_ENGINE_FULL_LAND_HOURS: hours, ...env });
      queue(E, [second]);
      const b = probe(TRAIN, { STUDIO_ENGINE_FULL_LAND_HOURS: hours, ...env });
      const warn = evs(/^task\.train\.unity\.full_run_overdue$/);
      const full = probe(TRAIN, { STUDIO_ENGINE_FULL_LAND_HOURS: hours, ...env }); // the empty queue: the full run (when on)
      queue(E, [['T-603', 'feat/c']]);
      const c = probe(TRAIN, { STUDIO_ENGINE_FULL_LAND_HOURS: hours, ...env });
      return { a, b, full, c, runs: runsOf(ctl), warn: warn.map((e) => ({ status: e.status, why: e.meta?.why })), warnAfter: evs(/^task\.train\.unity\.full_run_overdue$/).length, land: evs(/^engine\.land$/).map((e) => ({ pm: e.meta?.playMode, full: Boolean(e.meta?.full), st: e.meta?.status })) };
    };
    const d6 = heldRun(ON, '24');
    const d6b = heldRun(ON, '24', ['T-602', 'feat/b'], ['T-601', 'feat/a']); // the skip-only lane first
    const d6off = heldRun(ON, 'off');
    const laneRuns = (x) => x.runs.filter((r) => r.full !== '1');
    // 3.70 (c): a lane's own completed full Play run is the full run done (a busy queue never gets the daily one), so the lane after it is selected again.
    await guard('3.41 (d6) the full run overdue: the next land run of a lane (a mapped one, or a skip-only one) runs Play Mode in full, with one task.train.<x>.full_run_overdue warn in the day; that completed full Play run counts as the full run done (3.70), so the lane after it is on its selection again (skip, focus), and after the daily full run a lane is focused. With the full run switched off ("off") every lane runs in full, one warn (fails before: focus and skip went on)', () => [
      d6.a.landed?.join() === 'T-601' && d6.b.landed?.join() === 'T-602' && laneRuns(d6)[0]?.playMode === 'full' && laneRuns(d6)[1]?.playMode === 'skip' && d6.warn.length === 1 && d6.warn[0].status === 'warn' && /overdue/.test(d6.warn[0].why || '')
        && d6b.a.landed?.join() === 'T-602' && d6b.b.landed?.join() === 'T-601' && laneRuns(d6b)[0]?.playMode === 'full' && laneRuns(d6b)[1]?.playMode === 'focus' && laneRuns(d6b)[1].playFilter === 'Game.PlayTests.Economy;Game.PlayTests.Smoke' && d6b.warn.length === 1 && d6b.warnAfter === 1
        && d6.full.rec?.tries?.[0]?.outcome === 'pass' && Date.now() - Date.parse(d6.full.rec.at) < 3600000 && d6.c.landed?.join() === 'T-603' && laneRuns(d6)[2]?.playMode === 'focus' && laneRuns(d6)[2].playFilter === 'Game.PlayTests.Hangar;Game.PlayTests.Smoke'
        && d6off.a.landed?.join() === 'T-601' && laneRuns(d6off).length === 3 && laneRuns(d6off).every((r) => r.playMode === 'full') && d6off.warnAfter === 1 && /switched off/.test(d6off.warn[0]?.why || ''),
      JSON.stringify({ d6, d6b: laneRuns(d6b), d6off }).slice(0, 3000)]);
    const srcTrain = fs.readFileSync(path.join(S, 'harness', 'unity-train.mjs'), 'utf8');
    const selCalls = srcTrain.split('\n').filter((l) => /playSelection\(\{ changed: (changedPaths|batchPaths)/.test(l));
    await guard('3.41 (d-i3) adversarial: with the full run overdue no land run lands a lane on a focus or skip selection before a full Play run has completed (whichever lane comes first, the first passing land run is a full one; with the full run off every one is: the stand-in, the engine.land events), and every train call of playSelection that lands lanes (the batch\'s and the land-ahead\'s) is given the suspension', () => [
      [d6, d6b].every((x) => x.land.filter((l) => l.st === 'pass')[0]?.pm === 'full' && laneRuns(x)[0]?.playMode === 'full') && d6off.land.length >= 3 && d6off.land.filter((l) => l.st === 'pass').every((l) => l.pm === 'full') && selCalls.length === 2 && selCalls.every((l) => /full: Boolean\(playHold\)/.test(l)),
      JSON.stringify({ land: d6.land, landB: d6b.land, landOff: d6off.land, selCalls })]);
    const d6unset = heldRun({}, '24');
    await guard('3.41 (d-off) with STUDIO_PLAY_MAP_FILL off: propose prints the placeholder entries as before with no evidence lines, apply writes skip entries only with the old words, an overdue full run leaves lanes on focus and skip with no full_run_overdue event, and a red full run logs no map miss and adds no field to the landed event', () => [
      offPropose && offApply && laneRuns(d6unset)[0]?.playMode === 'focus' && laneRuns(d6unset)[1]?.playMode === 'skip' && d6unset.warnAfter === 0
        && d5off.r1.landed?.join() === 'T-501' && d5off.r2.fullLand === 1 && d5off.miss.length === 0 && !d5off.gaps.some((x) => x.mode === 'miss') && d5off.landed.length === 1 && Object.keys(d5off.landed[0]).sort().join() === 'engine,head,lanes,train',
      JSON.stringify({ offP: offP.text.slice(-800), offA: offA.text.slice(-500), offDoc, d6unset: laneRuns(d6unset), d5off: { ...d5off, prop: '' } }).slice(0, 3000)]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
