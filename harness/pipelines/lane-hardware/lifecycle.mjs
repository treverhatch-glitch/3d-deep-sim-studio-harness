#!/usr/bin/env node
/**
 * harness/pipelines/lane-hardware/lifecycle.mjs — a system lane from the idea to its test runs (studio/system-lanes.json).
 *   syncLanes({ root })        planned: a lane for each system of the Bible; built: each new assembly, test bucket, asset
 *                              folder and dependency joins its lane. What a person wrote in the file is never taken out.
 *   lanesAtStart({ root })     that, at a session start (at most every 15 minutes); it reports and never refuses
 *   laneConfig(cfg, ...)       tested: the engine's rules check and Play Mode stage get their focus map and shards from
 *                              the lanes and the recorded times. A map the studio wrote itself is left alone
 *   laneOwnership({ root, dir })   the test classes of a project that no lane would run
 *   node harness/pipelines/lane-hardware/lifecycle.mjs [--engine <x>] [--changed a,b] [--json]    the plan now; reads only
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../../event.mjs';
import { readJson, withFileLock, writeJson } from '../../fsafe.mjs';
import { mtimeMs } from '../../helpers.mjs';
import { LANE_CLASSES, laneCycle, systemLanesProblems, testsOf } from '../../config-schemas/lanes.mjs';
import { hardwareProfile, saveHardwareProfile } from '../../hardware-profile.mjs';
import { liveFreeRamGb } from '../../machine-headroom.mjs';
import { scanOff } from '../../machine.mjs';
import { affectedLanes, affectsLane, fixturesIn, laneIndex, projectAt } from './classifier.mjs';
import { planShards, schedule, timingsOf } from './sharding.mjs';

export const LANES_REL = 'studio/system-lanes.json';
const SHARDS_REL = '.studio/lane-shards.json';
const STAMP_REL = '.studio/cache/lanes-sync.json';
const SYNC_MS = 15 * 60000;
const CORE = 'core-sim';
const JOIN = 'integration';
const gameOf = (root) => readJson(path.join(root, 'studio', 'game.json'), null) || {};
const say = (line) => process.stderr.write(`[lanes] ${line}\n`);

/** A system's class by its words, when the Bible does not say it (laneClass). */
const WORDS = [['economy', /econom|shop|trade|market|currency|craft/i], ['combat', /combat|weapon|damage|battle/i],
  ['ai-agents', /\bai\b|agent|enem|npc|behaviou?r/i],
  ['world-nav', /world|nav|map|terrain|path/i], ['ui-hud', /\bui\b|hud|menu|interface/i], ['audio-vo', /audio|voice|music|sound/i],
    ['art-vfx', /vfx|art\b|effect/i]];
const classFor = (s, id) => (LANE_CLASSES.includes(s?.laneClass) ? s.laneClass
  : WORDS.find(([, re]) => re.test(`${id} ${s?.scope || ''}`))?.[0] || 'gameplay');
const idOf = (short) => short.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function laneOf(laneId, laneClass, o = {}) {
  return { laneId, laneClass, systemId: null, asmdefs: [], dependsOn: [], assetFolders: [],
    testBuckets: { headless: [], playthrough: [] },
    resourceProfile: { cpuWeight: 1, ramReserveGb: 5.5, requiresUnity: true }, ...o };
}
/** The lanes every game has: what all systems build on, the asset families, and the tests that span systems. */
const BASE = () => [laneOf(CORE, 'core-sim', { asmdefs: ['Game.Core', 'Sim', 'SimTests', 'Game'] }),
  laneOf('art-vfx', 'art-vfx', { assetFolders: ['Assets/Art/'] }),
  laneOf('audio-vo', 'audio-vo', { asmdefs: ['StudioAudio'], assetFolders: ['Assets/Audio/'] }),
  laneOf(JOIN, 'integration', { assetFolders: ['Assets/Scenes/'] })];
/**
 * A system map entry's assembly and what it depends on, named as scripts/scaffold-unity-systems.mjs names them. That file
 * is not imported: it loads the engine's tools, which wait on harness/engine.mjs when that starts a project.
 */
