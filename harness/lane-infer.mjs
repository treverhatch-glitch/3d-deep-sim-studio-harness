/**
 * harness/lane-infer.mjs — a new task's lane: guessed from the paths and names its text gives, and checked when set.
 *
 * A web task: the paths in the text that exist in the main checkout give the lane (2.79.1): their common folder (two or
 * more), or the single file. 3.00 (b): an engine task (track engine:<x>, the engine's own repository) is guessed from
 * that repository's tree at its target branch (git ls-tree): paths, file names and class names (BoatPanel) of the text;
 * nothing found guesses nothing. checkLane reads a lane against the same tree: a lane spelled with the main checkout's
 * folder for the engine project is corrected, a new entry in an existing folder is kept, anything else is kept with a
 * warning naming the nearest real path. Pure reads; the caller prints what it found.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { engineRepo, engineTarget } from './engine-tracks.mjs';

const SKIP = /^(\.git|node_modules|\.studio|\.lanes)(\/|$)/;
const tokensOf = (text) => String(text || '').split(/[\s"'`,;()[\]{}<>]+/).map((raw) => raw.replace(/[.:!?]+$/, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
  .filter((t) => t && !t.startsWith('/') && !/^[a-z]:/i.test(t) && !t.split('/').includes('..') && !SKIP.test(t));

/** Repo-relative paths (forward slashes) named in `text` that exist under `root`. */
export function pathsNamed(text, root) {
  const found = [];
  for (const tok of tokensOf(text)) {
    if (!tok.includes('/') && !/\.[A-Za-z0-9]{1,6}$/.test(tok)) continue;
    let ok = false;
    try { ok = fs.existsSync(path.join(root, tok)); } catch { ok = false; }
    if (ok && !found.includes(tok)) found.push(tok);
  }
  return found;
}

/** The lane of the paths found: the single path, or the common folder of several (none at the root). */
function laneOfHits(files, isDir) {
  if (!files.length) return null;
  if (files.length === 1) return { lane: files[0], from: files, kind: isDir(files[0]) ? 'folder' : 'file' };
  const dirs = files.map((f) => (isDir(f) ? f : path.posix.dirname(f)).split('/').filter((x) => x && x !== '.'));
  const common = [];
  for (let i = 0; i < Math.min(...dirs.map((d) => d.length)); i += 1) {
    if (dirs.every((d) => d[i] === dirs[0][i])) common.push(dirs[0][i]); else break;
  }
  return common.length ? { lane: common.join('/'), from: files, kind: 'folder' } : null;
}

const fsIsDir = (root) => (p) => { try { return fs.statSync(path.join(root, p)).isDirectory(); } catch { return false; } };

/** { lane, from: [paths], kind } or null: a web task's lane from the paths its text names. */
export function inferLaneFromText(text, root) {
  return laneOfHits(pathsNamed(text, root), fsIsDir(root));
}

const trees = new Map();
/**
 * The engine repository's tree at its target branch (engines.<x>.target, else HEAD), without a checkout:
 * { repo, ref, files: Set, dirs: Map<dir, Set<name>> }, or null when the engine's work is in the studio's repository.
 */
