#!/usr/bin/env node
/**
 * harness/pipelines/selector.mjs — which test groups a change can turn red, and what each one reads. The groups are the
 * system lanes (studio/system-lanes.json, lane-hardware's classifier); a game without that file gets them inferred.
 *   groupsAt({ root, dir | repo + ref })   the groups of a project, grown in memory; inferred: true when no file says them
 *   groupOf(view, path)                    the one group a file of the game belongs to
 *   testGroups(view)                       each group's tests by stage (rules, edit, play), with what they read
 *   selectGroups(view, changed)            those a change reaches: run or not, and why
 *   playInputs(...)                        the inputs hash of every Play Mode filter at a commit, from the map that selects it
 *   node harness/pipelines/selector.mjs [--engine <x>] [--changed a,b] [--json]    the groups and what a change selects
 *   node harness/pipelines/selector.mjs --accept --by <name>                       keeps an inferred group map
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../event.mjs';
import { readJson, writeJson } from '../fsafe.mjs';
import { flagOf, git, listCut, sha256Hex, slash } from '../helpers.mjs';
import { mapFiltersOf } from '../restart-reuse.mjs';
import { actorOf, mayDecide } from '../permission.mjs';
import { owningAsmdefOf } from '../unity-modularity.mjs';
import { matchAny } from '../merge-lane.mjs';
import { systemLanesProblems } from '../config-schemas/lanes.mjs';
import { affectsLane, laneIndex, projectAt } from './lane-hardware/classifier.mjs';
import { LANES_REL, growLanes, projectDirOf, seedLanes } from './lane-hardware/lifecycle.mjs';

/** The group of what every test reads: the project's settings and packages, and code or files at the top no lane owns. */
export const PROJECT_GROUP = 'project';
const GAME_FILE = /^(?:Assets|Packages|ProjectSettings)\//;
const trees = new Map(); // a commit's files never change

