/**
 * harness/engine-light.mjs — 3.70 (a): an engine lane's work copy is light by default. It holds every file except the
 * heavy ones, plus, in full, the folders the task's lane names. "Heavy" is read from the tree itself (`git ls-tree -r -l`):
 * a blob over engines.<x>.sparse.heavyOverKb (256) that is not text by the repo's own attributes or by a small list of
 * code and text extensions, and every Git LFS file. Small files and .meta files always stay, so the folders are whole.
 * The patterns go in the worktree's own info/sparse-checkout (non-cone), and only the harness's own git runs in the copy
 * pass core.sparseCheckout on the command line: the engine repo's shared config is never changed (as engine-rules.mjs
 * rulesCheckout does). Git marks the left-out files skip-worktree in the copy's index, so `git status`, `git add -A` and
 * `git commit -a` see them as unchanged: a commit from a light copy keeps them as they are. The heavy list is cached per
 * target tree in .studio/engine/light/, each copy's measured size in .studio/engine/copies/<task>.json. Config: studio/game.json
 * engines.<x>.sparse { light (false: full copies), heavyOverKb, keep, leaveOut }, all optional (docs/ENGINE-TRACK.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, writeJson } from './fsafe.mjs';
import { sparseLines, taskScope } from './lane-sparse.mjs';

export const LIGHT_MARK = '# light work copy (harness/engine-light.mjs): heavy files left out';
/** What the harness's own git passes in a light copy: the patterns apply for that one command. */
export const SPARSE_ON = ['-c', 'core.sparseCheckout=true', '-c', 'core.sparseCheckoutCone=false'];
const SCAN_V = 1;
const MB = 1024 * 1024;
/** Code and text an agent reads, whatever its size. */
const TEXT_EXT = new Set(['cs', 'json', 'asmdef', 'asmref', 'meta', 'md', 'txt', 'yaml', 'yml', 'shader', 'hlsl', 'cginc', 'compute',
  'uss', 'uxml', 'xml', 'csproj', 'sln', 'props', 'targets', 'gd', 'gdshader', 'tscn', 'tres', 'godot', 'cpp', 'cc', 'c', 'h', 'hpp',
  'ini', 'cfg', 'toml', 'js', 'mjs', 'cjs', 'ts', 'py', 'lua', 'glsl', 'csv', 'html', 'css', 'sh', 'bat', 'ps1', 'cmd', 'uproject',
  'uplugin', 'unity', 'prefab', 'asset', 'mat', 'anim', 'controller', 'inputactions', 'shadergraph', 'shadersubgraph', 'editorconfig',
  'gitignore', 'gitattributes', 'rsp', 'config']);

const norm = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
const plainPath = (p) => Boolean(p) && !p.split('/').includes('..') && !/^[A-Za-z]:/.test(p) && !/[\n\r]/.test(p);
const extOf = (p) => { const b = p.slice(p.lastIndexOf('/') + 1); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i + 1) : ''; };
const esc = (s) => s.replace(/[*?[\]\\]/g, '\\$&').replace(/ $/, '\\ ');
const out = (r) => String(r?.stdout || '').trim();
const defaultRun = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * MB });

/** engines.<x>.sparse's light keys -> { on, overKb, keep, leaveOut }. */
export function lightConfig(cfg) {
  const s = cfg?.sparse && typeof cfg.sparse === 'object' ? cfg.sparse : {};
  const list = (v) => (Array.isArray(v) ? v : []).map(norm).filter(plainPath);
  const kb = Number(s.heavyOverKb);
  return { on: s.light !== false, overKb: Number.isFinite(kb) && kb > 0 ? kb : 256, keep: list(s.keep), leaveOut: list(s.leaveOut),
    paths: list(s.paths) };
}

/** The blobs of `tree`: [{ p, s }] (`git ls-tree -r -l -z`), or null. */
function listTree(repo, tree, run) {
  const r = run(repo, ['ls-tree', '-r', '-l', '-z', '--full-tree', tree]);
  if (r.status !== 0) return null;
  const files = [];
  for (const rec of String(r.stdout || '').split('\0')) {
    const m = rec.match(/^\d+ blob [0-9a-f]+\s+(\d+)\t(.+)$/s);
    if (m) files.push({ p: m[2], s: Number(m[1]) });
  }
  return files;
}

