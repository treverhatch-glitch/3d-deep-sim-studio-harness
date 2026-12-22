#!/usr/bin/env node
/**
 * qa/verify-v4-03-lane-sharding.mjs — system lanes from the Bible to the test runs, in temp studios. V1 the machine profile
 * (this host, and 16, 32 and 64 GB), V2 a 23-minute lane in three shards, V3 every test class exactly once, V4 the machine's
 * ceilings and live floors, V5 a one-lane change, L* the lanes file, T* the times kept, R* the real rules selection and its
 * filters, W* the calls from the mandatory gates (SKIP, counted as not run, while the lead has not applied the wiring).
 * No editor and no dotnet is started. Run: node qa/verify-v4-03-lane-sharding.mjs [--root <checkout>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const at = process.argv.indexOf('--root');
const REPO = at > 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-03-'));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const HW = await imp('harness/hardware-profile.mjs');
const CF = await imp('harness/config-schemas/lanes.mjs');
const CL = await imp('harness/pipelines/lane-hardware/classifier.mjs');
const SH = await imp('harness/pipelines/lane-hardware/sharding.mjs');
const LC = await imp('harness/pipelines/lane-hardware/lifecycle.mjs');
const { admissionDecision } = await imp('harness/pipelines/lane-hardware/core.mjs');
const ER = await imp('harness/engine-rules.mjs');
const { normalizeSystemMap, scaffoldUnitySystems } = await imp('scripts/scaffold-unity-systems.mjs');

const wired = (rel, word) => fs.readFileSync(path.join(REPO, rel), 'utf8').includes(word);
const GB = 1024 ** 3;
const J = JSON.stringify;
const count = { pass: 0, fail: 0, skip: 0 };
/** fn gives [ok, what was seen]. */
async function check(id, what, fn) {
  let ok; let seen;
  try { [ok, seen] = await fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e.stack}`]; }
  count[ok ? 'pass' : 'fail'] += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${(typeof seen === 'string' ? seen : J(seen)).slice(0, 1500)}`}`);
}
const put = (root, rel, v) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), typeof v === 'string' ? v : J(v, null, 1));
};
const get = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const scan = (physical, totalGb, vramGb) => ({ at: '2026-01-01T00:00:00Z', cores: { physical, logical: physical * 2 }, ram: { totalGb, freeGb: 1 },
  gpus: vramGb ? [{ name: 'card', vramGb }] : [] });
const mem = (freeGb) => ({ STUDIO_TEST_LIVE_MEM: freeGb === null ? 'fail' : J({ freeGb }) });
const disk = (gb) => () => ({ bavail: (gb * GB) / 4096, blocks: (500 * GB) / 4096, bsize: 4096 });

// ---------- a studio: three planned systems, a project made by the real scaffolder, and 18 combat test classes ----------

const SYSTEMS = [{ id: 'Combat', name: 'Game.Combat', deps: [] }, { id: 'Economy', name: 'Game.Economy', deps: [] },
  { id: 'Hud', name: 'Game.Hud', deps: ['Game.Combat'], laneClass: 'ui-hud' }];
const testClass = (ns, name, { play = false, scene = '' } = {}) => [`namespace ${ns}`, '{', `    public class ${name}`, '    {',
  '        // [Test] class NotThis { }', play ? '        [UnityTest]' : '        [Test]', `        public void ${name}Works() {`,
  scene ? `            SceneManager.LoadScene("${scene}");` : '            var s = "class Fake {";', '        }', '    }', '}', ''].join('\n');
function studio(name, game = {}) {
  const root = path.join(TMP, name);
  put(root, 'studio/game.json', { engines: { unity: { cwd: 'engine/demo' } }, ...game });
  put(root, 'studio/bible/bible.json', { version: 2, systemMap: SYSTEMS });
  fs.cpSync(path.join(REPO, 'engine', '_unity'), path.join(root, 'engine', '_unity'), { recursive: true });
  const dir = path.join(root, 'engine', 'demo');
  scaffoldUnitySystems({ root, name: 'demo', unityDir: dir });
  return { root, dir };
}
const COMBAT_EDIT = Array.from({ length: 8 }, (_, i) => ({ cls: `Rule${i + 1}`, sec: 60 }));
const SCENES = ['Arena', 'Arena', 'Arena', 'Keep', 'Keep', 'Keep', '', '', '', ''];
const COMBAT_PLAY = SCENES.map((scene, i) => ({ cls: `Fight${i + 1}`, sec: 90, scene }));
function combat({ root, dir }) {
  const t = path.join(dir, 'Assets', 'Tests');
  fs.rmSync(path.join(t, 'EditMode', 'Combat', 'CombatTests.cs'));
  fs.rmSync(path.join(t, 'PlayMode', 'Combat', 'CombatPlayTests.cs'));
  for (const x of COMBAT_EDIT) put(t, `EditMode/Combat/${x.cls}.cs`, testClass('Game.Combat.Tests', x.cls));
  for (const x of COMBAT_PLAY) put(t, `PlayMode/Combat/${x.cls}.cs`, testClass('Game.Combat.PlayTests', x.cls, { play: true, scene: x.scene }));
  const rows = (ns, list) => list.map((x) => ({ name: `${ns}.${x.cls}.${x.cls}Works`, seconds: x.sec, cls: `${ns}.${x.cls}` }));
  SH.recordFixtures(root, { engine: 'unity', platform: 'headless', tests: rows('Game.Combat.Tests', COMBAT_EDIT) });
  SH.recordFixtures(root, { engine: 'unity', platform: 'PlayMode', tests: rows('Game.Combat.PlayTests', COMBAT_PLAY) });
}
const S = studio('main');
combat(S);
const synced = LC.syncLanes({ root: S.root });
const doc = () => get(S.root, LC.LANES_REL);
const index = () => CL.laneIndex(doc(), CL.projectAt({ dir: S.dir }));
const big = scan(8, 31.8, 12);
const planFor = (changed, more = {}) => LC.testPlan({ root: S.root, engine: 'unity', dir: S.dir, changed, env: mem(24), machine: big, admit: () => ({ ok: true }), ...more });

// ---------- V1: the machine ----------

await check('V1-LIVE', 'this host is probed and .studio/hardware-profile.json has the frozen shape; a kept free RAM figure is refused', () => {
  const p = HW.saveHardwareProfile({ root: S.root, env: {} });
  const kept = get(S.root, HW.PROFILE_REL);
  const again = HW.saveHardwareProfile({ root: S.root, env: {} });
  const bad = HW.profileProblems({ ...kept, host: { ...kept.host, freeRamGb: 18 } });
  const ram = kept.host.totalRamGb * GB;
  return [!HW.profileProblems(kept).length && kept.host.logicalThreads === os.cpus().length && Math.abs(ram - os.totalmem()) < 0.2 * GB
    && again.savedAt === p.savedAt && bad.length === 1 && HW.profileProblems({ ...kept, derivedEnvelope: { maxDotnetCores: 2 } }).length > 0, { kept, bad }];
});
await check('V1-SIZES', '16, 32 and 64 GB give the expected envelope, and thread lists that do not overlap and stay on the machine', () => {
  const of = [scan(6, 15.8, 6), big, scan(16, 64, 24)].map((machine) => HW.hardwareProfile({ root: TMP, env: {}, machine }));
  const flat = of.map((p) => Object.values(p.coreAllocations).flat());
  return [J(of.map((p) => Object.values(p.derivedEnvelope))) === J([[3, 1, 1, 'high'], [6, 2, 4, 'best-graphics'], [14, 2, 8, 'best-graphics']])
    && flat.every((l, i) => new Set(l).size === l.length && Math.max(...l) < of[i].host.logicalThreads)
    && of.every((p) => p.coreAllocations.dotnetShardPool.length <= p.derivedEnvelope.maxDotnetWorkers), of];
});
await check('V1-WORKER', 'one engine worker counts 5.5 GB, said to be not measured, until the RAM trace holds five samples', () => {
  const root = path.join(TMP, 'trace');
  const trace = (samples) => put(root, '.studio/engine/unity-ram-trace.json', { stages: { play: { samples, p50: 4, p90: 4.8, max: 5 } } });
  const ask = () => { const { host: h } = HW.hardwareProfile({ root, env: {}, machine: big }); return [h.measuredUnityWorkerRamGb, h.workerRamSource]; };
  const none = ask(); trace(4); const few = ask(); trace(5); const five = ask();
  return [J([none, few, five]) === J([[5.5, 'not measured'], [5.5, 'not measured'], [4.8, 'measured']]), { none, few, five }];
});

// ---------- L: the lanes file ----------

await check('L1', 'the Bible\'s systems become lanes with classes, assemblies, tests and dependencies; the file is sound and a second sync changes nothing', () => {
  const by = Object.fromEntries(doc().lanes.map((l) => [l.laneId, l]));
  const named = normalizeSystemMap(SYSTEMS).every((s) => doc().lanes.some((l) => l.asmdefs.includes(s.asmName)));
  return [named && synced.ok && synced.changed && !CF.systemLanesProblems(doc()).length && by.combat.laneClass === 'combat' && by.hud.laneClass === 'ui-hud'
    && by.economy.laneClass === 'economy' && by.hud.dependsOn.includes('combat') && by.combat.testBuckets.playthrough.includes('PlayMode.Game.Combat.PlayTests.*')
    && by.integration.dependsOn.length === doc().lanes.length - 1 && !LC.syncLanes({ root: S.root }).changed, { synced, by }];
});
await check('L2', 'a circle, a folder two lanes own, an unknown lane, class and key are each refused by name; nothing is written over a file that is not sound', () => {
  const edit = (fn) => { const d = structuredClone(doc()); fn(Object.fromEntries(d.lanes.map((l) => [l.laneId, l])), d); return d; };
  const got = [edit((l) => l.combat.dependsOn.push('hud')), edit((l) => l.combat.assetFolders.push('Assets/Art/')), edit((l) => l.combat.dependsOn.push('magic')),
    edit((l) => { l.combat.laneClass = 'fights'; }), edit((l) => { l.combat.owner = 'me'; })].map((d) => CF.systemLanesProblems(d).join('; '));
  const want = [/circle: .*combat -> hud|circle: .*hud -> combat/, /Assets\/Art\/ is owned by/, /"magic", which is not a lane/, /laneClass "fights"/, /owner is not a key/];
  const good = fs.readFileSync(path.join(S.root, LC.LANES_REL), 'utf8');
  put(S.root, LC.LANES_REL, edit((l) => l.combat.dependsOn.push('hud')));
  const held = LC.syncLanes({ root: S.root });
  const same = CF.systemLanesProblems(doc()).length > 0;
  fs.writeFileSync(path.join(S.root, LC.LANES_REL), good);
  return [want.every((re, i) => re.test(got[i])) && !held.ok && !held.changed && same, { got, held }];
});
await check('L3', 'a new system assembly, test assembly, asset folder and code dependency join their lanes; what a person wrote stays', () => {
  const g = studio('grow');
  LC.syncLanes({ root: g.root });
  const mine = get(g.root, LC.LANES_REL);
  mine.lanes.find((l) => l.laneId === 'economy').resourceProfile.cpuWeight = 3;
  put(g.root, LC.LANES_REL, mine);
  const asm = (rel, name, refs, test) => put(g.dir, `${rel}/${name}.asmdef`, { name, rootNamespace: name, references: refs, noEngineReferences: true,
    includePlatforms: test ? ['Editor'] : [], defineConstraints: test ? ['UNITY_INCLUDE_TESTS'] : [] });
  asm('Assets/Systems/Fishing', 'Game.Fishing', ['Game.Core', 'Game.Economy']);
  asm('Assets/Tests/EditMode/Fish2', 'Bait.Checks', ['Game.Fishing'], true);
  fs.mkdirSync(path.join(g.dir, 'Assets', 'Art', 'Combat'), { recursive: true });
  const r = LC.syncLanes({ root: g.root });
  const by = Object.fromEntries(get(g.root, LC.LANES_REL).lanes.map((l) => [l.laneId, l]));
  return [r.changed && by.fishing?.dependsOn.includes('economy') && by.fishing.asmdefs.includes('Bait.Checks') && by.fishing.testBuckets.headless.includes('EditMode.Bait.Checks.*')
    && by.combat.assetFolders.includes('Assets/Art/Combat/') && by.economy.resourceProfile.cpuWeight === 3 && r.notes.some((n) => /not in the Bible/.test(n)), { r, by }];
});
await check('L4', 'a test class in no lane, or outside its assembly\'s namespace, is a problem by name; put right, there is none', () => {
  const ask = () => LC.laneOwnership({ root: S.root, dir: S.dir }).problems;
  const before = ask();
  const stray = path.join(S.dir, 'Assets', 'Tests', 'EditMode', 'Combat', 'Stray.cs');
  fs.writeFileSync(stray, testClass('Elsewhere', 'Stray'));
  put(S.dir, 'Assets/Tests/EditMode/Lost/Lost.asmdef', { name: 'Lost', references: [], includePlatforms: ['Editor'], defineConstraints: ['UNITY_INCLUDE_TESTS'] });
  put(S.dir, 'Assets/Tests/EditMode/Lost/LostTests.cs', testClass('Lost', 'LostTests'));
  const bad = ask();
  fs.rmSync(stray); fs.rmSync(path.join(S.dir, 'Assets', 'Tests', 'EditMode', 'Lost'), { recursive: true });
  return [!before.length && bad.length === 2 && bad.some((x) => /TEST_OUTSIDE_ITS_LANE: Elsewhere\.Stray/.test(x)) && bad.some((x) => /UNOWNED_TEST: Lost\.LostTests/.test(x))
    && !ask().length, { before, bad }];
});
await check('L5', 'tests.* in game.json: wrong figures and an unknown key are named; the plan\'s own values pass', () => {
  const v = (tests) => CF.default.validate({ tests });
  const bad = v({ targetShardMaxMin: 0, splitThresholdRatio: 2, playModeIncluded: 'yes', maxMin: 5 });
  return [bad.length === 4 && !v({ targetShardMaxMin: 10, playModeIncluded: true, splitThresholdRatio: 0.85 }).length && !CF.default.validate({}).length, bad];
});

// ---------- T: the times ----------

await check('T1', 'emaSec is 0.7 of before plus 0.3 of now, p95Sec comes from the samples; a run of some of the tests or at another speed does not move it', () => {
  const root = path.join(TMP, 'times');
  const run = (secs, o = {}) => SH.recordFixtures(root, { engine: 'e', platform: 'headless', tests: secs.map((seconds, i) => ({ name: `A.B.T${i}`, seconds, cls: 'A.B' })), ...o });
  const now = () => SH.timingsOf(root, 'e', 'headless').get('A.B');
  run([60, 40]); const one = now(); run([100, 100]); const two = now();
  run([5]); const part = now(); run([1, 1], { speed: 4 }); const fast = now();
  return [one.emaSec === 100 && two.emaSec === 130 && two.p95Sec === 200 && part.emaSec === 130 && fast.emaSec === 130, { one, two, part, fast }];
});

// ---------- V2, V3: the split ----------

const combatPlan = planFor(null);
const mineOf = (plan, lane) => plan.shards.filter((s) => s.lane === lane);
await check('V2-SPLIT', 'combat, 23 recorded minutes in 18 classes, is three shards of 10 minutes or less, start time included, with no other lane\'s class in them', () => {
  const c = mineOf(combatPlan.plan, 'combat');
  const names = c.flatMap((s) => s.fixtures);
  return [combatPlan.ok && c.length === 3 && c.map((s) => s.id).join() === 'combat#1,combat#2,combat#3' && c.every((s) => s.predictedSec <= 600 && s.basis === 'measured')
    && names.length === 18 && names.every((n) => n.startsWith('Game.Combat.')) && c.reduce((n, s) => n + s.testSec, 0) === 23 * 60
    && mineOf(combatPlan.plan, 'economy').every((s) => s.fixtures.every((n) => n.startsWith('Game.Economy.'))), { why: combatPlan.why, c }];
});
await check('V2-SCENE', 'the classes of one scene are in one shard, unless together they are over the limit', () => {
  const c = mineOf(combatPlan.plan, 'combat');
  const homes = (list) => new Set(list.map((n) => c.findIndex((s) => s.fixtures.includes(`Game.Combat.PlayTests.${n}`)))).size;
  const wide = SH.planShards({ fixtures: Array.from({ length: 6 }, (_, i) => ({ name: `L.T${i}`, lane: 'l', platform: 'PlayMode', runner: 'engine', scene: 'One', sec: 200 })) });
  return [homes(['Fight1', 'Fight2', 'Fight3']) === 1 && homes(['Fight4', 'Fight5', 'Fight6']) === 1 && wide.shards.every((s) => s.predictedSec <= 600) && wide.shards.length === 3, { c, wide }];
});
await check('V2-OVERSIZED', 'one class over 10 measured minutes gets a shard of its own and OVERSIZED_TEST_FIXTURE with its name and time; a guess gives none', () => {
  const f = (name, sec) => ({ name, lane: 'l', platform: 'PlayMode', runner: 'engine', sec });
  const r = SH.planShards({ fixtures: [f('L.Long', 700), f('L.A', 300), f('L.B', 300)] });
  const guess = SH.planShards({ fixtures: [f('L.New')], cfg: { ...CF.TEST_DEFAULTS, defaultPlayModeSec: 900 } });
  const w = r.warnings[0];
  const long = r.shards.find((s) => s.fixtures.includes('L.Long'));
  return [r.warnings.length === 1 && w.code === 'OVERSIZED_TEST_FIXTURE' && w.fixture === 'L.Long' && w.measuredSec === 700 && long.fixtures.length === 1 && long.oversized
    && r.shards.filter((s) => s !== long).every((s) => s.predictedSec <= 600) && !guess.warnings.length, { r, guess }];
});
await check('V2-COLD', 'with nothing recorded a lane still splits, on the default times, and every shard says "not measured"', () => {
  const fixtures = Array.from({ length: 12 }, (_, i) => ({ name: `L.T${i}`, lane: 'l', platform: 'PlayMode', runner: 'engine' }));
  const r = SH.planShards({ fixtures });
  return [r.shards.length > 1 && r.notMeasured === 12 && r.shards.every((s) => s.basis === 'not measured' && s.unmeasured.length === s.fixtures.length), r];
});
await check('V2-STEADY', 'when times drift the classes stay in their shards; when a shard would pass the limit they move', () => {
  const f = (secs) => secs.map((sec, i) => ({ name: `L.T${i}`, lane: 'l', platform: 'EditMode', runner: 'headless', sec }));
  const key = (r) => J(r.shards.map((s) => s.fixtures).sort());
  const a = SH.planShards({ fixtures: f([300, 290, 200, 190, 100, 90]) });
  const drift = f([300, 290, 190, 200, 100, 90]);
  const kept = SH.planShards({ fixtures: drift, prev: a.shards });
  const moved = SH.planShards({ fixtures: f([500, 90, 90, 90, 90, 200]), prev: a.shards });
  return [key(kept) === key(a) && key(SH.planShards({ fixtures: drift })) !== key(a) && moved.shards.every((s) => s.predictedSec <= 600), { a, kept, moved }];
});
await check('V3-ONCE', 'every selected class is in exactly one shard: the demo project, and 300 made-up suites; a dropped, repeated or lane-less class is caught', () => {
  const all = CL.fixturesIn(index()).fixtures.map((f) => f.name);
  const demo = SH.cardinality(combatPlan.plan.shards, all);
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const bad = [];
  for (let k = 0; k < 300; k += 1) {
    const fixtures = Array.from({ length: 1 + rnd(60) }, (_, i) => {
      const play = rnd(2) === 1;
      return { name: `L${rnd(4)}.C${i}${i > 0 && rnd(9) === 0 ? '.Sub' : ''}`, lane: `lane${rnd(4)}`, platform: play ? 'PlayMode' : 'EditMode',
        runner: play || rnd(3) === 0 ? 'engine' : 'headless', scene: play && rnd(2) ? `S${rnd(5)}` : null, sec: rnd(6) ? rnd(700) : undefined };
    });
    const r = SH.planShards({ fixtures });
    const lane = new Map(fixtures.map((f) => [f.name, f.lane]));
    if (!r.ok || !SH.cardinality(r.shards, fixtures.map((f) => f.name)).ok || r.shards.some((s) => s.fixtures.some((n) => lane.get(n) !== s.lane))
      || r.shards.some((s) => s.predictedSec > 600 && s.fixtures.length > 1)) bad.push({ k, r });
  }
  const [first, ...rest] = combatPlan.plan.shards;
  const caught = [SH.cardinality(rest, all), SH.cardinality([first, first, ...rest], all)];
  const none = SH.planShards({ fixtures: [{ name: 'A.B', lane: null, platform: 'EditMode', runner: 'headless' }] });
  return [demo.ok && all.length > 20 && !bad.length && caught.every((c) => !c.ok) && !none.ok && /UNOWNED_TEST: A\.B/.test(none.problems[0]), { demo, bad: bad.slice(0, 1), caught, none }];
});

// ---------- V4: what runs at once ----------

/** The most runs of these that overlap. */
const peak = (runs) => Math.max(0, ...runs.map((r) => runs.filter((o) => o.start <= r.start && o.end > r.start).length));
await check('V4-CEILINGS', 'on 16, 32 and 64 GB no more gates and test workers run at once than the profile and the free RAM allow; one gate is one engine session', () => {
  const shards = [...combatPlan.plan.shards, ...Array.from({ length: 20 }, (_, i) => ({ id: `x#${i}`, lane: 'x', runner: 'headless', platforms: ['EditMode'], predictedSec: 60 + i, testSec: 60 + i, bootSec: 0, fixtures: [`X.T${i}`] }))];
  const run = (machine, freeRamGb, ok = true, dotnetGb = 4) => { const profile = HW.hardwareProfile({ root: TMP, env: {}, machine }); return { profile, r: SH.schedule({ shards, profile, secondGate: { ok, why: 'low' }, freeRamGb, dotnetGb }) }; };
  const all = [run(scan(6, 15.8, 6), 12), run(big, 28), run(scan(16, 64, 24), 60), run(big, 28, false), run(big, 28, true, 0.5)];
  const held = all.map(({ profile: p, r }) => {
    const e = p.derivedEnvelope;
    const ids = shards.map((s) => s.id).sort();
    const ran = [...r.engine.flatMap((x) => x.shards || [x.shard]), ...r.headless.map((x) => x.shard)].sort();
    return r.ok && peak(r.engine) <= e.maxParallelUnityGates && peak(r.headless) <= e.maxDotnetWorkers && J(ids) === J(ran)
      && r.engine.every((x) => x.args[0] === '-job-worker-count' && Number(x.args[1]) < Math.max(2, x.cores.length)) && r.headless.every((x) => /^-m:\d+$/.test(x.args[0]));
  });
  return [held.every(Boolean) && all.map((x) => x.r.gates).join() === '1,2,2,1,2' && all[4].r.dotnetWorkers === 6 && all[0].r.engine.length === 1 && peak(all[1].r.engine) === 2
    && all[1].r.engine[0].start === 0 && all[2].r.headless.length === shards.filter((s) => s.runner === 'headless').length, { held, all: all.map((x) => x.r) }];
});
await check('V4-RAM', 'free RAM that is short or not known schedules nothing; with no room beside the engine run the headless shards wait for it', () => {
  const profile = HW.hardwareProfile({ root: TMP, env: {}, machine: big });
  const ask = (freeRamGb) => SH.schedule({ shards: combatPlan.plan.shards, profile, freeRamGb });
  const [none, low, tight] = [ask(null), ask(6), ask(9)];
  return [none.reason === 'unknown_ram' && low.reason === 'low_ram' && tight.ok && tight.headless.every((h) => h.start >= tight.engine[0].end) && ask(20).headless[0].start === 0, { none, low, tight }];
});
await check('V4-LIVE', 'a second gate is refused within a second when free RAM drops under 10 GB though the profile was just kept, and at 15 GB of disk (DISK_BELOW_SECOND_GATE_FLOOR)', () => {
  put(S.root, 'studio/game.json', { ...get(S.root, 'studio/game.json'), disk: { minFreeGb: 10 } });
  HW.saveHardwareProfile({ root: S.root, env: {}, machine: big });
  const ask = (ram, gb) => admissionDecision({ kind: 'second-gate', root: S.root, silent: true, statfs: disk(gb), newWorktrees: 1,
    env: { ...mem(ram), STUDIO_TEST_MACHINE: J(big) } });
  const fit = ask(18, 60);
  const t0 = Date.now();
  const drop = ask(4.4, 60);
  const ms = Date.now() - t0;
  const full = ask(18, 15);
  const runs = planFor(null, { admit: () => drop }).schedule;
  return [fit.ok && drop.reason === 'RAM_BELOW_SECOND_GATE_FLOOR' && ms < 1000 && full.reason === 'DISK_BELOW_SECOND_GATE_FLOOR' && runs.gates === 1, { fit, drop, ms, full, runs }];
});
await check('V4-CAPS', 'the builder and test worker ceilings: the fourth of four builders starts and the fifth waits; the owner\'s figure wins; planning work takes no place', () => {
  const ask = (active, more = {}) => HW.agentRoom({ root: S.root, env: {}, role: 'builder', active, machine: big, ...more });
  const own = path.join(TMP, 'own');
  put(own, 'studio/game.json', { hardware: { maxConcurrentSubagents: 6, maxDotnetWorkers: 2 } });
  return [ask(3).ok && ask(4).reason === 'agent_cap' && HW.agentRoom({ root: own, env: {}, role: 'builder', active: 5, machine: big }).ok && ask(4, { role: 'producer' }) === null
    && HW.dotnetCap({ root: own, env: {}, machine: big }).max === 2 && HW.dotnetCap({ root: S.root, env: {}, machine: big }).max === 6
    && HW.agentCap({ root: S.root, env: { STUDIO_MACHINE_SCAN: 'off' } }).max === null, { three: ask(3), four: ask(4) }];
});

