#!/usr/bin/env node
/**
 * harness/asset-catalog.mjs — the asset catalog's command. The rules are the asset pipeline's
 * (harness/pipelines/asset/catalog.mjs), which task done, the lane check and the gate `assets` run without this command.
 *   plan --id <id> --lane <lane> --class <class> [--domain characters] [--tags a,b] [--ext .prefab]     a slot, before it is made
 *   stamp <file> [--id --lane --class --domain --tags --generator --seed --prompt --headless --playthrough] [--main] [--fork]
 *        puts it in Assets/Art/<Domain>/<id>/ (a file of the project moves with its .meta, any other is copied), checks its
 *        ledger row and budget, writes the stamp, and gives its folder to the lane. A refusal changes nothing
 *   reuse <sha256|id> --lane <lane>     another game's stamped asset, by reference: the same bytes, the same guids
 *   find [--id --sha --tag --lane --class --status] [--shared]     catalog     verify [--release]     retire <id>
 * catalog marks an asset verified when both its tests are compiled and run, and writes studio/asset-library.json.
 * --project <folder>: a lane's copy, when the game is a repository of its own (a file in one is stamped there by itself).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyLicence, assetConfig, IMAGE_EXT, MODEL_EXT } from './asset-gate.mjs';
import { importSettings } from './asset-intake.mjs';
import { ASSET_ID } from './config-schemas/asset-catalog.mjs';
import { systemLanesProblems } from './config-schemas/lanes.mjs';
import { ASSET_CLASSES, presetOf } from './config-schemas/quality.mjs';
import { REPO_ROOT } from './event.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import * as H from './helpers.mjs';
import { judgeAsset } from './pipelines/asset/budgets.mjs';
import * as C from './pipelines/asset/catalog.mjs';
import { findShared } from './pipelines/asset/library.mjs';
import { LANES_REL, projectDirOf, seedLanes } from './pipelines/lane-hardware/lifecycle.mjs';

/** Files somebody made: each needs a ledger row that says who may ship it. The engine's own text files are the studio's. */
const CONTENT = new Set([...MODEL_EXT, ...IMAGE_EXT, '.wav', '.ogg', '.mp3', '.aif', '.aiff', '.flac', '.mp4', '.webm', '.mov',
  '.ttf', '.otf']);
const DOMAIN = { hero: 'characters', 'main-character': 'characters', boss: 'characters', 'environment-focal': 'environment',
  'ui-element': 'ui', 'vfx-particle': 'vfx' };
const pascal = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const no = (why) => ({ ok: false, why });
const locks = (root) => ({ dir: path.join(root, '.studio', 'locks') });
const inLedger = (root, fn) => withFileLock('asset-catalog', () => {
  const cat = C.readCatalog(root);
  return cat.why ? no(cat.why) : fn(cat);
}, locks(root));

/** Writes the ledger's catalog and the library made from it. */
function save(root, cat, entry) {
  const entries = [...cat.entries.filter((e) => e.assetId !== entry?.assetId), ...(entry ? [entry] : [])]
    .sort((a, b) => (a.assetId < b.assetId ? -1 : 1));
  writeJson(C.ledgerFile(root), { ...cat.ledger, catalog: entries });
  C.writeLibrary(root, { entries, packages: cat.packages });
}

// ---------- lanes ----------

/** The system lanes; a studio with none yet gets the ones every game has. { doc } or { why }. */
function lanesDoc(root) {
  const file = path.join(root, LANES_REL);
  const bible = path.join(root, 'studio', 'bible', 'bible.json');
  const doc = fs.existsSync(file) ? readJson(file, null) : seedLanes(readJson(bible, null)?.systemMap);
  const bad = systemLanesProblems(doc);
  return bad.length ? { why: `${LANES_REL}: ${bad[0]}` } : { doc };
}
const laneIn = (root, id) => {
  const { doc, why } = lanesDoc(root);
  if (why) return { why };
  const lane = doc.lanes.find((l) => l.laneId === id);
  return lane ? { lane } : { why: `"${id || ''}" is not a system lane (${doc.lanes.map((l) => l.laneId).join(', ')})` };
};