/** binary / text / diff / filter of `paths` by the repo's attributes (from the tree where git can, else the checkout). */
function attrsOf(repo, tree, paths) {
  const res = new Map();
  if (!paths.length) return res;
  const ask = (pre) => spawnSync('git', ['check-attr', ...pre, '-z', '--stdin', 'binary', 'text', 'diff', 'filter'],
    { cwd: repo, input: `${paths.join('\0')}\0`, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * MB });
  let r = ask(['--source', tree]);
  if (r.status !== 0) r = ask([]);
  if (r.status !== 0) return res;
  const parts = String(r.stdout || '').split('\0');
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const a = res.get(parts[i]) || {};
    a[parts[i + 1]] = parts[i + 2];
    res.set(parts[i], a);
  }
  return res;
}

/** Is this file heavy? Over the limit and not text, or a Git LFS file. */
function heavyOf(f, attrs, limit) {
  const a = attrs.get(f.p) || {};
  if (a.filter === 'lfs') return true;
  if (f.s <= limit) return false;
  const e = extOf(f.p).toLowerCase();
  if (e === 'meta' || (TEXT_EXT.has(e) && a.binary !== 'set' && a.text !== 'unset')) return false;
  if (a.binary === 'set' || a.text === 'unset' || a.diff === 'unset') return true;
  return !(a.text === 'set' || a.diff === 'set');
}

/**
 * The exclusion lines: per extension, the shallowest folder where every file of it is heavy gets one line (`!/Art/**\/*.png`);
 * a heavy file beside a small one of its extension, or with none, gets its own. Measured on 49,920 made-up files in 2,600
 * folders (18,720 heavy .png/.fbx/.wav with their .meta; a fifth of the folders mix small and big pictures), Linux, git 2.43:
 * 2,085 lines, checkout 3.3 s (full 2.9 s); one line per heavy file (18,721 lines) took 15.6 s, so lines go by folder.
 */
export function excludeLines(files) {
  const dirsOf = (p) => {
    const o = [''];
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) o.push(p.slice(0, i));
    return o;
  };
  const keptUnder = new Set();
  for (const f of files) {
    const e = extOf(f.p).toLowerCase();
    if (!f.h && e) for (const d of dirsOf(f.p)) keptUnder.add(`${d}\0${e}`);
  }
  const lines = new Set();
  for (const f of files) {
    if (!f.h) continue;
    const e = extOf(f.p);
    const d = /^[\w-]+$/.test(e) ? dirsOf(f.p).find((x) => !keptUnder.has(`${x}\0${e.toLowerCase()}`)) : undefined;
    lines.add(d === undefined ? `!/${esc(f.p)}` : d === '' ? `!/**/*.${e}` : `!/${esc(d)}/**/*.${e}`);
  }
  return [...lines].sort();
}

const scanDir = (root) => path.join(root, '.studio', 'engine', 'light');

/**
 * The heavy list of `tree` at `overKb`: { tree, overKb, count, bytes, heavy: [[path, size]], exclude: [lines], cached },
 * from the cache in the state folder when it has this tree, else one ls-tree walk (cached for the next copy). null: git
 * could not list it.
 */