// ---------- V5, R: a change, and the real rules check's selection ----------

const COMBAT_FILE = 'Assets/Systems/Combat/CombatLogic.cs';
await check('V5-ONE-LANE', 'a change in combat reaches combat and what depends on it, not economy; a test file alone reaches its own lane', () => {
  const ix = index();
  const a = CL.affectedLanes(ix, [COMBAT_FILE]);
  const plan = planFor([COMBAT_FILE]).plan;
  const t = CL.affectedLanes(ix, ['Assets/Tests/EditMode/Combat/Rule1.cs']);
  const eco = CL.affectedLanes(ix, ['Assets/Systems/Economy/EconomyLogic.cs']);
  return [!a.all && J([...a.lanes].sort()) === J(['combat', 'hud', 'integration']) && plan.shards.every((s) => a.lanes.includes(s.lane)) && plan.shards.length >= 4
    && J(t.lanes) === J(['combat']) && !eco.lanes.includes('combat') && eco.lanes.includes('economy'), { a, t, eco }];
});
await check('V5-FAIL-CLOSED', 'project settings, packages, a file in no lane and an unknown change run every lane; a core change does too', () => {
  const ix = index();
  const ask = (c) => CL.affectedLanes(ix, c);
  const all = [['ProjectSettings/GraphicsSettings.asset'], ['Packages/manifest.json'], [COMBAT_FILE, 'Assets/New/Thing.cs'], null, []].map(ask);
  const core = ask(['Assets/Game/StudioBridge.cs']);
  return [all.every((a) => a.all && /^ALL_LANES/.test(a.why)) && ['combat', 'economy', 'hud'].every((l) => core.lanes.includes(l)), { all, core }];
});
await check('V5-UNDECLARED', 'a test that compiles against another lane\'s code runs when that code changes, though dependsOn does not say so', () => {
  const f = path.join(S.dir, 'Assets/Tests/EditMode/Economy/Game.Economy.Tests.asmdef');
  const was = fs.readFileSync(f, 'utf8');
  const j = JSON.parse(was);
  fs.writeFileSync(f, J({ ...j, references: [...j.references, 'Game.Combat'] }));
  const a = CL.affectedLanes(index(), [COMBAT_FILE]);
  fs.writeFileSync(f, was);
  return [a.lanes.includes('economy') && !doc().lanes.find((l) => l.laneId === 'economy').dependsOn.includes('combat'), a];
});