/** The asset's folder belongs to its lane, so a change to it runs that lane's tests. */
function giveToLane(root, laneId, folder) {
  return withFileLock('system-lanes', () => {
    const { doc, why } = lanesDoc(root);
    const lane = doc?.lanes.find((l) => l.laneId === laneId);
    if (!lane) return why || `the lane ${laneId} is gone`;
    for (const l of doc.lanes) if (l !== lane) l.assetFolders = l.assetFolders.filter((f) => f !== folder);
    if (!lane.assetFolders.some((f) => folder.startsWith(f))) lane.assetFolders.push(folder);
    const bad = systemLanesProblems(doc);
    if (!bad.length) writeJson(path.join(root, LANES_REL), doc);
    return bad[0] || '';
  }, locks(root));
}

/** The names its two tests are expected to have, in the lane's own buckets when it has some. */
function testStubs(lane, id) {
  const under = (bucket, mode) => (lane.testBuckets[bucket][0] || `${mode}.${pascal(lane.laneId)}Lane.*`).replace(/\.\*$/, '');
  return { headlessIntake: `${under('headless', 'EditMode')}.AssetIntake.${pascal(id)}_PassesBudgetAndImport`,
    playthroughScene: `${under('playthrough', 'PlayMode')}.${pascal(id)}_RendersInScene` };
}

// ---------- plan ----------

/** A new or changed entry from what was asked: { entry, lane } or { why }. was: the entry there is. */
function draft(root, o, was, now) {
  const id = String(o.id || was?.assetId || '');
  if (!ASSET_ID.test(id)) return { why: `"${id}" is not an asset id (lower case letters, digits, - and _)` };
  const { lane, why } = laneIn(root, o.lane || was?.systemLane);
  if (why) return { why: `--lane: ${why}` };
  const assetClass = o.assetClass || was?.assetClass;
  if (!ASSET_CLASSES.includes(assetClass)) return { why: `--class: "${assetClass || ''}" is not one of ${ASSET_CLASSES.join(', ')}` };
  const domain = String(o.domain || was?.domain || DOMAIN[assetClass] || 'props').toLowerCase();
  if (!pascal(domain)) return { why: `--domain: "${domain}" is not a word` };
  const stubs = was && was.systemLane === lane.laneId ? was.boundTests : testStubs(lane, id);
  const tags = [...new Set(H.strList([...(was?.tags || []), ...(o.tags || [])]))].filter((t) => !t.startsWith('lane:'));
  return { lane, entry: { assetId: id, status: 'planned', sha256: null, dimension: importSettings(root).dimension, domain, assetClass,
    qualityPreset: presetOf(readJson(path.join(root, 'studio', 'game.json'), null)),
    canonicalPath: was?.domain === domain ? was.canonicalPath : `${C.ART}/${pascal(domain)}/${id}/${id}${o.ext || '.prefab'}`,
    tags: [...tags, `lane:${lane.laneId}`], systemLane: lane.laneId,
    provenance: was?.provenance || { generator: 'manual', promptHash: null, seed: null, license: 'studio-owned', createdAt: now() },
    boundTests: { headlessIntake: o.headless ?? stubs.headlessIntake, playthroughScene: o.playthrough ?? stubs.playthroughScene } } };
}

export function planAsset(root, o, { now = H.nowIso } = {}) {
  return inLedger(root, (cat) => {
    const was = cat.entries.find((e) => e.assetId === o.id);
    if (was && was.status !== 'planned') return no(`${o.id} is ${was.status} already: stamp it again to change it`);
    const d = draft(root, o, was, now);
    if (d.why) return no(d.why);
    if (!fs.existsSync(path.join(root, LANES_REL))) writeJson(path.join(root, LANES_REL), lanesDoc(root).doc);
    save(root, cat, d.entry);
    const like = o.tags?.length ? findShared({ root, tags: o.tags, assetClass: d.entry.assetClass }).hits : [];
    return { ok: true, entry: d.entry, hints: like.slice(0, 5).map((h) => `${h.from} has ${h.assetId} (${h.tags.join(', ')}): ${h.take}`) };
  });
}

// ---------- stamp ----------