export function scanTree({ repo, tree, overKb = 256, root, run = defaultRun }) {
  const f = root ? path.join(scanDir(root), `${tree}-${overKb}.json`) : null;
  const c = f ? readJson(f, null) : null;
  if (c && c.v === SCAN_V && c.tree === tree && Array.isArray(c.heavy) && Array.isArray(c.exclude)) return { ...c, cached: true };
  const files = listTree(repo, tree, run);
  if (!files) return null;
  const limit = overKb * 1024;
  const lfs = files.some((x) => /(^|\/)\.gitattributes$/.test(x.p));
  const ask = files.filter((x) => (x.s > limit && !TEXT_EXT.has(extOf(x.p).toLowerCase())) || (lfs && x.s < 1024));
  const attrs = attrsOf(repo, tree, ask.map((x) => x.p));
  for (const x of files) x.h = heavyOf(x, attrs, limit);
  const heavy = files.filter((x) => x.h);
  const bytes = files.reduce((n, x) => n + x.s, 0);
  const rec = { v: SCAN_V, tree, overKb, count: files.length, bytes, heavy: heavy.map((x) => [x.p, x.s]), exclude: excludeLines(files) };
  if (f) {
    try {
      writeJson(f, rec);
      const old = fs.readdirSync(scanDir(root)).map((n) => path.join(scanDir(root), n));
      old.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      for (const o of old.slice(12)) fs.rmSync(o, { force: true });
    } catch { /* a cache */ }
  }
  return { ...rec, cached: false };
}

/** The task's lane folders on the board: `task lane` (studio/task-holds.json), else --lane/--paths when it was added. */
export function laneKeep(root, task) {
  if (!task) return [];
  const h = readJson(path.join(root, 'studio', 'task-holds.json'), {})?.tasks?.[task];
  const lane = h && 'lane' in h ? h.lane || '' : null;
  let keep = [];
  try { keep = taskScope(task, lane === null ? {} : { lane, events: [] }).keep; } catch { keep = []; }
  return keep.map(norm).filter(plainPath);
}

/** The whole pattern file: everything, minus the heavy lines and leaveOut, plus keep, sparse.paths and the lane folders. */
export function lightPatterns(scan, { keep = [], leaveOut = [], lane = [] } = {}) {
  const neg = leaveOut.flatMap((g) => sparseLines(g, { neg: true }));
  const pos = [...new Set([...keep, ...lane])].flatMap((g) => sparseLines(g));
  return [LIGHT_MARK, '/*', ...scan.exclude, ...neg, ...pos];
}

/** The worktree's own git folder (its .git file's gitdir), or null. */
function gitDirOf(dir) {
  try {
    const m = fs.readFileSync(path.join(dir, '.git'), 'utf8').match(/^gitdir:\s*(.+)$/m);
    return m ? path.resolve(dir, m[1].trim()) : null;
  } catch { return null; }
}
const patternFile = (dir) => { const gd = gitDirOf(dir); return gd ? path.join(gd, 'info', 'sparse-checkout') : null; };

/** Is `dir` a light copy? { light, lines }. Read from its own info/sparse-checkout, no git run. */
export function lightState(dir) {
  const f = patternFile(dir);
  let t = '';
  try { t = f ? fs.readFileSync(f, 'utf8') : ''; } catch { t = ''; }
  const lines = t.split(/\r?\n/).filter(Boolean);
  return { light: lines[0] === LIGHT_MARK, lines };
}
/** The flags the harness's own git passes in `dir` (a light copy: the patterns; else none). */
export const lightFlags = (dir) => (lightState(dir).light ? SPARSE_ON : []);

/**
 * Before the checkout of a new worktree (made with --no-checkout): work out the light patterns and write them.
 * light = { cfg, task, root }. { on: true, scan, patterns } | { on: false, why } (nothing to leave out, or off).
 */