function systemOf(raw) {
  const asm = (n) => { const t = String(n || '').trim().replace(/[^A-Za-z0-9_.]/g, ''); return !t || t.includes('.') ? t : `Game.${t}`; };
  const deps = typeof raw === 'string' ? [] : raw?.dependsOn || raw?.deps || raw?.references || [];
  return { asmName: asm(typeof raw === 'string' ? raw : raw?.name || raw?.id), deps: deps.map(asm) };
}
const add = (list, x) => { if (!list.includes(x)) list.push(x); };

/** The lanes of a Bible's system map laid over the ones there are: a lane that exists keeps what it says. Pure. */
export function seedLanes(systemMap, doc = null) {
  const lanes = structuredClone(doc?.lanes || []);
  const has = (id) => lanes.some((l) => l.laneId === id);
  const systems = (Array.isArray(systemMap) ? systemMap : []).map((raw) => ({ raw, sys: systemOf(raw) })).filter((x) => x.sys.asmName);
  const laneFor = (asm) => (asm === 'Game.Core' ? CORE : idOf(asm.split('.').pop()));
  const known = new Set(systems.map((x) => laneFor(x.sys.asmName)));
  for (const l of BASE()) if (!has(l.laneId)) lanes.push(l);
  for (const { raw, sys } of systems) {
    const id = laneFor(sys.asmName);
    if (has(id) || !id) continue;
    lanes.push(laneOf(id, classFor(raw, id), { systemId: String(raw.id || raw.name || raw),
      asmdefs: [sys.asmName, `${sys.asmName}.Tests`, `${sys.asmName}.PlayTests`],
      dependsOn: [...new Set([CORE, ...sys.deps.map(laneFor).filter((d) => known.has(d) && d !== id)])],
      assetFolders: Array.isArray(raw.assetFolders) ? raw.assetFolders : [],
      testBuckets: { headless: [`EditMode.${sys.asmName}.Tests.*`], playthrough: [`PlayMode.${sys.asmName}.PlayTests.*`] } }));
  }
  const join = lanes.find((l) => l.laneId === JOIN);
  for (const l of lanes) if (l !== join && !l.dependsOn.includes(JOIN)) add(join.dependsOn, l.laneId);
  return { schemaVersion: '1.0.0', lanes };
}

/** New system assemblies get a lane of their own; a test assembly or a named part joins the lane it belongs to. */
function growAssemblies(next, project, notes) {
  let index = laneIndex(next, project);
  for (const n of project.nodes.filter((x) => !x.test && x.name.startsWith('Game.') && !index.laneOfAsm.get(x.name))) {
    const id = idOf(n.name.split('.').pop());
    const lane = next.lanes.find((l) => l.laneId === id);
    if (lane) add(lane.asmdefs, n.name);
    else {
      next.lanes.push(laneOf(id, classFor(null, id), { asmdefs: [n.name], dependsOn: [CORE] }));
      add(next.lanes.find((l) => l.laneId === JOIN).dependsOn, id);
      notes.push(`${n.name} is in no lane and not in the Bible's system map: it has its own lane "${id}" now`);
    }
    index = laneIndex(next, project);
  }
  for (const n of project.nodes) { const id = index.laneOfAsm.get(n.name); if (id) add(index.lanes.get(id).asmdefs, n.name); }
  for (const t of index.tests.filter((x) => x.lane)) {
    add(index.lanes.get(t.lane).testBuckets[t.platform === 'EditMode' ? 'headless' : 'playthrough'], `${t.platform}.${t.ns}.*`);
  }
  for (const name of index.unowned) notes.push(`the test assembly ${name} is in no lane: name it in ${LANES_REL}`);
  return index;
}