const git = (...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: S.dir, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  return r.stdout.trim();
};
git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'project');
const engineCfg = { rules: { test: 'dotnet test t', focus: { test: 'dotnet test t --filter "{filter}"' } } };
const compile = (cfg = engineCfg) => LC.laneConfig(cfg, { root: S.root, engine: 'unity', repo: S.dir, ref: 'HEAD' });
const rulesOf = (cfg) => ER.rulesConfig('unity', { root: S.root, env: {}, repo: S.dir, ref: 'HEAD', engineCfg: compile(cfg) });
/** Six recorded combat classes over ten minutes each way, so that the headless lane splits. */
const slow = COMBAT_EDIT.map((x) => ({ name: `Game.Combat.Tests.${x.cls}.${x.cls}Works`, seconds: 200, cls: `Game.Combat.Tests.${x.cls}` }));

await check('R1', 'the real rules check picks combat\'s shards and its dependents\' for a combat change, economy\'s for its own, and everything for project settings', () => {
  SH.recordFixtures(S.root, { engine: 'unity', platform: 'headless', tests: slow });
  SH.recordFixtures(S.root, { engine: 'unity', platform: 'headless', tests: slow });
  SH.recordFixtures(S.root, { engine: 'unity', platform: 'headless', tests: slow });
  const cfg = rulesOf();
  const pick = (p) => ER.rulesSelection({ changed: [p], cfg });
  const [c, e, all] = [pick(COMBAT_FILE), pick('Assets/Systems/Economy/EconomyLogic.cs'), pick('ProjectSettings/GraphicsSettings.asset')];
  const plain = ER.rulesSelection({ changed: [COMBAT_FILE], cfg: ER.rulesConfig('unity', { root: S.root, env: {}, repo: S.dir, ref: 'HEAD', engineCfg }) });
  const combatParts = c.filters.filter((f) => /Game\.Combat/.test(f)).length;
  return [c.mode === 'focus' && combatParts >= 2 && c.parts.length === c.filters.length && c.filters.some((f) => /Game\.Hud/.test(f)) && !c.filters.some((f) => /Economy/.test(f))
    && e.mode === 'focus' && !e.filters.some((f) => /Combat/.test(f)) && all.mode === 'full'
    && (wired('harness/engine-rules.mjs', 'laneConfig') || plain.mode === 'full'), { c, e, all: all.why, bad: cfg.focusBad }];
});
await check('R2', 'the filters take every headless test of the project exactly once, a class nobody has timed and a test no lane names included', () => {
  const cfg = rulesOf();
  const filters = [...cfg.focus.map.map((m) => m.filter), cfg.shards.rest];
  const known = CL.fixturesIn(index()).fixtures.filter((f) => f.runner === 'headless').map((f) => `${f.name}.Works`);
  const tests = [...known, 'Game.Combat.Tests.BrandNew.Works', 'Game.Combat.Tests.Deep.Er.New.Works', 'Tools.Odd.Works'];
  const n = tests.map((t) => [t, filters.filter((f) => ER.filterTakes(f, t)).length]);
  return [n.length > 12 && n.every(([, c]) => c === 1) && new Set(filters).size === filters.length, { n: n.filter(([, c]) => c !== 1), filters }];
});
await check('R3', 'Play Mode gets its map as well: a combat change picks combat\'s and the dependents\' play tests, project settings the whole stage', () => {
  const cfg = compile();
  const pick = (p) => ER.playSelection({ changed: [p], cfg });
  const [c, all] = [pick(COMBAT_FILE), pick('Packages/manifest.json')];
  return [c.mode === 'focus' && c.filter.split(';').includes('Game.Combat.PlayTests') && !/Economy/.test(c.filter) && all.mode === 'full', { c, all }];
});
await check('R4', 'a map the studio wrote is left as it is; no lanes file, or one that is not sound, leaves the settings as they were', () => {
  const own = { rules: { focus: { test: 'x {filter}', map: [{ match: '^A', filter: 'A' }] } }, play: { focus: { skip: ['x'] } } };
  const f = path.join(S.root, LC.LANES_REL);
  const good = fs.readFileSync(f, 'utf8');
  const mine = compile(own) === own;
  fs.writeFileSync(f, '{ "lanes": [');
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  const broken = compile() === engineCfg;
  fs.rmSync(f);
  const none = compile() === engineCfg;
  fs.writeFileSync(f, good);
  return [mine && broken && none && compile() !== engineCfg, { mine, broken, none }];
});