/** Who may ship a file: { row } of the ledger with the same bytes, or { why }. shared: a file of another game's entry. */
function rightsTo(abs, rel, { rows, cfg, shared }) {
  if (!CONTENT.has(path.extname(rel).toLowerCase())) return {};
  const sha = C.hashFile(abs);
  const row = rows.find((r) => r.sha256 === sha && r.use === 'game' && !r.pending);
  const own = shared && /^(?:studio-owned|own work|own)\b/i.test(shared.entry.provenance.license);
  if (!row && own && shared.files.some((f) => f.sha256 === sha)) return {};
  if (!row) {
    return { why: `${rel} has no approved row in the asset ledger for these bytes: npm run asset -- add ${rel} --use game --owner "<who>"`
      + ' --licence "<terms>" --by <person>' };
  }
  const kind = row.generated?.terms ? 'allow' : classifyLicence(row.licence, cfg.licences);
  if (kind === 'block' || kind === 'unknown') return { why: `${rel}: its licence "${row.licence || ''}" does not let it ship` };
  return { row };
}

/** Puts the file (and a .meta it has) where the asset lives: { rel, undo } or { why }. */
function place({ dir, src, entry, was, ext }) {
  const folder = C.folderOf(entry.canonicalPath);
  const at = H.relPosix(dir, src);
  if (H.inside(src, path.join(dir, folder))) return { rel: at, undo: () => {} };
  const rel = `${folder}/${entry.assetId}${ext}`;
  const dest = path.join(dir, rel);
  const old = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
  if (old && !C.filesOf(was || {}).some((f) => f.file === rel && f.sha256 === C.hashFile(dest))) {
    return { why: `${rel} is there with other bytes than its stamp: stamp or remove that one first` };
  }
  const moves = H.inside(src, dir);
  const meta = fs.existsSync(`${src}.meta`) && !fs.existsSync(`${dest}.meta`);
  const pairs = [[src, dest], ...(meta ? [[`${src}.meta`, `${dest}.meta`]] : [])];
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  for (const [a, b] of pairs) fs.copyFileSync(a, b);
  const undo = () => {
    for (const [, b] of pairs) if (b === dest && old) fs.writeFileSync(b, old); else fs.rmSync(b, { force: true });
    if (!fs.readdirSync(path.dirname(dest)).length) fs.rmdirSync(path.dirname(dest));
  };
  const settle = () => { if (moves) for (const [a] of [...pairs, [`${src}.meta`]]) fs.rmSync(a, { force: true }); };
  return { rel, undo, settle };
}

/** A .meta for each file that has none, with a guid made from its path: two machines that import it agree. */
function writeMetas(dir, files) {
  for (const f of files.filter((x) => !fs.existsSync(path.join(dir, `${x}.meta`)))) {
    fs.writeFileSync(path.join(dir, `${f}.meta`), `fileFormatVersion: 2\nguid: ${H.sha1Hex(`studio-asset:${f}`, 32)}\n`);
  }
}

function provenanceOf(root, o, row, was, license) {
  const gen = row?.generated;
  const prompt = o.prompt || gen?.prompt || '';
  const file = prompt && path.resolve(root, prompt);
  const hash = !prompt ? null : fs.existsSync(file) && fs.statSync(file).isFile() ? C.hashFile(file) : H.sha256Hex(prompt);
  const seed = o.seed ?? gen?.seed;
  return { generator: o.generator || gen?.tool || row?.provenance?.provider || was.provenance.generator,
    promptHash: hash || was.provenance.promptHash, seed: seed === undefined || seed === null ? was.provenance.seed : Number(seed),
    license: row?.licence || license || was.provenance.license, createdAt: was.provenance.createdAt };
}

/** What the files in the asset's folder give: { sha, parts, row, figures } or { why }. */
function judgeFolder({ root, dir, entry, shared }) {
  const cfg = assetConfig(root);
  const game = readJson(path.join(root, 'studio', 'game.json'), null) || {};
  const rows = (C.readCatalog(root).ledger.assets || []).filter((r) => r?.sha256);
  const files = C.artFiles(dir, C.folderOf(entry.canonicalPath));
  const figures = {};
  const said = [];
  let row = null;
  for (const f of files) {
    const rel = `${H.relPosix(root, dir)}/${f}`;
    const r = rightsTo(path.join(dir, f), rel, { rows, cfg, shared });
    if (r.why) said.push(r.why);
    if (r.row && (!row || f === entry.canonicalPath)) row = r.row;
    if (!C.measured(f)) continue;
    const b = judgeAsset(rel, { root, game, row: { assetClass: entry.assetClass }, cfg });
    if (b.cls !== entry.assetClass) said.push(`${rel}: ${b.by} says ${b.cls}, the catalog ${entry.assetClass}: they must say the same`);
    said.push(...b.problems.map((p) => `${rel}: ${p}`));
    figures[f] = b.figures;
  }
  if (said.length) return { why: said.join('\n  ') };
  const parts = files.filter((f) => f !== entry.canonicalPath).map((file) => ({ file, sha256: C.hashFile(path.join(dir, file)) }));
  return { files, parts, row, figures, sha: C.hashFile(path.join(dir, entry.canonicalPath)) };
}