/** What a lane's code compiles against is a dependency of the lane, unless it would close a circle (then it is said). */
function growEdges(next, index, notes) {
  const { project, laneOfAsm, lanes } = index;
  const at = new Map(project.nodes.flatMap((n) => [[n.name, n.name], [`GUID:${n.guid}`.toLowerCase(), n.name]]));
  for (const n of project.nodes.filter((x) => !x.test && laneOfAsm.get(x.name))) {
    const from = lanes.get(laneOfAsm.get(n.name));
    for (const r of n.refs) {
      const to = laneOfAsm.get(at.get(r) || at.get(r.toLowerCase()));
      if (!to || to === from.laneId || from.dependsOn.includes(to)) continue;
      from.dependsOn.push(to);
      if (!laneCycle(next.lanes)) continue;
      from.dependsOn.pop();
      const still = 'their tests are still chosen by what they compile against';
      notes.push(`${n.name} uses the lane "${to}", which depends on "${from.laneId}": ${still}`);
    }
  }
}

const FAMILY = [['audio-vo', /^(?:audio|voice|music|sfx|sound)/i],
  ['art-vfx', /^(?:art|material|model|texture|vfx|rendering|shader|sprite|animation)/i], [JOIN, /^(?:scenes|prefabs)/i]];
/** A new asset folder joins the system it is named after, else its asset family. */
function growFolders(next, project) {
  const list = project.folders || ((rel) => {
    const d = path.join(project.dir, rel);
    return fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  });
  const owned = (f) => next.lanes.some((l) => l.assetFolders.includes(f));
  for (const top of list('Assets')) {
    const family = FAMILY.find(([, re]) => re.test(top))?.[0];
    const lane = family && next.lanes.find((l) => l.laneId === family);
    if (!lane) continue;
    if (!owned(`Assets/${top}/`)) lane.assetFolders.push(`Assets/${top}/`);
    for (const sub of list(`Assets/${top}`)) {
      const own = next.lanes.find((l) => l.systemId !== null && l.laneId === idOf(sub));
      if (own && !owned(`Assets/${top}/${sub}/`)) own.assetFolders.push(`Assets/${top}/${sub}/`);
    }
  }
}

/** The lanes grown by what the project holds now: { doc, notes }. Pure but for the folder names it lists. */
export function growLanes(doc, project) {
  const next = structuredClone(doc);
  const notes = [];
  if (!next.lanes.some((l) => l.laneId === JOIN) || !next.lanes.some((l) => l.laneId === CORE)) return { doc: next,
    notes: [`${LANES_REL} has no ${CORE} or ${JOIN} lane: it is not grown`] };
  growEdges(next, growAssemblies(next, project, notes), notes);
  if (project.dir || project.folders) growFolders(next, project);
  return { doc: next, notes };
}

/** This studio's project folder: the engine's own folder in game.json, else engine/<game>; null when there is none yet. */
export function projectDirOf(root, engine = null) {
  const engines = gameOf(root).engines || {};
  const set = (engine ? [engines[engine]] : Object.values(engines)).flatMap((e) => [e?.cwd, e?.folder])
    .filter((d) => typeof d === 'string' && d.trim());
  const base = path.join(root, 'engine');
  const own = fs.existsSync(base) ? fs.readdirSync(base).filter((n) => !/^[_.]/.test(n)).sort().map((n) => path.join('engine', n)) : [];
  return [...set, ...own].map((d) => path.resolve(root, d)).find((d) => fs.existsSync(path.join(d, 'Assets'))) || null;
}

const lanesFile = (root) => path.join(root, LANES_REL);
/** The file as it is: { doc, problems }. doc null: there is none. */
function readLanes(root) {
  if (!fs.existsSync(lanesFile(root))) return { doc: null, problems: [] };
  const doc = readJson(lanesFile(root), null);
  return { doc, problems: systemLanesProblems(doc) };
}

