/**
 * harness/pipelines/asset/catalog.mjs — the asset pipeline's catalog stage: every file under the engine project's Assets/Art
 * belongs to one entry of the ledger's `catalog` list (studio/assets/manifest.json), is in its place, has the bytes of its
 * stamp (studio/stamps/<assetId>.stamp.json, SHA-256 of the file alone), an owning system lane and two bound tests.
 *   planned -> stamped (bytes, rights and budget: asset-catalog.mjs) -> verified (its tests are compiled and run)
 *   catalogOfChange(c)       what a task's change breaks, at task done (core.mjs)
 *   laneCatalog(lane)        the same for a lane's commit, read from git, before it lands
 *   catalogGate({ root })    the whole tree for the required gate `assets`; verifyCatalog({ root, release }): without mercy
 * studio/asset-library.json is made from the ledger and never edited. Compiled tests come from .studio/compiled-tests.json,
 * which the editor writes; without it, or when it is older than the code, nothing is verified.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assetConfig, isModel, IMAGE_EXT } from '../../asset-gate.mjs';
import { BUDGET_NUMBERS } from '../../config-schemas/quality.mjs';
import { ENTRY_KEYS, entryProblems } from '../../config-schemas/asset-catalog.mjs';
import { readJson, writeAtomic } from '../../fsafe.mjs';
import { git, inside, listCut, mtimeMs, realOrResolved, relPosix, sha256Hex, slash, walkFiles } from '../../helpers.mjs';
import { packageProblems } from '../../studio-packages.mjs';
import { LANES_REL, projectDirOf } from '../lane-hardware/lifecycle.mjs';
import { judgeAsset, resolveBudget } from './budgets.mjs';
import { licenceFindings } from './evidence.mjs';
import { findShared, sharedProblems } from './library.mjs';
import { sheetProblems, touchesFrames } from './sprite-sheet.mjs';

export const ART = 'Assets/Art';
export const LIBRARY_REL = 'studio/asset-library.json';
export const STAMPS_REL = 'studio/stamps';
export const TESTS_REL = '.studio/compiled-tests.json';
const RUN = 'node harness/asset-catalog.mjs';
/** Over this size a file is only hashed, never held in memory. */
const WHOLE_MAX = 64 * 1048576;
/** The largest file read out of git (one that is bigger belongs in Git LFS, whose pointer is small). */
const BLOB_MAX = 512 * 1048576;
/** Names the engine never imports: no asset, no .meta. */
const ignored = (name) => /^\.|~$|\.tmp$|^cvs$/i.test(name);
const list = (v) => (Array.isArray(v) ? v : []);
export const measured = (rel) => isModel(rel) || IMAGE_EXT.includes(path.extname(rel).toLowerCase());
export const filesOf = (e) => (e.sha256 ? [{ file: e.canonicalPath, sha256: e.sha256 }, ...list(e.parts)] : []);
export const folderOf = (rel) => rel.split('/').slice(0, 4).join('/');

// ---------- the ledger, its stamps and the library made from it ----------

export const ledgerFile = (root) => path.join(root, assetConfig(root).manifest);
export const stampFile = (root, id) => path.join(root, STAMPS_REL, `${id}.stamp.json`);

/** The catalog of the ledger: { ledger, entries, packages, why }. why: the ledger is there and cannot be read. */
export function readCatalog(root) {
  const file = ledgerFile(root);
  const raw = readJson(file, null);
  const why = raw === null && fs.existsSync(file) ? `${slash(path.relative(root, file))} cannot be read` : '';
  const ledger = Array.isArray(raw) ? { assets: raw } : raw || { assets: [] };
  return { ledger, entries: list(ledger.catalog), packages: list(ledger.packages), why };
}

