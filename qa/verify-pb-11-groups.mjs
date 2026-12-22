#!/usr/bin/env node
/**
 * qa/verify-pb-11-groups.mjs — hashed, grouped outputs, the tests a change selects and the one result cache
 * (harness/pipelines/{outputs,selector,result-cache}.mjs), in a temp studio with a project the real scaffolder made.
 *   G* every file and test has one group   S* a change selects the groups that read it   C* a hit runs nothing, and what
 *   makes a miss   P* the check after a landing   O* the pipelines' outputs   L* the lane check   I* isolation
 * The rules check, the lane check, the train's Play selection and the check after a landing are the real functions; the test
 * program and the land script are stand-ins that say what they ran. No engine and no dotnet is started. --only <regex>: the
 * checks with such an id.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-11-')));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
for (const k of ['STUDIO_ROLE', 'STUDIO_LOCK_OWNER', 'STUDIO_TASK_PIN', 'STUDIO_QUARANTINE']) delete process.env[k];
Object.assign(process.env, { STUDIO_RAM_FLOOR_GB: '0', STUDIO_MACHINE_SCAN: 'off' });
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const SE = await imp('harness/pipelines/selector.mjs');
const RC = await imp('harness/pipelines/result-cache.mjs');
const OU = await imp('harness/pipelines/outputs.mjs');
const CF = await imp('harness/config-schemas/outputs.mjs');
const LC = await imp('harness/pipelines/lane-hardware/lifecycle.mjs');
const ER = await imp('harness/engine-rules.mjs');
const TR = await imp('harness/train-restart.mjs');
const { runPost } = await imp('harness/two-phase-post.mjs');
const { validateLane } = await imp('harness/pipelines/unity-validation/core.mjs');
const { runAssetPipeline, waiveAssetRun } = await imp('harness/pipelines/asset/core.mjs');
const { definePipeline, readRecord, runPipelineSync } = await imp('harness/pipelines/run.mjs');
const { scaffoldUnitySystems } = await imp('scripts/scaffold-unity-systems.mjs');

const J = JSON.stringify;
const count = { pass: 0, fail: 0, skip: 0 };
const only = new RegExp(process.argv[2] === '--only' ? `^(?:${process.argv[3]})` : '');
async function check(id, what, fn) {
  if (!only.test(id)) return;
  let ok; let seen;
  try { [ok, seen] = await fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e.stack}`]; }
  count[ok ? 'pass' : 'fail'] += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${(typeof seen === 'string' ? seen : J(seen)).slice(0, 1800)}`}`);
}
const put = (f, v = 'x\n') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : J(v, null, 1)); };
const git = (dir, ...a) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg, '--no-verify'); return git(dir, 'rev-parse', 'HEAD').stdout.trim(); };

// ---------- the studio ----------

const mat = (n) => `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!21 &2100000\nMaterial:\n  m_Name: rock ${n}\n`;
/** Every file and folder under Assets has its .meta, as a project that was opened once. */
function metas(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) metas(f);
    const guid = crypto.createHash('md5').update(path.relative(TMP, f)).digest('hex');
    if (!e.name.endsWith('.meta') && !fs.existsSync(`${f}.meta`)) fs.writeFileSync(`${f}.meta`, `fileFormatVersion: 2\nguid: ${guid}\n`);
  }
}

/** The stand-in for `dotnet test`: it only writes down the filter it was given. */
const RUNNER = path.join(TMP, 'runner.mjs');
put(RUNNER, 'import fs from \'node:fs\'; fs.appendFileSync(process.argv[2], `${process.argv[3]}\\n`);\n');
const q = (s) => `"${s.replace(/\\/g, '/')}"`;
const SYSTEMS = [{ id: 'Rules', name: 'Game.Rules', deps: [] }, { id: 'Terrain', name: 'Game.Terrain', deps: [], laneClass: 'world-nav' },
  { id: 'Career', name: 'Game.Career', deps: ['Game.Rules'] }, { id: 'Gse', name: 'Game.Gse', deps: ['Game.Rules'] },
  { id: 'Hall', name: 'Game.Hall', deps: [] }];