/** Seeds and grows the file: { ok, changed, lanes, problems, notes, why }. With a problem nothing is written. */
export function syncLanes({ root = REPO_ROOT, dir = projectDirOf(root), bible } = {}) {
  const none = (why, problems = []) => ({ ok: !problems.length, changed: false, lanes: 0, problems, notes: [], why });
  const b = bible === undefined ? readJson(path.join(root, 'studio', 'bible', 'bible.json'), null) : bible;
  if (!fs.existsSync(lanesFile(root)) && !b?.systemMap?.length) return none('the Bible has no system map yet');
  return withFileLock('system-lanes', () => {
    const was = readLanes(root);
    if (was.problems.length) return none(`${LANES_REL} is not sound`, was.problems);
    let next = seedLanes(b?.systemMap, was.doc);
    const project = dir ? projectAt({ dir }) : null;
    const grown = project?.ok ? growLanes(next, project) : { doc: next, notes: dir ? [`${dir}: ${project.why}`] : [] };
    next = grown.doc;
    const problems = systemLanesProblems(next);
    if (problems.length) return none('the lanes the Bible and the project give are not sound', problems);
    const changed = JSON.stringify(next) !== JSON.stringify(was.doc);
    if (changed) writeJson(lanesFile(root), next);
    return { ok: true, changed, lanes: next.lanes.length, problems: [], notes: grown.notes, why: '' };
  }, { dir: path.join(root, '.studio', 'locks') });
}

/** The session start's stage: { ok: true, warn, data }. The lanes and the kept machine profile are brought up to date. */
export function lanesAtStart({ root = REPO_ROOT, env = process.env, now = Date.now() } = {}) {
  const file = path.join(root, STAMP_REL);
  const seen = ['studio/bible/bible.json', LANES_REL].map((f) => mtimeMs(path.join(root, f))).join();
  const was = readJson(file, null);
  if (was?.seen === seen && now - was.at < SYNC_MS && now >= was.at) return { ok: true, data: { kept: true } };
  try {
    if (!scanOff(env)) saveHardwareProfile({ root, env, now });
    const r = syncLanes({ root });
    const after = ['studio/bible/bible.json', LANES_REL].map((f) => mtimeMs(path.join(root, f))).join();
    writeJson(file, { seen: after, at: now });
    const warn = [...r.problems, ...r.notes];
    return { ok: true, ...(warn.length ? { warn } : {}), data: { lanes: r.lanes, changed: r.changed } };
  } catch (err) { return { ok: true, warn: [`the system lanes were not brought up to date: ${err.message}`] }; }
}

/** Beside the interview's system map question: what lanes the answers give. */
export const interviewStep = Object.freeze({
  id: 'lanes',
  items: Object.freeze(['systemMap']),
  notes({ root = REPO_ROOT } = {}) {
    const map = readJson(path.join(root, 'studio', 'bible', 'bible.json'), null)?.systemMap || [];
    const lanes = seedLanes(map, readLanes(root).doc).lanes;
    return ['each system gets its own lane: code, assets and tests together, tested apart from the others',
      `lanes now: ${lanes.map((l) => `${l.laneId} (${l.laneClass})`).join(', ')}`,
      `a system may say its lane: "laneClass" (${LANE_CLASSES.join(', ')}), "assetFolders", "deps"`];
  },
});

/** The lanes as they stand for a project, grown in memory: { index } or { why }. Nothing is written. */
function laneView(root, project) {
  const { doc, problems } = readLanes(root);
  if (!doc) return { why: problems[0] || `there is no ${LANES_REL}` };
  if (problems.length) return { why: `${LANES_REL}: ${problems[0]}`, bad: true };
  if (!project.ok) return { why: project.why };
  return { index: laneIndex(growLanes(doc, project).doc, project, { shards: gameOf(root).shards }) };
}

/** The test classes of a project folder no lane would run: { problems, warnings } (the lane check's shape). */
export function laneOwnership({ root = REPO_ROOT, dir }) {
  const v = laneView(root, projectAt({ dir }));
  if (!v.index) return { problems: [], warnings: v.bad ? [v.why] : [] };
  return { problems: fixturesIn(v.index).problems, warnings: [] };
}

// ---------- the test runs ----------

const takes = (name) => `FullyQualifiedName~${name}.`;
const leaves = (name) => `FullyQualifiedName!~${name}.`;
const SAFE = /^[A-Za-z_][A-Za-z0-9_.+]*$/;
const LONGEST = 6000; // a Windows command line holds 8191 characters

/**
 * The filters of one lane's headless tests: one, or one a shard. The last names no class: it takes the lane's tests less the
 * classes of the other shards, so a class nobody has timed, or one a branch adds, always runs, and none runs twice.
 */