/** Which file is the asset itself: the one stamped, unless it joins an asset whose own file is there. */
function mainFile({ dir, was, rel, main }) {
  const kept = was?.canonicalPath;
  if (main || !kept || C.folderOf(kept) !== C.folderOf(rel)) return rel;
  return fs.existsSync(path.join(dir, kept)) ? kept : rel;
}

/** The asset a file is of: the one whose folder it is in, else one of its own name. */
const idFor = (dir, src) => (new RegExp(`^${C.ART}/[^/]+/([^/]+)/`).exec(H.relPosix(dir, src)) || [])[1]
  || path.basename(src, path.extname(src)).toLowerCase();

/** The stamp on files that are in place and pass: writes lanes, stamp, ledger and library. */
function record({ root, dir, cat, entry, was, found, o, shared }) {
  const bound = JSON.stringify(entry.boundTests) === JSON.stringify(was?.boundTests);
  const same = was?.sha256 === found.sha && JSON.stringify(was?.parts || []) === JSON.stringify(found.parts);
  const ref = shared ? { from: shared.from, assetId: shared.assetId, sha256: shared.sha256 } : o.fork ? null : was?.shared;
  if (ref && ref.sha256 !== found.sha) {
    return `it is shared with ${ref.from}, and a shared asset is not changed in place: --fork makes it this game's own`;
  }
  const laneWhy = giveToLane(root, entry.systemLane, `${C.folderOf(entry.canonicalPath)}/`);
  if (laneWhy) return laneWhy;
  Object.assign(entry, { status: same && bound && was.status === 'verified' ? 'verified' : 'stamped', sha256: found.sha,
    provenance: provenanceOf(root, o, found.row, was || entry, shared?.license) });
  if (found.parts.length) entry.parts = found.parts;
  if (ref) entry.shared = ref;
  const at = C.awayFrom(root, dir);
  writeMetas(dir, found.files);
  const budget = { preset: entry.qualityPreset, assetClass: entry.assetClass, figures: found.figures };
  writeJson(C.stampFile(root, entry.assetId), { schema: 1, assetId: entry.assetId, canonicalPath: entry.canonicalPath,
    sha256: found.sha, parts: found.parts, budget, ...(at ? { at } : {}) });
  save(root, cat, entry);
  return '';
}

const repoOf = (dir) => { const r = H.gitOut(dir, 'rev-parse', '--git-common-dir'); return r && H.realOrResolved(path.resolve(dir, r)); };
/** The project: the one named, else the lane's copy of this game the file is in, else the studio's own. */
function projectFor(root, o, file = '') {
  if (o.project) return path.resolve(root, o.project);
  const home = projectDirOf(root);
  const at = H.slash(file).lastIndexOf('/Assets/');
  const around = at > 0 ? file.slice(0, at) : '';
  if (!around || !home || !fs.existsSync(path.join(around, 'ProjectSettings'))) return home;
  return repoOf(around) && repoOf(around) === repoOf(home) ? around : home;
}