/** The library's text: the same ledger gives the same bytes on every machine. */
export function libraryText({ entries, packages }) {
  const inOrder = (e) => Object.fromEntries(ENTRY_KEYS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
  const by = (k) => (a, b) => (String(a[k]) < String(b[k]) ? -1 : 1);
  const doc = { schema: 1, generated: `${RUN} catalog; edit nothing here`, assets: [...entries].sort(by('assetId')).map(inOrder),
    ...(packages.length ? { packages: [...packages].sort(by('id')) } : {}) };
  return `${JSON.stringify(doc, null, 2)}\n`;
}
export const writeLibrary = (root, cat) => {
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  writeAtomic(path.join(root, LIBRARY_REL), libraryText(cat));
};

export function libraryProblem(root, cat) {
  const file = path.join(root, LIBRARY_REL);
  if (!fs.existsSync(file)) return cat.entries.length || cat.packages.length ? `${LIBRARY_REL} is not there` : '';
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === libraryText(cat) ? '' : `${LIBRARY_REL} is not what the ledger gives`;
}

// ---------- the files ----------

/** The SHA-256 of a file of any size. */
export function hashFile(abs) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(abs, 'r');
  try {
    const chunk = Buffer.alloc(4 * 1048576);
    for (let n = fs.readSync(fd, chunk); n > 0; n = fs.readSync(fd, chunk)) h.update(chunk.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/**
 * Are these the stamped bytes? The same, a Git LFS pointer to them, or a text git checked out with this machine's line ends
 * (the repo's `text=auto`): a stamp made on one system holds on the other.
 */
function sameBytes(buf, want) {
  if (sha256Hex(buf) === want) return true;
  const lfs = buf.length < 1024 && /^version https:\/\/git-lfs[^\n]*\noid sha256:([0-9a-f]{64})/m.exec(buf.toString('latin1'));
  if (lfs) return lfs[1] === want;
  if (buf.subarray(0, 8000).includes(0)) return false;
  const lf = buf.toString('latin1').replace(/\r\n/g, '\n');
  return [lf, lf.replace(/\n/g, '\r\n')].some((t) => sha256Hex(Buffer.from(t, 'latin1')) === want);
}

/** The art files of a project folder, project-relative, without what the engine ignores and without .meta files. */
export function artFiles(dir, under = ART) {
  return walkFiles(path.join(dir, under), (n) => !ignored(n) && !/\.meta$|\.stamp\.json$/i.test(n), ignored)
    .map((f) => relPosix(dir, f)).sort();
}

const diskReader = (dir) => ({
  list: () => artFiles(dir),
  has: (rel) => fs.existsSync(path.join(dir, rel)),
  same: (rel, want) => {
    const abs = path.join(dir, rel);
    return hashFile(abs) === want || (fs.statSync(abs).size <= WHOLE_MAX && sameBytes(fs.readFileSync(abs), want));
  },
});

/** The files of a commit. Only those `mine` holds are read: the others were judged when they landed. */
function gitReader({ repo, head, prefix, mine }) {
  const ls = git(repo, 'ls-tree', '-r', '-z', '--name-only', '--full-tree', head, '--', `${prefix}${ART}`);
  if (ls.status !== 0) throw new Error(`git ls-tree failed: ${String(ls.stderr || ls.error?.message).trim().slice(0, 200)}`);
  const all = new Set(ls.stdout.split('\0').filter(Boolean).map((f) => f.slice(prefix.length)));
  return {
    list: () => [...all].filter((f) => !/\.meta$|\.stamp\.json$/i.test(f) && !f.split('/').some(ignored)).sort(),
    has: (rel) => all.has(rel),
    same: (rel, want) => {
      if (!mine(rel)) return true;
      const r = spawnSync('git', ['cat-file', 'blob', `${head}:${prefix}${rel}`], { cwd: repo, windowsHide: true, maxBuffer: BLOB_MAX });
      if (r.status !== 0) throw new Error(`git cannot read ${prefix}${rel}: ${String(r.stderr || r.error?.message).trim().slice(0, 200)}`);
      return sameBytes(r.stdout, want);
    },
  };
}

// ---------- the compiled tests ----------

/** The editor's list of compiled tests: { state: none | stale | ok, why, runState(name) }; read once, when it is asked for. */
export function compiledTests(root, dir) {
  let kept = null;
  const read = () => {
    const doc = readJson(path.join(root, TESTS_REL), null);
    if (!Array.isArray(doc?.tests)) return { state: 'none', why: `there is no ${TESTS_REL} from the editor yet`, by: new Map() };
    const by = new Map();
    for (const t of doc.tests) {
      const key = `${t.mode}.${String(t.name).split('(')[0]}`;
      if (by.get(key) !== 'Runnable') by.set(key, t.runState);
    }
    const newest = Math.max(0, ...walkFiles(path.join(dir, 'Assets'), (n) => n.endsWith('.cs')).map(mtimeMs));
    const stale = !(Number(doc.at) >= Math.floor(newest));
    return { state: stale ? 'stale' : 'ok', by, why: stale ? `${TESTS_REL} is older than the project's code` : '' };
  };
  const get = () => { kept = kept || read(); return kept; };
  return { get state() { return get().state; }, get why() { return get().why; }, runState: (name) => get().by.get(name) || null };
}

// ---------- the rules ----------

export const TESTS = Object.freeze([['headlessIntake', 'EditMode', 'headless'], ['playthroughScene', 'PlayMode', 'playthrough']]);

/** The bound tests of one entry: { problems, unknown, waits }. */
function testFindings(e, { lanes, tests, release }) {
  const out = { problems: [], unknown: [], waits: [] };
  for (const [key, mode, bucket] of TESTS) {
    const name = String(e.boundTests?.[key] || '').trim();
    if (!name) { out.problems.push(`boundTests.${key} is empty: no test holds it`); continue; }
    if (!name.startsWith(`${mode}.`)) { out.problems.push(`boundTests.${key} "${name}" is not a ${mode} test`); continue; }
    const buckets = list(lanes?.get(e.systemLane)?.testBuckets?.[bucket]);
    const done = e.status === 'verified';
    if (buckets.length && !buckets.some((b) => name === b || name.startsWith(b.replace(/\*$/, '')))) {
      const why = `${name} is in no ${bucket} bucket of lane "${e.systemLane}" (${buckets.join(', ')})`;
      out[done || release ? 'problems' : 'waits'].push(why);
    }
    if (!done) { out[release ? 'problems' : 'waits'].push(`${name}: the asset is ${e.status}, not verified`); continue; }
    if (tests.state !== 'ok') { out[release ? 'problems' : 'unknown'].push(`${name} cannot be checked: ${tests.why}`); continue; }
    const at = tests.runState(name);
    if (at !== 'Runnable') out.problems.push(`${name} is ${at ? `compiled and ${at}` : 'not a compiled test'}`);
  }
  return out;
}

const FIX = {
  drift: (e) => `if the change is meant, stamp it again: ${RUN} stamp ${e.canonicalPath}; else put the file back`,
  missing: (e) => `put the file back, or retire the asset: ${RUN} retire ${e.assetId}`,
  orphan: () => `${RUN} stamp <file> --id <id> --lane <lane> --class <class>; a picture, model or sound needs its ledger row first`,
  tests: (e) => `name its tests: ${RUN} stamp ${e.canonicalPath} --headless EditMode.<name> --playthrough PlayMode.<name>`,
  lane: () => `name a lane of ${LANES_REL}: ${RUN} stamp <file> --lane <lane>`,
  meta: () => 'commit the .meta the engine wrote beside it',
  library: () => `${RUN} catalog writes it again`,
  stamp: (e) => `${RUN} stamp ${e.canonicalPath}`,
  sheet: (e) => `${RUN} stamp <its frames' folder> --id ${e.assetId} makes the sheet again`,
};

/** What is wrong with one entry: [{ kind, path, why }]. */
function entryFindings(e, v) {
  const out = [];
  const bad = (kind, why, file = e.canonicalPath) => out.push({ kind, id: e.assetId, path: file, why, fix: (FIX[kind] || FIX.stamp)(e) });
  if (v.lanes === null) bad('lane', `lane "${e.systemLane}" cannot be checked: there is no ${LANES_REL}`);
  else if (!v.lanes.has(e.systemLane)) bad('lane', `its systemLane "${e.systemLane}" is not a lane of ${LANES_REL}`);
  if (e.status === 'planned') return out;
  const home = folderOf(e.canonicalPath);
  if (!e.canonicalPath.startsWith(`${ART}/`) || path.posix.basename(home) !== e.assetId) {
    bad('stamp', `it is not in its place, ${ART}/<domain>/${e.assetId}/`);
  }
  const stamp = readJson(stampFile(v.root, e.assetId), null);
  const facts = (x) => JSON.stringify([x?.canonicalPath, x?.sha256, list(x?.parts)]);
  if (!stamp) bad('stamp', `it has no stamp (${STAMPS_REL}/${e.assetId}.stamp.json)`);
  else if (facts(stamp) !== facts(e)) bad('stamp', 'its stamp and its ledger entry are not about the same files');
  for (const why of sharedProblems(e)) bad('stamp', why);
  if (v.frames && e.status !== 'deprecated') for (const why of sheetProblems(v.root, stamp?.sprites)) bad('sheet', why);
  for (const f of filesOf(e)) {
    if (!v.reader.has(f.file)) { if (e.status !== 'deprecated') bad('missing', 'the file is gone', f.file); continue; }
    if (!v.reader.same(f.file, f.sha256)) bad('drift', 'its SHA-256 is not its stamp\'s: it changed after it was stamped', f.file);
    if (!v.reader.has(`${f.file}.meta`)) bad('meta', 'it has no .meta beside it, so every machine gives it another guid', f.file);
  }
  return out;
}

/** All of it: { problems, warnings, entries }. release: every asset must be verified, by a list that is not stale. */
function judge(v) {
  const { root, cat, reader } = v;
  if (cat.why) {
    const lost = { check: 'catalog', kind: 'library', id: null, path: '', file: 'the ledger', why: cat.why, fix: 'put the ledger back' };
    return { problems: [lost], warnings: [] };
  }
  const problems = [];
  const warnings = [];
  const waits = [];
  const seen = new Set();
  const covered = new Set();
  const home = new Set();
  for (const e of cat.entries) {
    const shape = entryProblems(e);
    const id = String(e?.assetId);
    if (seen.has(id)) shape.push('two entries have this assetId');
    seen.add(id);
    if (shape.length) {
      problems.push({ kind: 'stamp', id, path: String(e?.canonicalPath || ''), why: shape.join('; '), fix: 'put the ledger back' });
      continue;
    }
    home.add(folderOf(e.canonicalPath));
    for (const f of filesOf(e)) covered.add(f.file);
    problems.push(...entryFindings(e, v));
    if (e.status === 'planned' || e.status === 'deprecated') continue;
    const t = testFindings(e, v);
    problems.push(...t.problems.map((why) => ({ kind: 'tests', id, path: e.canonicalPath, why, fix: FIX.tests(e) })));
    warnings.push(...t.unknown.map((why) => `${id}: ${why}`));
    if (t.waits.length) waits.push(id);
  }
  for (const f of reader.list().filter((x) => !covered.has(x))) {
    const why = home.has(folderOf(f)) ? 'the stamp of the asset whose folder it is in does not have it' : 'no entry of the catalog has it';
    problems.push({ kind: 'orphan', id: null, path: f, why, fix: FIX.orphan() });
  }
  const lib = libraryProblem(root, cat);
  if (lib) problems.push({ kind: 'library', id: null, path: '', file: LIBRARY_REL, why: lib, fix: FIX.library() });
  if (waits.length) {
    warnings.push(`${waits.length} asset(s) stamped and not verified yet (${listCut(waits, 5)}): when their tests are compiled,`
      + ` ${RUN} catalog`);
  }
  return { problems: problems.map((p) => ({ check: 'catalog', ...p, file: p.file || `${v.prefix}${p.path}` })), warnings };
}

const lanesOf = (root) => {
  const doc = readJson(path.join(root, LANES_REL), null);
  return Array.isArray(doc?.lanes) ? new Map(doc.lanes.map((l) => [l.laneId, l])) : null;
};
function viewOf(root, dir, more = {}) {
  return { root, dir, cat: readCatalog(root), lanes: lanesOf(root), tests: compiledTests(root, dir), reader: diskReader(dir),
    prefix: `${relPosix(root, dir)}/`.replace(/^\/$/, ''), release: false, frames: true, ...more };
}

/** Every rule on the whole project: { ok, problems, warnings, entries }. */
export function verifyCatalog({ root, dir = projectDirOf(root), release = false }) {
  const cat = readCatalog(root);
  const made = cat.entries.some((e) => e.sha256);
  if (!dir && !made && !cat.why) return { ok: true, problems: [], warnings: [], entries: cat.entries.length };
  const lost = { check: 'catalog', kind: 'library', id: null, file: 'engine/', path: '', why: cat.why || 'the catalog has assets and there'
    + ' is no engine project', fix: 'put it back' };
  const r = dir ? judge(viewOf(root, dir, { release })) : { problems: [lost], warnings: [] };
  return { ok: !r.problems.length, ...r, entries: cat.entries.length };
}

// ---------- the gates ----------

/** The studio whose ledger this is: root, or for a lane copy (its studio/ is a link) the main checkout. */
const mainOf = (root) => path.dirname(realOrResolved(path.join(root, 'studio')));
/** Where a stamp was made when that is not the main checkout's project: relative to the studio, or ''. */
export function awayFrom(root, dir) {
  const main = mainOf(root);
  const home = projectDirOf(main);
  return home && realOrResolved(home) === realOrResolved(dir) ? '' : relPosix(main, realOrResolved(dir));
}
/** The file a finding is about still waits in the lane that stamped it, with the stamped bytes. */
function inFlight(root, p, entries) {
  const at = p.id && readJson(stampFile(root, p.id), null)?.at;
  const f = at && filesOf(entries.find((e) => e.assetId === p.id) || {}).find((x) => x.file === p.path);
  const there = f && path.join(mainOf(root), at, f.file);
  return Boolean(there) && fs.existsSync(there) && hashFile(there) === f.sha256;
}
const text = (p) => `${p.file}: ${p.why} (${p.fix})`;

/**
 * The required gate `assets`: { problems, warnings } as lines. The catalog is shared by every lane and the files are not:
 * a lane copy, and the main checkout while the lane that stamped an asset has not landed, only name what is not there yet
 * (task done holds the lane to its own files). Uncataloged files fail with assetCatalog.strict and are named without it.
 */
export function catalogGate({ root }) {
  const pack = packageProblems({ root });
  const dir = projectDirOf(root);
  const r = verifyCatalog({ root, dir });
  const strict = readJson(path.join(root, 'studio', 'game.json'), null)?.assetCatalog?.strict === true;
  const lane = realOrResolved(root) !== mainOf(root);
  const { entries } = readCatalog(root);
  const soft = (p) => (p.kind === 'orphan' && (!strict || lane))
    || (['missing', 'drift', 'meta', 'sheet'].includes(p.kind) && (lane || inFlight(root, p, entries)));
  return { problems: [...r.problems.filter((p) => !soft(p)).map(text), ...pack.problems],
    warnings: [...r.problems.filter(soft).map(text), ...r.warnings, ...pack.warnings] };
}

/** The art files a change adds, changes or takes away, project-relative; an asset's .meta counts as the asset. */
function changedArt({ root, files, base }, prefix) {
  let all = files || String(process.env.STUDIO_GATE_CHANGED || '').split(',').filter(Boolean);
  if (!files && !all.length && base) {
    const d = git(root, 'diff', '--name-only', '--no-renames', String(base), '--', `${prefix}${ART}`);
    const u = git(root, 'ls-files', '--others', '--exclude-standard', '--', `${prefix}${ART}`);
    if (d.status !== 0 || u.status !== 0) throw new Error(`git cannot say what changed under ${prefix}${ART}: ${d.stderr || u.stderr}`);
    all = `${d.stdout}\n${u.stdout}`.split('\n');
  }
  return artOf(all, prefix);
}
const artOf = (all, prefix) => new Set(all.map((f) => slash(String(f).trim())).filter((f) => f.startsWith(`${prefix}${ART}/`))
  .map((f) => f.slice(prefix.length).replace(/\.meta$/i, '')).filter((f) => !f.split('/').some(ignored)));

/** Is a finding about this change: one of its files, or the entry one of its files belongs to? */
function touched(changed, entries) {
  const ids = new Set(entries.filter((e) => filesOf(e).some((f) => changed.has(f.file))).map((e) => e.assetId));
  return (p) => changed.has(p.path) || (p.id !== null && ids.has(p.id));
}

/** The class an asset had in the ledger of the base commit weighs less, and studio/game.json does not name the file. */
function roseSince({ root, base, cfg }, e, rel, game) {
  const r = base ? git(root, 'show', `${base}:./${cfg.manifest}`) : { status: 1 };
  if (r.status !== 0) return '';
  let was;
  try { was = list(JSON.parse(r.stdout).catalog).find((x) => x.assetId === e.assetId); } catch { return ''; }
  if (!was || was.assetClass === e.assetClass || game?.assets?.assetBudgets?.[rel]?.assetClass === e.assetClass) return '';
  const [a, b] = [was.assetClass, e.assetClass].map((cls) => resolveBudget(game, { cls }).budget);
  if (!BUDGET_NUMBERS.some((k) => b[k] > a[k])) return '';
  return `it was a ${was.assetClass} and is now a ${e.assetClass}, which may weigh more: the owner says so in studio/game.json`
    + ` ("assets": { "assetBudgets": { "${rel}": { "assetClass": "${e.assetClass}" } } })`;
}

/** The budget of the changed files as they are now: a stamp is no proof of its own. */
function budgetFindings(c, v, changed) {
  const game = readJson(path.join(c.root, 'studio', 'game.json'), null) || {};
  return v.cat.entries.filter((e) => ['stamped', 'verified'].includes(e.status)).flatMap((e) => {
    const mine = filesOf(e).map((f) => f.file).filter((f) => changed.has(f) && v.reader.has(f) && measured(f));
    return mine.flatMap((f) => {
      const file = `${v.prefix}${f}`;
      const said = [...judgeAsset(file, { root: c.root, game, row: { assetClass: e.assetClass }, cfg: c.cfg }).problems,
        roseSince(c, e, file, game)].filter(Boolean);
      const fix = 'make it lighter and stamp it again';
      return said.map((why) => ({ check: 'catalog', kind: 'budget', id: e.assetId, path: f, file, why, fix }));
    });
  });
}

/** The stage at task done, for core.mjs: { skip } or { problems, warn, data }. c: core.mjs's context. */
export function catalogOfChange(c) {
  const dir = projectDirOf(c.root);
  if (!dir) return { skip: 'there is no engine project' };
  if (!inside(dir, c.root)) return { skip: 'the engine project is a repository of its own: its lane check asks the catalog' };
  const prefix = `${relPosix(c.root, dir)}/`;
  const changed = changedArt(c, prefix);
  const madeOf = (e) => readJson(stampFile(c.root, e.assetId), null)?.sprites;
  for (const e of readCatalog(c.root).entries) if (touchesFrames(madeOf(e), c.list)) changed.add(e.canonicalPath);
  if (!changed.size) return { skip: `no file under ${ART} in the change` };
  const v = viewOf(c.root, dir);
  const r = judge(v);
  const mine = touched(changed, v.cat.entries);
  const older = r.problems.filter((p) => !mine(p));
  const hints = v.cat.entries.filter((e) => !e.shared && e.sha256 && mine({ path: e.canonicalPath, id: e.assetId }))
    .flatMap((e) => findShared({ root: c.root, sha256: e.sha256 }).hits)
    .map((h) => `${h.from} has the bytes of ${h.assetId} already (${h.sha256.slice(0, 12)}): take it over with ${h.take}`);
  return { problems: [...r.problems.filter(mine), ...budgetFindings(c, v, changed)],
    warn: [...older.slice(0, 10).map((p) => `older than this change: ${p.file}: ${p.why}`), ...r.warnings, ...hints],
    data: { files: [...changed].sort(), entries: v.cat.entries.length, older: older.length } };
}

/** The same question for a lane's commit: { problems, warnings } as lines. project: '' or 'engine/<name>/'. */
export function laneCatalog({ root, repo, head, paths }, project) {
  const changed = artOf(paths || [], project);
  if (!changed.size) return { problems: [], warnings: [] };
  const dir = path.join(repo, project);
  const v = viewOf(root, dir, { prefix: project, frames: !project,
    reader: gitReader({ repo, head, prefix: project, mine: (f) => changed.has(f) }) });
  const r = judge(v);
  const mine = r.problems.filter(touched(changed, v.cat.entries));
  return { problems: [...mine.map((p) => `asset catalog: ${text(p)}`), ...licenceFindings(root, v, changed)], warnings: [] };
}