export function prepareLight({ dir, light, run = defaultRun }) {
  const lc = lightConfig(light?.cfg);
  if (!lc.on) return { on: false, why: 'engines.<x>.sparse.light is false' };
  const tree = out(run(dir, ['rev-parse', 'HEAD^{tree}']));
  if (!/^[0-9a-f]{40,64}$/.test(tree)) return { on: false, why: 'the copy\'s tree could not be read', error: true };
  const scan = scanTree({ repo: dir, tree, overKb: lc.overKb, root: light.root, run });
  if (!scan) return { on: false, why: 'git ls-tree failed', error: true };
  if (!scan.exclude.length && !lc.leaveOut.length) return { on: false, why: 'nothing heavy in the tree', scan };
  const patterns = lightPatterns(scan, { keep: [...lc.keep, ...lc.paths], leaveOut: lc.leaveOut, lane: laneKeep(light.root, light.task) });
  const f = patternFile(dir);
  if (!f) return { on: false, why: 'the copy\'s git folder was not found', error: true };
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${patterns.join('\n')}\n`); } catch (e) {
    return { on: false, why: e.message, error: true };
  }
  return { on: true, scan, patterns };
}

/** The left-out entries of a copy's index (skip-worktree): [{ p, oid }]. */
function leftOutOf(dir, run) {
  const r = run(dir, ['ls-files', '-t', '-s', '-z']);
  if (r.status !== 0) return null;
  return String(r.stdout || '').split('\0').filter((l) => l.startsWith('S ')).map((l) => {
    const m = l.match(/^S \d+ ([0-9a-f]+) \d+\t(.+)$/s);
    return m ? { oid: m[1], p: m[2] } : null;
  }).filter(Boolean);
}

/** Sizes of blobs by id (one cat-file call). */
function blobSizes(dir, oids) {
  const res = new Map();
  if (!oids.length) return res;
  const r = spawnSync('git', ['cat-file', '--batch-check=%(objectname) %(objectsize)'],
    { cwd: dir, input: `${oids.join('\n')}\n`, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * MB });
  for (const l of String(r.stdout || '').split(/\r?\n/)) { const [o, s] = l.split(' '); if (/^\d+$/.test(s || '')) res.set(o, Number(s)); }
  return res;
}

/**
 * The copy's size from its index, once after the checkout: the tree's bytes minus the left-out files'. With no scan (a
 * full copy made with light off) one ls-tree walk. { bytes, fullBytes, leftOut, mb, light }.
 */
export function measureCopy(dir, { scan = null, run = defaultRun } = {}) {
  let full = scan?.bytes;
  if (!Number.isFinite(full)) {
    const files = listTree(dir, 'HEAD', run);
    full = files ? files.reduce((n, x) => n + x.s, 0) : 0;
  }
  const left = leftOutOf(dir, run) || [];
  const known = new Map((scan?.heavy || []).map(([p, s]) => [p, s]));
  const ask = blobSizes(dir, left.filter((x) => !known.has(x.p)).map((x) => x.oid));
  const gone = left.reduce((n, x) => n + (known.get(x.p) ?? ask.get(x.oid) ?? 0), 0);
  const bytes = Math.max(0, full - gone);
  return { bytes, fullBytes: full, leftOut: left.length, mb: Math.round((bytes / MB) * 10) / 10, light: lightState(dir).light };
}

const copyFile = (root, task) => path.join(root, '.studio', 'engine', 'copies', `${String(task).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
export const readCopy = (root, task) => readJson(copyFile(root, task), null);
export function recordCopy(root, task, rec) {
  try { writeJson(copyFile(root, task), { task, ...rec, at: new Date().toISOString() }); } catch { /* the list measures again */ }
}

/** After the checkout: measure, record, and say. { bytes, fullBytes, leftOut, mb, light, cached? }. */
export function finishCopy({ dir, light, lt, run = defaultRun }) {
  const m = measureCopy(dir, { scan: lt?.scan || null, run });
  const rec = { ...m, lines: lightState(dir).lines.length, ...(lt?.scan ? { cached: lt.scan.cached, tree: lt.scan.tree } : {}) };
  if (light?.root && light.task) recordCopy(light.root, light.task, rec);
  return rec;
}

/** The stored size of a copy, measured again (and stored) when it has none or its patterns changed (--add, --full). */
export function copySize(root, task, dir) {
  const r = readCopy(root, task);
  const st = lightState(dir);
  if (r && Number.isFinite(r.mb) && r.light === st.light && (r.lines ?? st.lines.length) === st.lines.length) return r;
  const m = { ...measureCopy(dir), lines: st.lines.length };
  recordCopy(root, task, m);
  return m;
}

/** The brief's line for a light copy: what was left out, and how to get a file. '' for a full copy. */
export function lightLine(task, copy) {
  if (!copy?.light) return '';
  const mb = Math.round(((copy.fullBytes - copy.bytes) / MB) * 10) / 10;
  const what = `${copy.leftOut} big binary file(s) (${mb} MB of art, models, sound and the like) are left out`;
  return `This work copy is light: ${what}, the lane is whole; to get one: npm run engine -- lane ${task} --add <file or folder>.`;
}

/** The paths after --add on a command line, or null (no --add). */
export const addArgs = (argv) => (argv.includes('--add') ? argv.slice(argv.indexOf('--add') + 1).filter((a) => !a.startsWith('--')) : null);

/** Add paths to a light copy (appended patterns, then a reapply). { ok, added } | { error }. */
export function widenLight(dir, paths, { run = defaultRun } = {}) {
  const want = [...new Set((paths || []).map(norm))];
  if (!want.length || !want.every(plainPath)) return { error: 'name a file or folder inside the repo (no "..", no drive letter)' };
  const st = lightState(dir);
  if (!st.light) return { ok: true, added: [], already: true };
  const merging = run(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
  if (merging) return { error: 'a merge is in progress there: finish it or abort it first' };
  const lines = want.flatMap((p) => sparseLines(p)).filter((l) => !st.lines.includes(l));
  if (!lines.length) return { ok: true, added: [] };
  try { fs.appendFileSync(patternFile(dir), `${lines.join('\n')}\n`); } catch (e) { return { error: e.message }; }
  const r = run(dir, [...SPARSE_ON, 'sparse-checkout', 'reapply']);
  if (r.status !== 0) return { error: `git sparse-checkout reapply failed: ${String(r.stderr || '').trim().split('\n').pop()}` };
  return { ok: true, added: want };
}

/** Make a light copy full: every file checked out, then the pattern file goes. { ok } | { error }. */
export function fullLight(dir, { run = defaultRun } = {}) {
  const f = patternFile(dir);
  try { fs.writeFileSync(f, '/*\n'); } catch (e) { return { error: e.message }; }
  const r = run(dir, [...SPARSE_ON, 'sparse-checkout', 'reapply']);
  if (r.status !== 0) return { error: `git sparse-checkout reapply failed: ${String(r.stderr || '').trim().split('\n').pop()}` };
  try { fs.rmSync(f, { force: true }); } catch { /* an empty include-all list is harmless */ }
  return { ok: true };
}

/** After a merge or an abort in a light copy: files outside the patterns that git wrote go again. */
export function reapplyLight(dir, { run = defaultRun } = {}) {
  if (lightState(dir).light) run(dir, [...SPARSE_ON, 'sparse-checkout', 'reapply']);
}

/**
 * Why a landed engine pass's copy must stay ('' when nothing says so): its HEAD has a commit not on the engine's target.
 * The task's engine and the target come from .studio/engine/tasks.json and studio/game.json; anything unreadable: ''.
 */
export function unlandedWhy({ root, task, dir }) {
  const eng = readJson(path.join(root, '.studio', 'engine', 'tasks.json'), {})?.[task]?.engine;
  const target = eng ? readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.[eng]?.target : null;
  if (!target || typeof target !== 'string') return '';
  const g = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true });
  if (g('rev-parse', '--verify', '--quiet', `refs/heads/${target}`).status !== 0) return '';
  const r = g('merge-base', '--is-ancestor', 'HEAD', `refs/heads/${target}`);
  return r.status === 1 ? `it holds a commit not on ${target} (unlanded work is never removed)` : '';
}

/** Rows' size column and the total line for a listing. rows: [{ task, size, mb }]. */
export function totalLine(rows) {
  const mb = Math.round(rows.reduce((n, r) => n + (Number(r.mb) || 0), 0) * 10) / 10;
  const n = (k) => rows.filter((r) => r.size === k).length;
  const kinds = `${n('light')} light, ${n('full')} full, ${n('sparse')} sparse`;
  return `total: ${rows.length} engine work cop${rows.length === 1 ? 'y' : 'ies'}, ${mb} MB (${kinds})`;
}

/** `npm run lanes`'s engine part: one line per engine work copy with its stored size, and the total. [] when there are none. */
export function copiesText(rows) {
  if (!rows?.length) return [];
  return ['Engine work copies:', ...rows.map((r) => `  ${r.task} ${r.size} ${r.mb ?? '?'} MB ${r.state}`), `  ${totalLine(rows)}`];
}