export function stampAsset(root, file, o = {}, { now = H.nowIso, shared = null } = {}) {
  const given = path.resolve(root, String(file || ''));
  const dir = projectFor(root, o, given);
  if (!dir || !fs.existsSync(path.join(dir, 'Assets'))) return no('there is no engine project to put it in');
  const src = !fs.existsSync(given) && String(file).startsWith('Assets/') ? path.join(dir, file) : given;
  if (!file || !fs.existsSync(src) || !fs.statSync(src).isFile()) return no(`there is no file ${file || ''}`);
  return inLedger(root, (cat) => {
    const id = o.id || idFor(dir, src);
    const was = cat.entries.find((e) => e.assetId === id);
    const d = draft(root, { ...o, id }, was, now);
    if (d.why) return no(was ? d.why : `${id} is not planned: ${d.why}`);
    const { entry } = d;
    const at = place({ dir, src, entry, was, ext: path.extname(src) });
    if (at.why) return no(at.why);
    entry.canonicalPath = mainFile({ dir, was, rel: at.rel, main: o.main });
    const found = judgeFolder({ root, dir, entry, shared });
    const why = found.why || record({ root, dir, cat, entry, was, found, o, shared });
    if (why) { at.undo(); return no(why); }
    at.settle?.();
    return { ok: true, entry };
  });
}

/** Another game's asset, by its SHA-256 or its id: its files with their .meta, then a stamp that says whose they are. */
export function reuseAsset(root, what, o = {}, more = {}) {
  const dir = projectFor(root, o);
  if (!dir) return no('there is no engine project to put it in');
  const q = /^[0-9a-f]{8,64}$/.test(String(what)) ? { sha256: what } : { id: String(what || '') };
  const { hits, unread } = findShared({ root, ...q });
  const hit = hits.find((h) => h.kind === 'library');
  if (!hit) return no([hits[0] ? `it is in the vault: ${hits[0].take}` : `no shared library has ${what || 'that'}`, ...unread].join('; '));
  if (!hit.sound) return no(`${hit.from}: ${hit.why}`);
  const same = hits.every((h) => h.kind !== 'library' || h.sha256 === hit.sha256);
  if (!same) return no(`more than one asset is called ${what}: give its SHA-256`);
  const folder = C.folderOf(hit.entry.canonicalPath);
  if (fs.existsSync(path.join(dir, folder))) return no(`${folder} is there already`);
  for (const f of hit.files) {
    const to = path.join(dir, f.file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f.abs, to);
    if (fs.existsSync(`${f.abs}.meta`)) fs.copyFileSync(`${f.abs}.meta`, `${to}.meta`);
  }
  const { domain, assetClass, tags, assetId: id } = hit.entry;
  const said = { domain, assetClass, tags, ...o, project: dir, id, main: true, generator: hit.entry.provenance.generator };
  const r = stampAsset(root, hit.entry.canonicalPath, said, { ...more, shared: hit });
  if (!r.ok) fs.rmSync(path.join(dir, folder), { recursive: true, force: true });
  return r;
}

// ---------- catalog, find, retire ----------

/** Marks what is ready verified and writes the library: { ok, verified: [ids], held: [why] }. */
export function catalogAll(root) {
  return inLedger(root, (cat) => {
    const dir = projectDirOf(root);
    const tests = dir ? C.compiledTests(root, dir) : null;
    const r = dir ? C.verifyCatalog({ root, dir }) : { problems: [] };
    const verified = [];
    const held = [];
    for (const e of cat.entries.filter((x) => x.status === 'stamped')) {
      const bad = r.problems.find((p) => p.id === e.assetId);
      const off = tests && C.TESTS.map(([k]) => e.boundTests[k]).find((n) => tests.runState(n) !== 'Runnable');
      const unready = !tests ? 'there is no engine project' : tests.state === 'ok' ? '' : tests.why;
      const why = bad?.why || unready || (off && `${off} is ${tests.runState(off) || 'not a compiled test'}`);
      if (why) held.push(`${e.assetId}: ${why}`);
      else { e.status = 'verified'; verified.push(e.assetId); }
    }
    save(root, cat, null);
    return { ok: true, verified, held, entries: cat.entries.length };
  });
}

export function findAssets(root, q) {
  const tag = q.tag && String(q.tag).toLowerCase();
  return C.readCatalog(root).entries.filter((e) => (!q.id || e.assetId === q.id) && (!q.sha || String(e.sha256).startsWith(q.sha))
    && (!tag || e.tags.some((t) => t.toLowerCase() === tag)) && (!q.lane || e.systemLane === q.lane)
    && (!q.assetClass || e.assetClass === q.assetClass) && (!q.status || e.status === q.status));
}