function laneFilters({ mine, others, timed, cfg, prev, lane }) {
  const under = (p) => (x) => x.startsWith(`${p}.`);
  const whole = (less) => mine.map((p) => [takes(p), ...others.filter(under(p)).map(leaves),
    ...less.filter(under(p)).map(leaves)].join('&')).join('|');
  const inLane = (c) => mine.includes([...mine, ...others].filter((p) => under(p)(c)).sort((a, b) => b.length - a.length)[0]);
  const fixtures = [...timed].filter(([c]) => SAFE.test(c) && inLane(c))
    .map(([name, t]) => ({ name, lane, platform: 'EditMode', runner: 'headless', sec: t.emaSec }));
  const plan = planShards({ fixtures, cfg, prev });
  for (const w of plan.warnings) say(w.line);
  const byLoad = [...plan.shards].sort((a, b) => b.predictedSec - a.predictedSec);
  const named = byLoad.slice(0, -1);
  const filters = [...named.map((s) => s.fixtures.map(takes).join('|')), whole(named.flatMap((s) => s.fixtures))];
  if (filters.some((f) => f.length > LONGEST)) {
    say(`${lane}: its shards name too many classes for one command line: it runs as one`);
    return { filters: [whole([])], shards: [] };
  }
  return { filters, shards: plan.shards };
}

function rulesFrom({ root, engine, index, rules }) {
  const { tests, project } = index;
  const head = tests.filter((t) => t.runner === 'headless' && t.lane);
  const clash = head.find((t) => head.some((o) => o.lane !== t.lane && o.ns === t.ns));
  if (clash) return { why: `the namespace ${clash.ns} is in two lanes` };
  if (!head.length) return { why: 'no lane has a headless test assembly' };
  const kept = readJson(path.join(root, SHARDS_REL), null)?.[engine] || [];
  const timed = timingsOf(root, engine, 'headless');
  const cfg = testsOf(gameOf(root));
  const map = [];
  const shards = [];
  for (const lane of [...new Set(head.map((t) => t.lane))].sort()) {
    const nsOf = (own) => [...new Set(head.filter((t) => (t.lane === lane) === own).map((t) => t.ns))].sort();
    const f = laneFilters({ mine: nsOf(true), others: nsOf(false), timed, cfg, prev: kept, lane });
    const match = affectsLane(index, lane, { runner: 'headless' });
    map.push(...f.filters.map((filter) => ({ match, filter })));
    shards.push(...f.shards);
  }
  keepShards(root, engine, kept, shards);
  const focus = { ...rules.focus, map, split: rules.focus.split !== false,
    shared: [...new Set([...(rules.focus.shared || []), `${project.prefix}ProjectSettings`, `${project.prefix}Packages`])] };
  const rest = [...new Set(head.map((t) => t.ns))].sort().map(leaves).join('&');
  return { rules: { ...rules, focus, shards: rules.shards ?? { filters: [], rest, keep: 'reads' } } };
}

/** The split is kept so the next one moves as few classes as it can: a shard with the same classes keeps its green result. */
function keepShards(root, engine, was, shards) {
  if (JSON.stringify(was) === JSON.stringify(shards)) return;
  const file = path.join(root, SHARDS_REL);
  try { writeJson(file, { ...(readJson(file, null) || {}), [engine]: shards }); } catch (err) {
    say(`the shards could not be kept: ${err.message}`);
  }
}

function playFrom(index) {
  const play = index.tests.filter((t) => t.platform === 'PlayMode' && t.lane);
  const map = play.map((t) => ({ match: affectsLane(index, t.lane), filter: t.ns }));
  return map.length ? { map, unmatched: 'full' } : null;
}

const views = new Map();
let told = '';
/**
 * An engine's settings with the lanes in them: rules.focus.map, rules.shards and play.focus, for the studio that wrote no
 * map or auto of its own. It needs rules.focus.test, the studio's command with {filter}. Without lanes, or with a project
 * that can't be read, cfg comes back as it was and every test runs.
 */