const cached = { n: 0 };
function studio(name, { engine = {}, game = {}, lanes = true } = {}) {
  const root = path.join(TMP, name, 'studio');
  const repo = path.join(TMP, name, 'engine');
  const log = path.join(TMP, name, 'ran.txt');
  const cmd = `${q(process.execPath)} ${q(RUNNER)} ${q(log)}`;
  put(path.join(root, 'package.json'), { version: '1.0.0' });
  put(path.join(root, 'studio', 'bible', 'bible.json'), { version: 2, systemMap: SYSTEMS });
  put(path.join(root, 'studio', 'game.json'), { ...game, engines: { unity: { cwd: repo, target: 'main',
    rules: { test: `${cmd} all`, focus: { test: `${cmd} "{filter}"`, splitMax: 1 } }, ...engine } } });
  fs.cpSync(path.join(REPO, 'engine', '_unity'), path.join(root, 'engine', '_unity'), { recursive: true });
  scaffoldUnitySystems({ root, name: 'demo', unityDir: repo });
  put(path.join(repo, 'Assets', 'Art', 'Terrain', 'Rock', 'rock.mat'), mat(1));
  put(path.join(repo, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.6.7f1\n');
  put(path.join(repo, 'README.md'), 'readme\n');
  metas(path.join(repo, 'Assets'));
  git(repo, 'init', '-q', '-b', 'main');
  let tip = commit(repo, 'init');
  if (lanes) LC.syncLanes({ root, dir: repo });
  const s = { root, repo, log: [], get tip() { return tip; } };
  const said = (m) => s.log.push(m);
  const cfg = () => LC.laneConfig(JSON.parse(fs.readFileSync(path.join(root, 'studio', 'game.json'), 'utf8')).engines.unity,
    { root, engine: 'unity', repo, ref: tip });
  /** A lane: a branch of main with these files written (null: removed). */
  s.lane = (task, files, from = 'main') => {
    git(repo, 'checkout', '-q', '-B', task, from);
    for (const [f, v] of Object.entries(files)) if (v === null) fs.rmSync(path.join(repo, f)); else put(path.join(repo, f), v);
    metas(path.join(repo, 'Assets'));
    const head = commit(repo, task);
    git(repo, 'checkout', '-q', 'main');
    return { task, branch: task, head, files: git(repo, 'diff', '--name-only', `${from}...${head}`).stdout.split('\n').filter(Boolean) };
  };
  s.merge = (l) => { git(repo, 'merge', '-q', '--no-ff', '-m', `land ${l.task}`, l.head); tip = git(repo, 'rev-parse', 'HEAD').stdout.trim(); return tip; };
  s.view = (ref = tip) => SE.groupsAt({ root, repo, ref });
  s.cfg = cfg;
  s.o = (lanes2, more = {}) => ({ root, engine: 'unity', repo, target: tip, lanes: lanes2, log: said, ...more });
  s.select = (list) => ER.playSelection({ changed: list.flatMap((l) => l.files), cfg: cfg() });
  /** What the train would tell the Play Mode stage for these lanes. */
  s.pick = (list, more = {}, deps = {}) => TR.playReused(s.o(list, more), s.select(list), deps);
  /** A land run of these lanes ended: the train notes it. */
  s.ended = (list, play, { ok = true, failures = [], train = 'T1', ...more } = {}) => TR.notePlayGreen(root, 'unity', { train, target: tip, lanes: list,
    run: { stages: [{ name: 'play', status: ok ? 'pass' : 'fail', seconds: 600 }], play, failures }, ...more });
  s.rules = (sha) => {
    fs.rmSync(log, { force: true });
    const r = ER.shardsRun({ engine: 'unity', repo, sha, cfg: ER.rulesConfig('unity', { root, repo, ref: 'main' }), root, id: `r${cached.n += 1}`, log: said });
    return { status: r.status, why: r.why, ran: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
  };
  return s;
}
const P = (x) => `Game.${x}.PlayTests`;
const ROCK = { 'Assets/Art/Terrain/Rock/rock.mat': mat(2) };
const codeOf = (s, x) => git(s.repo, 'ls-files', `Assets/*/${x}/*.cs`, `Assets/*${x}*.cs`).stdout.split('\n').find((f) => f && !/Tests/.test(f));

// ---------- groups ----------

const A = studio('a');
const RULE_CODE = codeOf(A, 'Rules');
const HALL_CODE = codeOf(A, 'Hall');
await check('G1', 'every file of the game belongs to exactly one group and every test to one (INVPB11.1)', () => {
  const v = A.view();
  const files = SE.filesAt(A.repo, A.tip).map(([p]) => p).filter((p) => /^(Assets|Packages|ProjectSettings)\//.test(p));
  const of = files.map((p) => ({ p, ...SE.groupOf(v, p) }));
  const g = (p) => SE.groupOf(v, p).group;
  const tests = SE.testGroups(v).flatMap((t) => t.tests.map((x) => `${t.stage}|${x}`));
  return [files.length > 20 && of.every((x) => x.group && !x.why) && new Set(tests).size === tests.length && v.index.unowned.length === 0
    && g(RULE_CODE) === 'rules' && g('Assets/Art/Terrain/Rock/rock.mat') === 'terrain' && g('Assets/Art/Terrain/Rock.meta') === 'terrain'
    && g('ProjectSettings/ProjectVersion.txt') === 'project' && SE.groupOf(v, 'README.md').group === null, { left: of.filter((x) => !x.group), tests, unowned: v.index.unowned }];
});
await check('G2', 'a game with no group map gets one inferred from its assemblies, folders and tests; it is kept only when a person or the overseer takes it', () => {
  const s = studio('inferred', { lanes: false });
  const v = s.view();
  const no = SE.mayAccept({ by: 'builder-1', root: s.root, env: { STUDIO_ROLE: 'builder' } });
  return [v.ok && v.inferred && ['rules', 'terrain', 'career'].every((x) => v.doc.lanes.some((l) => l.laneId === x)) && !fs.existsSync(path.join(s.root, LC.LANES_REL))
    && /worker/.test(no) && /--by/.test(SE.mayAccept({ root: s.root, env: {} })) && SE.mayAccept({ by: 'overseer-a', root: s.root, env: {} }) === '', { v: v.doc?.lanes, no }];
});

// ---------- selection ----------

const picked = (s, files) => SE.selectGroups(s.view(), files).filter((g) => g.run).map((g) => g.id);
await check('S1', 'an art-only change in the terrain group selects the terrain tests (and those that span systems), no career or rules test', () => {
  const ids = picked(A, ROCK_FILES());
  return [ids.includes('terrain.play') && ids.every((x) => /^(terrain|integration)\./.test(x)), ids];
});
await check('S2', 'a change in the rules group selects every group that reads it, in the queue\'s own selection as well (INVPB11.3)', () => {
  const ids = picked(A, [RULE_CODE]);
  const filters = ER.rulesSelection({ changed: [RULE_CODE], cfg: ER.rulesConfig('unity', { root: A.root, repo: A.repo, ref: 'main' }) });
  const text = J(filters);
  const want = ['Rules', 'Career', 'Gse'];
  return [want.every((x) => ids.includes(`${x.toLowerCase()}.play`)) && !ids.some((x) => /^(terrain|hall)\./.test(x))
    && want.every((x) => text.includes(`Game.${x}.Tests`)) && !/Game\.(Terrain|Hall)\.Tests/.test(text), { ids, filters }];
});
await check('S3', 'what a change selects is what its keys say: over every file of the game, a filter runs if and only if its inputs hash moves', () => {
  const v = A.view();
  const cfg = A.cfg();
  const focus = ER.playFocusConfig(cfg);
  const files = SE.filesAt(A.repo, A.tip);
  const at = (list) => SE.playInputs({ root: A.root, engine: 'unity', cfg, files: list, focus });
  const was = at(files);
  const wrong = files.filter(([p]) => {
    const now = at(files.map((f) => (f[0] === p ? [p, 'f'.repeat(40)] : f)));
    const moved = [...was.keys()].filter((f) => now.get(f) !== was.get(f)).sort();
    const said = SE.selectGroups(v, [p]).filter((g) => g.run && g.stage === 'play').flatMap((g) => g.tests).sort();
    return SE.groupOf(v, p).group !== null && J(moved) !== J(said);
  });
  return [was.size >= 5 && wrong.length === 0, wrong.slice(0, 5)];
});
function ROCK_FILES() { return Object.keys(ROCK); }

// ---------- the cache: rules ----------

await check('C1', 'the rules check: a second run of the same tree runs nothing; an art lane runs its own groups only; a rules lane every group that reads it', () => {
  const s = studio('rules');
  const first = s.rules(s.tip);
  const again = s.rules(s.tip);
  const art = s.rules(s.lane('T-1', ROCK).head);
  const code = s.rules(s.lane('T-2', { [RULE_CODE]: '// changed\n' }).head).ran.join('\n');
  return [first.status === 'pass' && first.ran.length >= 5 && again.status === 'pass' && !again.ran.length
    && !art.ran.some((x) => /~Game\.(Career|Rules|Gse|Hall)\.Tests\.$/.test(x)) && ['Rules', 'Career', 'Gse'].every((x) => code.includes(`~Game.${x}.Tests.`))
    && !/(^|\n)FullyQualifiedName~Game\.(Terrain|Hall)\.Tests\./.test(code), { first, again, art, code }];
});
await check('C2', 'the rules check: another engine version or another define alone, with no file it reads changed, runs every part again', () => {
  const s = studio('version', {});
  const game = path.join(s.root, 'studio', 'game.json');
  const j = JSON.parse(fs.readFileSync(game, 'utf8'));
  j.engines.unity.rules.ignore = ['ProjectSettings'];
  put(game, j);
  const first = s.rules(s.tip).ran.length;
  const same = s.rules(s.tip).ran.length;
  s.merge(s.lane('T-1', { 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 6000.7.1f1\n' }));
  const version = s.rules(s.tip).ran.length;
  const kept = s.rules(s.tip).ran.length;
  put(path.join(s.root, 'studio', 'engine', 'unity-tune.json'), { values: { 'batch-flags': ['-define:SLOW'] } });
  const define = s.rules(s.tip).ran.length;
  const key = ER.rulesConfig('unity', { root: s.root, repo: s.repo, ref: 'main' }).keyEnv;
  return [first >= 5 && same === 0 && version === first && kept === 0 && define === first && /6000\.7\.1f1/.test(key['engine version']) && /SLOW/.test(key['engine defines']), { first, same, version, kept, define, key }];
});

// ---------- the cache: Play Mode ----------

const B = studio('play');
const L = { terrain: B.lane('T-1', ROCK), career: B.lane('T-2', { [codeOf(B, 'Career')]: '// career\n' }), hall: B.lane('T-3', { [HALL_CODE]: '// hall\n' }) };
const all = [L.terrain, L.career, L.hall];
await check('C3', 'one lane is ejected and the train restarts, 7 hours later: no group whose inputs did not change runs again (INVPB11.2)', () => {
  const first = B.pick(all);
  const ran = first.filter.split(';');
  B.ended(all, first);
  const later = B.pick([L.terrain, L.hall], {}, { now: () => Date.now() + 7 * 3600000 });
  const left = later.filter ? later.filter.split(';') : [];
  return [first.mode === 'focus' && [P('Terrain'), P('Career'), P('Hall')].every((f) => ran.includes(f)) && ![P('Terrain'), P('Hall')].some((f) => left.includes(f))
    && later.kept.includes(P('Terrain')) && left.every((f) => !/^Game\.(Terrain|Hall|Career)/.test(f)) && /T1/.test(later.why)
    && fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').includes('engine.result_cache'), { first, later }];
});
await check('C4', 'the same work in another train, after another lane landed, is a hit as a whole: the Play stage is skipped', () => {
  const one = B.pick([L.hall]);
  B.ended([L.hall], one, { train: 'T2' });
  const again = B.pick([L.hall]);
  B.merge(L.terrain);
  const after = B.pick([L.hall]);
  const left = after.filter ? after.filter.split(';') : [];
  return [again.mode === 'skip' && again.filter === '' && !left.includes(P('Hall')) && left.every((f) => !/^Game\./.test(f) || /Integration/.test(f)), { one, again, after }];
});
await check('C5', 'a miss each: a changed input, a file no group owns, another engine version, another define, a lifted quarantine, a red, a key part that is not known, the switch off', () => {
  const s = studio('miss', { engine: { play: { focus: { map: [{ match: '^Assets/.*Hall', filter: P('Hall') }], ignore: ['^ProjectSettings/'] } } } });
  const hall = s.lane('T-1', { [HALL_CODE]: '// hall\n' });
  const run = (lanes = [hall], more = {}, deps = {}) => TR.playReused(s.o(lanes, more), { mode: 'focus', filter: P('Hall'), why: 'w' }, deps).mode;
  const game = path.join(s.root, 'studio', 'game.json');
  const base = fs.readFileSync(game, 'utf8');
  const set = (fn) => { const j = JSON.parse(base); fn(j, j.engines.unity); put(game, j); };
  const out = { cold: run() };
  s.ended([hall], { mode: 'focus', filter: P('Hall') }, { quarantine: ['Game.Hall.PlayTests.X.Y'] });
  out.lifted = run([hall], { quarantine: [] });
  out.hit = run([hall], { quarantine: ['Game.Hall.PlayTests.X.Y', 'Other.Z'] });
  s.ended([hall], { mode: 'focus', filter: P('Hall') });
  out.hit2 = run();
  out.input = run([s.lane('T-2', { [HALL_CODE]: '// other\n' })]);
  out.loose = run([hall, s.lane('T-3', { 'Assets/Zoo/x.cs': '//\n' })]);
  out.document = run([hall, s.lane('T-4', { 'docs/x.md': 'x\n' })]);
  out.version = run([hall, s.lane('T-5', { 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 6000.7.1f1\n' })]);
  out.settings = run([hall, s.lane('T-6', { 'ProjectSettings/Other.asset': 'x\n' })]);
  set((j) => { j.outputs = { resultCache: false }; }); out.off = run([hall], {}, { now: () => Date.now() + 7 * 3600000 });
  put(game, base);
  s.ended([hall], { mode: 'focus', filter: P('Hall') }, { ok: false, failures: ['Game.Hall.PlayTests.A.B'] });
  out.red = run();
  const k = RC.resultKey({ inputsHash: 'a'.repeat(64), test: 't', engineVersion: '6', defines: ['B', 'A'] });
  const keys = [{ defines: 'A' }, { engineVersion: '7' }, { test: 'u' }, { inputsHash: 'b'.repeat(64) }]
    .map((x) => RC.resultKey({ inputsHash: 'a'.repeat(64), test: 't', engineVersion: '6', defines: 'A;B', ...x }).key);
  const bad = RC.resultKey({ test: 't', defines: [] });
  const { hit, hit2, document, settings, ...miss } = out;
  return [[hit, hit2, document, settings].every((x) => x === 'skip') && Object.values(miss).every((x) => x === 'focus') && k.ok && !keys.includes(k.key)
    && RC.resultKey({ inputsHash: 'a'.repeat(64), test: 't', engineVersion: '6', defines: 'A;B' }).key === k.key && new Set(keys).size === 4 && !bad.ok && bad.missing.join() === 'inputsHash,version', { out, bad }];
});
await check('C6', 'a define alone: the batch flags the studio tuned are in the key of a Play filter', () => {
  const s = studio('define');
  const hall = s.lane('T-1', { [HALL_CODE]: '// hall\n' });
  s.ended([hall], s.pick([hall]));
  const hit = s.pick([hall]).mode;
  const tune = path.join(s.root, 'studio', 'engine', 'unity-tune.json');
  put(tune, { values: { 'batch-flags': ['-define:SLOW'] } });
  const tuned = s.pick([hall]).mode;
  fs.rmSync(tune);
  return [hit === 'skip' && tuned === 'focus' && s.pick([hall]).mode === 'skip', { hit, tuned }];
});
await check('C7', 'a store that cannot be read is said, and every selected test runs', () => {
  const s = studio('broken');
  const hall = s.lane('T-1', { [HALL_CODE]: '// hall\n' });
  s.ended([hall], s.pick([hall]));
  fs.writeFileSync(RC.resultsFile(s.root, 'unity'), '{ not json');
  const r = s.pick([hall]);
  return [r.mode === 'focus' && r.filter.includes(P('Hall')), { r, log: s.log.slice(-3) }];
});

// ---------- the check after a landing ----------

/** The real post-land run with a land script that writes down what its Play stage was told; red: the tests it reports. */
async function post(s, { named = [], red = [] } = {}) {
  let told = null;
  const land = async ({ env }) => {
    told = { mode: env.STUDIO_PLAY_MODE, filter: env.STUDIO_PLAY_FILTER || '', args: env.STUDIO_UNITY_PLAYMODE_ARGS || '' };
    const status = red.length ? 'fail' : 'pass';
    return { status: red.length ? 'red' : 'pass', text: `[post-land] ${red.length ? 'red' : 'green'}\n`, failures: red, ms: 1000, code: red.length ? 1 : 0,
      report: { stages: [] }, stages: told.mode === 'skip' ? [] : [{ name: 'play', status, seconds: 1200 }] };
  };
  const r = await runPost({ root: s.root, engine: 'unity', repo: s.repo, target: 'main', commit: s.tip, label: 'tip', deferred: ['play-rest'], named, postPlay: 'rest',
    env: { ...process.env }, deps: { land }, refPrefix: 'train/', id: 'P1', log: (m) => s.log.push(m) });
  return { ...told, status: r.status };
}
await check('P1', 'the check after a landing runs whole once; the same tip again runs no Play test; a landing in one group runs the groups that read it', async () => {
  const s = studio('post');
  const first = await post(s);
  const again = await post(s);
  s.merge(s.lane('T-1', { 'docs/log.md': 'landed\n' }));
  const docs = await post(s);
  s.merge(s.lane('T-2', { [codeOf(s, 'Career')]: '// career\n' }));
  const career = await post(s);
  const list = career.filter.split(';');
  return [first.status === 'pass' && first.mode === 'full' && again.mode === 'skip' && docs.mode === 'skip' && career.mode === 'focus' && list.includes(P('Career'))
    && !list.some((f) => /Terrain|Hall|Rules|Gse/.test(f)) && career.args.includes(P('Career')) && (await post(s)).mode === 'skip', { first, again, docs, career, log: s.log.slice(-6) }];
});
await check('P2', 'a red takes back the green of the group it names and no other; a run by name, and a map that misses a test assembly, stay whole', async () => {
  const s = studio('postred');
  await post(s);
  s.merge(s.lane('T-1', { [codeOf(s, 'Career')]: '// career\n' }));
  await post(s, { red: ['Game.Career.PlayTests.CareerPlayTests.Leaks'] });
  const after = await post(s, { });
  const named = await post(s, { named: ['Game.Hall.PlayTests.A.B'] });
  const h = studio('hand', { engine: { play: { focus: { map: [{ match: '^Assets/.*Hall', filter: P('Hall') }] } } } });
  await post(h);
  const hand = await post(h);
  return [after.mode === 'focus' && after.filter.includes(P('Career')) && !/Terrain|Hall/.test(after.filter) && named.mode === 'full' && hand.mode === 'full'
    && h.log.some((m) => /no entry for/.test(m)), { after, named, hand, log: h.log.slice(-3) }];
});

// ---------- the lane check, and the outputs ----------

const laneCheck = (s, l) => validateLane({ repo: s.repo, target: 'main', head: l.head, base: git(s.repo, 'merge-base', 'main', l.head).stdout.trim(), paths: l.files,
  task: l.task, root: s.root, scratch: path.join(TMP, 'scratch', l.task) }, { by: 'v' });
const D = studio('lane');
/** Terrain code: an asset would need its catalog entry as well (harness/asset-catalog.mjs), which is not judged here. */
const HEIGHTS = { [codeOf(D, 'Terrain')]: `${fs.readFileSync(path.join(D.repo, codeOf(D, 'Terrain')), 'utf8')}// heights\n` };
const asmOf = (x) => git(D.repo, 'ls-files', '*.asmdef').stdout.split('\n').find((f) => f.endsWith(`Game.${x}.asmdef`));
await check('O1', 'a lane that passes leaves one entry a group it touched: in its record and the manifest, with the same hashes for the same work', () => {
  const l = D.lane('T-1', { ...HEIGHTS, [codeOf(D, 'Career')]: `${fs.readFileSync(path.join(D.repo, codeOf(D, 'Career')), 'utf8')}// more\n` });
  const r = laneCheck(D, l);
  if (!r.ok) return [false, r];
  const rec = readRecord('unity-validation', 'T-1', { root: D.root });
  const rows = fs.readFileSync(path.join(D.root, '.studio', 'records', 'outputs', 'unity-validation.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
  laneCheck(D, l);
  const again = fs.readFileSync(path.join(D.root, '.studio', 'records', 'outputs', 'unity-validation.jsonl'), 'utf8').trim().split('\n').length;
  const by = Object.fromEntries(rows.map((x) => [x.group, x]));
  return [r.ok && rows.length === 2 && again === 2 && rec.outputs.length === 2 && rec.outputs.every((x) => /^sha256:[0-9a-f]{64}$/.test(x.contentHash) && /^sha256:/.test(x.inputsHash))
    && by.career.dependsOn.includes('rules') && by.career.tests.includes('career.play') && !by.terrain.tests.includes('career.play') && by.terrain.producedBy === `T-1@${l.head.slice(0, 8)}`, { r, rec, rows }];
});
await check('O2', 'another content moves the content hash, a change in a group it builds on the inputs hash', () => {
  const s = D;
  const entry = (ref) => OU.entriesOf({ root: s.root, domain: 'code', files: SE.filesAt(s.repo, ref).filter(([p]) => p === codeOf(s, 'Career')), view: s.view(ref), all: SE.filesAt(s.repo, ref) })[0];
  const [a, own, up, other] = [entry('main'), entry(s.lane('O-1', { [codeOf(s, 'Career')]: '// x\n' }).head), entry(s.lane('O-2', { [RULE_CODE]: '// x\n' }).head), entry(s.lane('O-3', ROCK).head)];
  return [own.contentHash !== a.contentHash && own.inputsHash === a.inputsHash && up.contentHash === a.contentHash && up.inputsHash !== a.inputsHash
    && other.contentHash === a.contentHash && other.inputsHash === a.inputsHash, { a, own, up, other }];
});
await check('O3', 'the asset pipeline: what it let through is in its record, and a red leaves no entry', async () => {
  const root = path.join(TMP, 'assets');
  put(path.join(root, 'package.json'), { version: '1.0.0' });
  put(path.join(root, 'studio', 'game.json'), {});
  put(path.join(root, 'assets', 'props', 'x.glb'), 'not a model\n');
  const bad = await runAssetPipeline({ root, files: ['assets/props/x.glb'], task: 'T-9', roundTrip: false, log: () => {} });
  const row = bad.pipeline.stages.find((x) => x.id === 'outputs');
  const st = OU.outputsStage('asset', { pathsOf: () => ['assets/props/x.glb'] }).run({ root, task: 'T-9' });
  return [!bad.ok && row?.status === 'not-run' && st.ok && st.outputs[0].id === 'asset.art-vfx' && /sha256/.test(st.outputs[0].contentHash), { stages: bad.pipeline.stages.map((x) => [x.id, x.status]), st }];
});
await check('O4', 'the outputs come after every other stage, in the lane and the asset pipeline: what any stage refused, the last one too, has no entry; a forced close waives the real red alone', async () => {
  const root = path.join(TMP, 'last');
  put(path.join(root, 'studio', 'game.json'), {});
  put(path.join(root, 'a.txt'), 'a\n');
  const run = (ok) => runPipelineSync(definePipeline({ domain: 'asset', collect: true, stages: OU.withOutputs('asset',
    [{ id: 'one', run: () => ({ ok: true }) }, { id: 'late', run: () => ({ ok, why: ok ? '' : 'no' }) }], () => ['a.txt']) }), { root, task: 'T-1' }, { root, key: 'T-1' });
  const manifest = () => fs.existsSync(path.join(root, '.studio', 'records', 'outputs', 'asset.jsonl'));
  const red = run(false);
  const none = manifest();
  const green = run(true);
  const l = D.lane('O-4', HEIGHTS);
  laneCheck(D, l);
  put(path.join(root, 'assets', 'props', 'x.glb'), 'not a model\n');
  const bad = await runAssetPipeline({ root, files: ['assets/props/x.glb'], task: 'T-9', roundTrip: false, log: () => {} });
  const forced = waiveAssetRun(bad, { key: 'T-9', root, approval: { ok: true, by: 'owner', reason: 'a test' }, reason: 'a test' });
  const last = (stages) => stages.at(-1).id;
  return [red.stages.at(-1).status === 'not-run' && !red.outputs && !none && green.outputs.length === 1 && manifest()
    && last(readRecord('unity-validation', 'O-4', { root: D.root }).stages) === 'outputs' && last(bad.pipeline.stages) === 'outputs'
    && forced.verdict === 'bypassed' && !forced.failures.some((f) => f.stage === 'outputs'), { red, bad: bad.pipeline.stages.map((x) => x.id), forced: forced.failures }];
});
await check('L1', 'code in the hall group that uses the gse group without saying so fails the lane check; named in dependsOn it passes (INVPB11.4)', () => {
  const f = asmOf('Hall');
  const j = JSON.parse(fs.readFileSync(path.join(D.repo, f), 'utf8'));
  const l = D.lane('T-2', { [f]: J({ ...j, references: [...(j.references || []), 'Game.Gse'] }, null, 4) });
  const no = laneCheck(D, l);
  const file = path.join(D.root, LC.LANES_REL);
  const was = fs.readFileSync(file, 'utf8');
  const doc = JSON.parse(was);
  doc.lanes.find((x) => x.laneId === 'hall').dependsOn.push('gse');
  put(file, doc);
  const yes = laneCheck(D, l);
  fs.writeFileSync(file, was);
  return [!no.ok && /UNDECLARED_DEPENDENCY: Game\.Hall \(group hall\) uses Game\.Gse \(group gse\)/.test(no.why) && /dependsOn of "hall"/.test(no.why) && yes.ok, { no, yes }];
});
await check('L2', 'a new folder no group owns fails the lane check; one that was there before is a warning, and so is all of it without a group map', () => {
  const no = laneCheck(D, D.lane('T-3', { 'Assets/Zoo/zoo.txt': 'z\n' }));
  D.merge(D.lane('T-4', { 'Assets/Yard/yard.txt': 'y\n' }));
  const old = laneCheck(D, D.lane('T-5', { 'Assets/Yard/yard.txt': 'y2\n', 'Assets/Yard/more.txt': 'y\n' }));
  const none = studio('nomap', { lanes: false });
  const soft = laneCheck(none, none.lane('T-6', { 'Assets/Zoo/zoo.txt': 'z\n' }));
  return [!no.ok && /UNASSIGNED_FILE: Assets\/Zoo\/zoo\.txt/.test(no.why) && old.ok && old.warnings.some((w) => /UNASSIGNED_FILE: Assets\/Yard/.test(w)) && soft.ok, { no, old, soft }];
});
await check('L3', 'work that is on the target already under another commit is found by its content, with the commit that carried it; half of it is not enough', () => {
  const both = { ...HEIGHTS, [HALL_CODE]: `${fs.readFileSync(path.join(D.repo, HALL_CODE), 'utf8')}// hall\n` };
  const l = D.lane('T-7', both);
  const base = git(D.repo, 'merge-base', 'main', l.head).stdout.trim();
  const carrier = () => OU.carrierOf(D.repo, { target: 'main', base, head: l.head });
  const none = carrier();
  D.merge(D.lane('T-8', HEIGHTS));
  const half = carrier();
  const by = D.merge(D.lane('T-10', { [HALL_CODE]: both[HALL_CODE] }));
  const c = carrier();
  const said = laneCheck(D, l);
  return [none === null && half === null && c && git(D.repo, 'merge-base', '--is-ancestor', c.commit, by).status === 0 && c.files === 2
    && said.ok && said.warnings.some((w) => /its task can be closed with that commit/.test(w)), { none, half, c, said }];
});
await check('CFG', 'outputs.*: the defaults, and each bad value named', () => {
  const v = (outputs) => CF.default.validate({ outputs });
  return [!v(undefined).length && !v({ resultCache: false, playPartMin: 15, _note: 'x' }).length && v({ resultCache: 'no', playPartMin: 1, other: 2 }).length === 3 && v([]).length === 1,
    v({ resultCache: 'no', playPartMin: 1, other: 2 })];
});

// ---------- isolation ----------

await check('I1', 'the test assemblies carry the isolation check: per test, what it left behind is removed first and then judged under the test\'s own name (text only)', () => {
  const file = path.join(REPO, 'engine', '_unity', 'Assets', 'Tests', 'PlayMode', 'StudioIsolation.cs');
  const t = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return [/\[assembly: Studio\.Game\.Tests\.StudioIsolation\]/.test(t) && /ITestAction/.test(t) && t.indexOf('DestroyImmediate') < t.indexOf('Assert.LessOrEqual')
    && t.indexOf('DestroyImmediate') > 0 && /MaxObjects = 500/.test(t), t.slice(0, 200) || 'not there'];
});
count.skip += 1;
console.log('SKIP I2: a test that leaves 4,800 objects fails itself and not the next one: no Unity editor here');

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`PB-11 verify summary: ${count.pass}/${count.pass + count.fail} PASS${count.skip ? `, ${count.skip} not run` : ''}`);
process.exitCode = count.fail ? 1 : 0;