export function engineTree(engine, { root } = {}) {
  const repo = engineRepo(engine, { root });
  if (!repo) return null;
  const target = engineTarget(engine, { root })?.cfg?.target;
  const has = (ref) => spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: repo, encoding: 'utf8', windowsHide: true }).status === 0;
  const ref = typeof target === 'string' && target && has(`refs/heads/${target}`) ? `refs/heads/${target}` : 'HEAD';
  const sha = String(spawnSync('git', ['rev-parse', ref], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout || '').trim();
  const key = `${repo}\0${sha}`;
  if (trees.has(key)) return trees.get(key);
  const r = spawnSync('git', ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', '-z', ref], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const files = new Set(String(r.stdout || '').split('\0').filter(Boolean));
  const dirs = new Map([['', new Set()]]);
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 0; i < parts.length; i += 1) {
      const d = parts.slice(0, i).join('/');
      if (!dirs.has(d)) dirs.set(d, new Set());
      dirs.get(d).add(parts[i]);
    }
  }
  const tree = { repo, ref: ref.replace(/^refs\/heads\//, ''), files, dirs };
  trees.set(key, tree);
  return tree;
}

/** A tree's view for checkLane: kind(p) 'file' | 'dir' | null, and the names in a folder. */
const treeView = (t) => ({ kind: (p) => (t.files.has(p) ? 'file' : t.dirs.has(p) ? 'dir' : null), names: (d) => [...(t.dirs.get(d) || [])] });
const fsView = (root) => ({
  kind: (p) => { try { return fs.statSync(path.join(root, p)).isDirectory() ? 'dir' : 'file'; } catch { return null; } },
  names: (d) => { try { return fs.readdirSync(path.join(root, d)); } catch { return []; } },
});

// A class name: two capitals or an underscore in a word of 4+ letters (BoatPanel, UIRoot, boat_panel); a file name has an extension.
const CLASS = (t) => /^[A-Za-z_][A-Za-z0-9_]{3,}$/.test(t) && /[a-z]/.test(t) && (/[A-Z][^A-Z]*[A-Z]/.test(t) || t.includes('_'));
const stemOf = (p) => path.posix.basename(p).split('.')[0].toLowerCase();

/**
 * An engine task's lane from its text, read in the engine repository's tree: { lane, from, kind } (lane null with
 * `why` when nothing matched), or null when the engine has no repository of its own (the caller guesses as for web).
 */
export function engineLaneFromText(text, engine, { root, tree = engineTree(engine, { root }) } = {}) {
  if (!tree) return null;
  const v = treeView(tree);
  const hits = [];
  const add = (p) => { if (!hits.includes(p)) hits.push(p); };
  const names = new Set();
  for (const tok of tokensOf(text)) {
    if (tok.includes('/')) { const p = correctedPath(tok, v, root) || tok; if (v.kind(p)) add(p); continue; }
    if (/\.[A-Za-z0-9]{1,6}$/.test(tok)) names.add(tok.toLowerCase());
    else if (CLASS(tok)) names.add(tok.toLowerCase());
  }
  if (names.size) {
    for (const f of tree.files) if (!f.endsWith('.meta') && (names.has(path.posix.basename(f).toLowerCase()) || names.has(stemOf(f)))) add(f);
    for (const d of tree.dirs.keys()) if (d && names.has(path.posix.basename(d).toLowerCase())) add(d);
  }
  const hit = laneOfHits(hits.sort(), (p) => v.kind(p) === 'dir');
  if (hit) return hit;
  const why = hits.length ? `the files it names (${hits.slice(0, 3).join(', ')}) share no folder` : `nothing in it names a file, folder or class in the ${engine} repository (${tree.files.size} files at ${tree.ref})`;
  return { lane: null, from: hits, why };
}

/** A path written with the main checkout's folder for the engine project (engine/_x/Assets/A), as the tree spells it. */
function correctedPath(p, v, root) {
  const segs = p.split('/');
  if (!root || v.kind(segs[0])) return null;
  for (let i = 1; i < Math.min(segs.length, 5); i += 1) {
    const rest = segs.slice(i).join('/');
    if (!(v.kind(rest) || v.kind(path.posix.dirname(rest)) === 'dir')) continue;
    if (fsView(root).kind(segs.slice(0, i).join('/')) === 'dir') return rest;
  }
  return null;
}

/** The nearest real path to a missing one: a same-named entry where it stops matching, else the last folder that exists. */
function nearest(p, v) {
  const segs = p.split('/');
  let at = '';
  for (const s of segs) {
    const next = at ? `${at}/${s}` : s;
    if (v.kind(next)) { at = next; continue; }
    const here = v.names(at);
    const near = here.find((n) => n.toLowerCase() === s.toLowerCase()) || here.find((n) => n.toLowerCase().startsWith(s.toLowerCase().slice(0, 4)));
    if (near) return `${at ? `${at}/` : ''}${near}${v.kind(at ? `${at}/${near}` : near) === 'dir' ? '/' : ''}`;
    return at ? `${at}/` : here.filter((n) => v.kind(n) === 'dir').slice(0, 4).map((n) => `${n}/`).join(' or ');
  }
  return at;
}

/**
 * Check a lane's entries where they will be worked: an engine task's in the engine repository's tree (`engine`), a web
 * task's in the main checkout (`root`). { entries (corrected), notes: [line], fixed: [{ from, to }] }. Never refuses.
 */
export function checkLane(entries, { engine = null, root, tree } = {}) {
  const t = engine ? (tree === undefined ? engineTree(engine, { root }) : tree) : null;
  if (engine && !t) return { entries, notes: [], fixed: [] };
  const v = t ? treeView(t) : fsView(root);
  const where = t ? `the ${engine} repository (${t.ref})` : 'the main checkout';
  const out = []; const notes = []; const fixed = [];
  for (const e of entries) {
    const [p, region] = [e.split('#')[0], e.includes('#') ? e.slice(e.indexOf('#')) : ''];
    const to = t && !v.kind(p) ? correctedPath(p, v, root) : null;
    if (to) { fixed.push({ from: p, to }); out.push(`${to}${region}`); notes.push(`${p} is the main checkout's spelling; in ${where} it is ${to}: the lane is set to ${to}.`); continue; }
    out.push(e);
    if (v.kind(p) || p === '') continue;
    const parent = path.posix.dirname(p);
    if (parent !== '.' && v.kind(parent) === 'dir') { notes.push(`${p} is new in ${where} (its folder ${parent}/ exists): kept as a new path.`); continue; }
    const near = nearest(p, v);
    notes.push(`no such path in ${where}: ${p}${near ? `; did you mean ${near}?` : ''} Kept as given: change it with npm run task -- lane <ID> <path> --by <you>.`);
  }
  return { entries: out, notes, fixed };
}