export function laneConfig(cfg, { root = REPO_ROOT, engine, repo = null, ref = null } = {}) {
  const f = cfg?.rules?.focus;
  const wantsRules = typeof f?.test === 'string' && f.test.includes('{filter}') && !f.map?.length && !f.auto;
  const wantsPlay = Boolean(cfg) && cfg.play !== false && !cfg.play?.focus && testsOf(gameOf(root)).playModeIncluded;
  if (!repo || !ref || !(wantsRules || wantsPlay) || !fs.existsSync(lanesFile(root))) return cfg;
  try {
    const project = projectAt({ repo, ref });
    const key = [root, engine, ref].join('|');
    const at = [LANES_REL, 'studio/game.json'].map((x) => mtimeMs(path.join(root, x))).join();
    if (views.get(key)?.project !== project || views.get(key)?.at !== at) views.set(key, { project, at, view: laneView(root, project) });
    const { index, why } = views.get(key).view;
    if (!index) throw new Error(why);
    const r = wantsRules ? rulesFrom({ root, engine, index, rules: cfg.rules }) : {};
    if (r.why) throw new Error(r.why);
    const play = wantsPlay ? playFrom(index) : null;
    return { ...cfg, ...(r.rules ? { rules: r.rules } : {}), ...(play ? { play: { ...cfg.play, focus: play } } : {}) };
  } catch (err) {
    if (told !== err.message) say(`the system lanes choose no tests for ${engine} (${err.message}): every test runs`);
    told = err.message;
    return cfg;
  }
}

/**
 * The plan for a change in a project folder: which lanes, their shards, and what runs where on this machine now. admit: the
 * second gate's admission, asked only when two engine shards could use it. { ok, why, affected, plan, schedule, problems }.
 */
export function testPlan({ root = REPO_ROOT, engine, dir = projectDirOf(root, engine), changed = null, env = process.env, machine,
  admit = () => null } = {}) {
  if (!dir) return { ok: false, why: 'there is no engine project yet', problems: [] };
  const { index, why } = laneView(root, projectAt({ dir }));
  if (!index) return { ok: false, why, problems: [] };
  const affected = affectedLanes(index, changed);
  const { fixtures, problems } = fixturesIn(index);
  const kept = new Map(['headless', 'EditMode', 'PlayMode'].map((p) => [p, timingsOf(root, engine, p)]));
  const plan = planShards({ cfg: testsOf(gameOf(root)), fixtures: fixtures.filter((f) => affected.lanes.includes(f.lane))
    .map((f) => ({ ...f, sec: kept.get(f.runner === 'headless' ? 'headless' : f.platform).get(f.name)?.emaSec })) });
  const profile = hardwareProfile({ root, env, machine });
  const two = profile.derivedEnvelope.maxParallelUnityGates > 1 && plan.shards.filter((s) => s.runner === 'engine').length > 1;
  const runs = schedule({ shards: plan.shards, profile, secondGate: two ? admit() : null, freeRamGb: liveFreeRamGb({ env }) });
  return { ok: plan.ok && !problems.length, why: problems[0] || plan.problems[0] || '', affected, plan, schedule: runs, problems };
}

async function main(argv) {
  const flag = (k) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
  const engine = flag('engine') || Object.keys(gameOf(REPO_ROOT).engines || {})[0] || 'unity';
  const { admissionDecision } = await import('./core.mjs');
  const r = testPlan({ engine, changed: flag('changed')?.split(',') || null,
    admit: () => admissionDecision({ kind: 'second-gate', key: engine, silent: true }) });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else if (!r.plan) console.log(`No plan: ${r.why}.`);
  else {
    console.log(r.affected.why);
    const min = (s) => Math.round(s.predictedSec / 6) / 10;
    for (const s of r.plan.shards) console.log(`  ${s.id}: ${s.fixtures.length} class(es), ${min(s)} min (${s.basis})`);
    for (const x of [...r.problems, ...r.plan.warnings.map((w) => w.line)]) console.log(`  ${x}`);
    const { ok, gates, dotnetWorkers, why } = r.schedule;
    console.log(ok ? `engine gates ${gates}, test workers ${dotnetWorkers}${why ? ` (${why})` : ''}` : `Not scheduled: ${why}`);
  }
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; },
    (err) => { console.error(`[lanes] ${err.stack}`); process.exitCode = 1; });
}