export function retireAsset(root, id) {
  return inLedger(root, (cat) => {
    const e = cat.entries.find((x) => x.assetId === id);
    if (!e) return no(`the catalog has no ${id || 'such asset'}`);
    if (e.status === 'planned') save(root, { ...cat, entries: cat.entries.filter((x) => x !== e) }, null);
    else save(root, cat, { ...e, status: 'deprecated' });
    return { ok: true, entry: e };
  });
}

// ---------- the command ----------

const line = (e) => `${e.assetId} ${e.status} ${e.assetClass} ${e.systemLane} ${e.canonicalPath} ${String(e.sha256 || '-').slice(0, 12)}`;
const farLine = (h) => `${h.from}: ${h.assetId} ${h.sha256.slice(0, 12)} ${h.sound ? h.take : `(${h.why})`}`;
const SWITCHES = ['--main', '--fork', '--shared', '--release', '--json'];
const VALUES = { id: 'id', lane: 'lane', assetClass: 'class', domain: 'domain', ext: 'ext', generator: 'generator', seed: 'seed',
  project: 'project', prompt: 'prompt', headless: 'headless', playthrough: 'playthrough', tag: 'tag', sha: 'sha', status: 'status' };

function optionsOf(argv) {
  const flag = H.flagValueOf(argv);
  const o = Object.fromEntries(Object.entries(VALUES).map(([k, f]) => [k, flag(f) ?? undefined]));
  const [cmd = '', what] = H.positionalOf(argv.filter((a) => !SWITCHES.includes(a)));
  return { ...o, cmd, what, tags: flag('tags') ? flag('tags').split(',') : undefined,
    ...Object.fromEntries(SWITCHES.map((s) => [s.slice(2), argv.includes(s)])) };
}

function findText(root, o) {
  const own = findAssets(root, o);
  const tags = o.tags || (o.tag ? [o.tag] : []);
  const far = o.shared ? findShared({ root, ...o, sha256: o.sha, tags }) : { hits: [], unread: [] };
  const out = [...own.map(line), ...far.hits.map(farLine)].join('\n') || 'nothing matches';
  return { code: 0, out: o.json ? JSON.stringify({ own, shared: far.hits }) : out, err: far.unread.join('\n') };
}

function verifyText(root, o) {
  const r = C.verifyCatalog({ root, dir: projectFor(root, o), release: o.release });
  const code = r.ok ? 0 : 1;
  if (o.json) return { code, out: JSON.stringify(r), err: '' };
  const said = r.problems.map((p) => `  ${p.kind} ${p.file}: ${p.why}; ${p.fix}`);
  const head = r.ok ? `[assets] PASS: ${r.entries} asset(s) in the catalog` : `[assets] FAIL: ${said.length} problem(s)`;
  return { code, out: [head, ...said].join('\n'), err: r.warnings.map((w) => `[assets] note: ${w}`).join('\n') };
}

/** Runs one command: { code, out, err }. */
export function run(argv, root = REPO_ROOT) {
  const o = optionsOf(argv);
  const one = (r, say) => ({ code: r.ok ? 0 : 1, out: r.ok ? say(r) : '', err: r.ok ? (r.hints || []).join('\n') : `[assets] ${r.why}` });
  const catalogText = (r) => [`${C.LIBRARY_REL}: ${r.entries} asset(s), ${r.verified.length} newly verified`, ...r.held].join('\n');
  const commands = {
    plan: () => one(planAsset(root, o), (r) => `planned: ${line(r.entry)}`),
    stamp: () => one(stampAsset(root, o.what, o), (r) => `stamped: ${line(r.entry)}`),
    reuse: () => one(reuseAsset(root, o.what, o), (r) => `taken from ${r.entry.shared.from}: ${line(r.entry)}`),
    retire: () => one(retireAsset(root, o.what), (r) => `${r.entry.assetId} is retired`),
    catalog: () => one(catalogAll(root), catalogText),
    find: () => findText(root, o),
    verify: () => verifyText(root, o),
  };
  if (!Object.hasOwn(commands, o.cmd)) return { code: 1, out: '', err: `[assets] ${Object.keys(commands).join(' | ')}` };
  return commands[o.cmd]();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.err) console.error(r.err);
  if (r.out) console.log(r.out);
  process.exitCode = r.code;
}