// ---------- W: the mandatory gates ----------

async function wiredCheck(id, what, rel, word, fn) {
  if (wired(rel, word)) { await check(id, what, fn); return; }
  count.skip += 1;
  console.log(`SKIP ${id}: ${what}: not run, ${rel} does not call ${word} yet (the lead applies the wiring)`);
}
await wiredCheck('W1', 'a session start makes the lanes, warns and lets the session in; at the builder ceiling it is refused with agent_cap', 'harness/pipelines/lane-hardware/core.mjs', 'lanesAtStart', () => {
  const g = studio('start', { disk: { minFreeGb: 0 }, hardware: { maxConcurrentSubagents: 2 } });
  const ask = (activeBuilders) => admissionDecision({ kind: 'session', root: g.root, role: 'builder', key: 'b', env: mem(24), statfs: disk(90), activeBuilders, emit: () => {}, deps: { launchGuard: null } });
  const dry = admissionDecision({ kind: 'session', root: g.root, role: 'builder', env: mem(24), statfs: disk(90), silent: true, deps: { launchGuard: null } });
  const before = fs.existsSync(path.join(g.root, LC.LANES_REL));
  const [go, no] = [ask(1), ask(2)];
  return [dry.ok && !before && go.ok && fs.existsSync(path.join(g.root, LC.LANES_REL)) && !no.ok && no.reason === 'agent_cap', { dry, before, go, no }];
});
await wiredCheck('W2', 'the parts of a rules check at once stay under hardware.maxDotnetWorkers', 'harness/rules-parts.mjs', 'dotnetCap', async () => {
  const { splitPlan } = await imp('harness/rules-parts.mjs');
  const p = splitPlan({ splitMax: 40 }, { env: { ...mem(60), STUDIO_TEST_MACHINE: J(big) } });
  return [p.max === 6 && /maxDotnetWorkers/.test(p.why), p];
});
await wiredCheck('W3', 'a rules run\'s result file reaches the times by the real reader', 'harness/rules-times.mjs', 'recordFixtures', async () => {
  const { recordTimes } = await imp('harness/rules-times.mjs');
  const root = path.join(TMP, 'trx');
  put(root, 'studio/game.json', { engines: { unity: { rules: { times: 'out.xml' } } } });
  put(root, 'out.xml', '<testsuite><testcase classname="A.B" name="T1" time="12.5"/><testcase classname="A.B" name="T2" time="7.5"/></testsuite>');
  recordTimes(root, 'unity', { dir: root, since: Date.now() - 5000 });
  const t = SH.timingsOf(root, 'unity', 'headless').get('A.B');
  return [t?.emaSec === 20 && t.tests === 2, t];
});
await wiredCheck('W4', 'rulesConfig itself, with no lane setting in game.json, comes back with the lanes\' map and shards', 'harness/engine-rules.mjs', 'laneConfig', () => {
  const cfg = ER.rulesConfig('unity', { root: S.root, env: {}, repo: S.dir, ref: 'HEAD', engineCfg });
  return [cfg.focus?.map.length > 3 && cfg.shards?.keep === 'reads' && cfg.focus.split === true, cfg];
});

fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 4 });
console.log(`\nV4-03 verify summary: ${count.pass}/${count.pass + count.fail} PASS${count.skip ? ` (${count.skip} not run: wiring)` : ''}`);
process.exit(count.fail ? 1 : 0);