/** The files of a commit as [[path, content id]], or null. The content id is git's: the same bytes give the same id. */
export function filesAt(repo, ref) {
  const r0 = git(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{tree}`);
  if (r0.status !== 0) return null;
  const key = `${path.resolve(repo)}|${r0.stdout.trim()}`;
  if (!trees.has(key)) {
    const r = git(repo, '-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', r0.stdout.trim());
    if (r.status !== 0) return null;
    trees.set(key, r.stdout.split('\0').filter(Boolean).map((l) => {
      const tab = l.indexOf('\t');
      return [l.slice(tab + 1), l.slice(0, tab).split(' ')[2]];
    }));
  }
  if (trees.size > 6) trees.delete(trees.keys().next().value);
  return trees.get(key);
}

/** One hash of a list of files [[path, content id]]: the order they come in does not matter. */
export const hashOf = (files) => sha256Hex(files.map(([p, id]) => `${p}\0${id}`).sort().join('\n'));

// ---------- the groups ----------

/** (rel) => the names of the folders in it, from a commit's files: what lifecycle.mjs growLanes lists in a folder on disk. */
function foldersIn(files, prefix) {
  const by = new Map();
  for (const [p] of files) {
    const [top, sub, ...rest] = p.startsWith(prefix) ? p.slice(prefix.length).split('/') : [];
    if (top !== 'Assets' || !rest.length) continue;
    if (!by.has('Assets')) by.set('Assets', new Set());
    by.get('Assets').add(sub);
    if (rest.length > 1) by.set(`Assets/${sub}`, (by.get(`Assets/${sub}`) || new Set()).add(rest[0]));
  }
  return (rel) => [...(by.get(rel) || [])].sort();
}

export function groupsAt({ root = REPO_ROOT, dir = null, repo = null, ref = null } = {}) {
  const project = projectAt(dir ? { dir } : { repo, ref });
  if (!project.ok) return { ok: false, why: project.why };
  const declared = readJson(path.join(root, LANES_REL), null);
  const bad = declared ? systemLanesProblems(declared) : [];
  if (bad.length) return { ok: false, why: `${LANES_REL}: ${bad[0]}` };
  const folders = repo ? foldersIn(filesAt(repo, ref) || [], project.prefix) : undefined;
  const { doc } = growLanes(declared || seedLanes([]), folders ? { ...project, folders } : project);
  const index = laneIndex(doc, project, { shards: readJson(path.join(root, 'studio', 'game.json'), null)?.shards });
  const owned = doc.lanes.flatMap((l) => l.assetFolders.map((f) => ({ lane: l.laneId, f }))).sort((a, b) => b.f.length - a.f.length);
  return { ok: true, index, project, doc, owned, declared, inferred: !declared };
}

/**
 * { group, why }. group: the lane that owns the file by its assembly or its asset folder (the nearer of the two), "project"
 * for settings, packages, a file straight under Assets and an assembly no lane owns; null for a file outside the game (why
 * is '') and for one in an asset folder that nothing names (why says it). A .meta is its file's or folder's.
 */
export function groupOf({ index, project, owned }, file) {
  const p = slash(file).replace(/\.meta$/, '');
  const rel = p.startsWith(project.prefix) ? p.slice(project.prefix.length) : '';
  if (!GAME_FILE.test(rel)) return { group: null, why: '' };
  if (!rel.startsWith('Assets/')) return { group: PROJECT_GROUP, why: '' };
  const asm = owningAsmdefOf(p, project.nodes);
  const asmAt = asm ? asm.dir.length - project.prefix.length : -1;
  const folder = owned.find((x) => `${rel}/`.startsWith(x.f));
  if (folder && folder.f.length > asmAt) return { group: folder.lane, why: '' };
  if (asm) return { group: index.laneOfAsm.get(asm.name) || PROJECT_GROUP, why: '' };
  const holdsGroups = project.nodes.some((n) => n.dir.startsWith(`${p}/`)) || owned.some((x) => x.f.startsWith(`${rel}/`));
  if (holdsGroups || rel.split('/').length === 2) return { group: PROJECT_GROUP, why: '' };
  return { group: null, why: `no group owns ${rel}: no assembly and no asset folder of a lane holds it` };
}

const STAGES = [['rules', (t) => t.runner === 'headless'], ['edit', (t) => t.runner === 'engine' && t.platform === 'EditMode'],
  ['play', (t) => t.platform === 'PlayMode']];

/** Each group's tests by stage: [{ id: 'combat.play', group, stage, tests: [namespace], reads: RegExp }]. */
export function testGroups({ index }) {
  return [...index.lanes.keys()].flatMap((group) => STAGES.map(([stage, takes]) => {
    const tests = index.tests.filter((t) => t.lane === group && takes(t)).map((t) => t.ns).sort();
    if (!tests.length) return null;
    const runner = { rules: 'headless', edit: 'engine', play: null }[stage]; // play: as lifecycle.mjs maps Play Mode
    return { id: `${group}.${stage}`, group, stage, tests, reads: new RegExp(affectsLane(index, group, { runner })) };
  }).filter(Boolean));
}

/**
 * testGroups with { run, why } for a change (repo paths; null: unknown, every group runs). A file of the game that no test
 * of a stage says it reads (settings, packages, a folder no group owns) runs that whole stage, as the maps of the rules check
 * and the Play Mode stage have it. A file outside the game runs only the groups that say they read it.
 */
export function selectGroups(view, changed) {
  const all = testGroups(view);
  if (!Array.isArray(changed)) return all.map((g) => ({ ...g, run: true, why: 'the changed files are not known' }));
  const files = changed.map((p) => { const f = slash(p); return { f, ...groupOf(view, f) }; });
  const wide = new Map(STAGES.map(([stage]) => [stage, files.filter((x) => (x.group || x.why)
    && !all.some((g) => g.stage === stage && g.reads.test(x.f))).map((x) => x.f)]));
  return all.map((g) => {
    const any = wide.get(g.stage);
    const hits = any.length ? any : files.map((x) => x.f).filter((f) => g.reads.test(f));
    const why = any.length ? `every ${g.stage} test runs: ${listCut(any, 3)} is read by no group alone` : `reads ${listCut(hits, 3)}`;
    return { ...g, run: hits.length > 0, why: hits.length ? why : 'reads none of the changed files' };
  });
}

// ---------- what a Play Mode filter reads ----------

const RECORDS = ['*.md', 'docs/**'];
/** Documents, and the files a land script writes about its landings: no test reads them (train-verify/post-land.mjs). */
function recordTest(root, engine, cfg) {
  const seen = readJson(path.join(root, '.studio', 'engine', `${engine}-land-records.json`), []);
  const known = new Set(Array.isArray(seen) ? seen : []);
  const globs = [...RECORDS, ...(Array.isArray(cfg?.landRecords) ? cfg.landRecords : [])];
  return (p) => known.has(p) || matchAny(p, globs);
}
const anyOf = (list) => {
  const res = (list || []).map((x) => (x instanceof RegExp ? x : new RegExp(x)));
  return (p) => res.some((re) => re.test(p));
};

/**
 * Map filter -> its inputs hash, for every filter the map gives a file of these: its own files and every file no entry
 * takes, as harness/restart-reuse.mjs playReadsOf reads them (not through engine-rules.mjs: it reaches engine.mjs, whose
 * start waits on task.mjs, and task.mjs reaches this file). The smoke filter reads all but the ignored files. focus:
 * playFocusConfig's result. A filter that is not in the map is not known, so it runs.
 */
export function playInputs({ root, engine, cfg, files, focus }) {
  const none = anyOf([...focus.ignore, ...focus.skip]);
  const view = anyOf(focus.view);
  const record = recordTest(root, engine, cfg);
  const own = new Map();
  const loose = [];
  const all = [];
  for (const f of files) {
    if (none(f[0]) || record(f[0])) continue;
    all.push(f);
    if (view(f[0])) continue;
    const filters = mapFiltersOf(focus.map, f[0]);
    if (!filters.length) loose.push(f);
    for (const x of filters) own.set(x, [...(own.get(x) || []), f]);
  }
  const out = new Map([...own].map(([filter, list]) => [filter, hashOf([...list, ...loose])]));
  if (focus.smoke) out.set(focus.smoke, hashOf(all));
  return out;
}

/** Does this map hold every Play Mode test there is? '' or why not: then only a whole run is a whole run. */
export function playMapGap(view, focus) {
  if (!view.ok) return view.why;
  const play = view.index.tests.filter((t) => t.platform === 'PlayMode');
  const named = new Set(focus.map.map((m) => m.filter));
  const left = play.filter((t) => !t.lane || !named.has(t.ns)).map((t) => t.name);
  return left.length ? `the Play map has no entry for ${listCut(left, 3)}` : play.length ? '' : 'there is no Play Mode test assembly';
}

// ---------- the map, for the overseer ----------

/** A board decision about the lanes or their test runs: '' for a person, the overseer or a Producer, else why not. */
export function mayAccept({ by = '', root = REPO_ROOT, env = process.env } = {}) {
  if (!by) return 'say who accepts it: --by <name>';
  const may = mayDecide('lanes', actorOf({ env, root }), { root });
  return may.ok ? '' : may.why;
}

function accept(root, view, by) {
  if (!view.inferred) return `${LANES_REL} is there already: nothing to accept`;
  const no = mayAccept({ by, root });
  if (no) return `Refused: ${no}`;
  writeJson(path.join(root, LANES_REL), view.doc);
  return `${LANES_REL} written with ${view.doc.lanes.length} group(s), accepted by ${by}`;
}

function main(argv) {
  const flag = flagOf(argv);
  const dir = projectDirOf(REPO_ROOT, flag('engine'));
  const view = dir ? groupsAt({ dir }) : { ok: false, why: 'there is no engine project yet' };
  if (!view.ok) { console.log(`No groups: ${view.why}.`); return 1; }
  if (argv.includes('--accept')) {
    const said = accept(REPO_ROOT, view, flag('by'));
    console.log(said);
    return said.startsWith('Refused') ? 3 : 0;
  }
  const picked = selectGroups(view, flag('changed')?.split(',') || null).map(({ reads, ...g }) => g);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ inferred: view.inferred, lanes: view.doc.lanes, tests: picked }, null, 1));
    return 0;
  }
  if (view.inferred) console.log(`These groups are inferred from the project. Keep them with --accept --by <name>.`);
  for (const l of view.doc.lanes) console.log(`${l.laneId}: ${[...l.asmdefs, ...l.assetFolders].join(', ') || 'nothing yet'}`);
  for (const g of picked) console.log(`  ${g.run ? 'run ' : 'keep'} ${g.id}: ${g.why}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
