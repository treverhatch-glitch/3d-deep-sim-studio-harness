#!/usr/bin/env node
/**
 * harness/unity-yaml-lint.mjs — checks a Unity project's text assets before an editor is paid for: .meta pairing and
 * guids, guid references, YAML headers, conflict markers, tabs, asmdefs. Pure Node, no Unity.
 *   node harness/unity-yaml-lint.mjs <projectDir> [files...]
 * The stop hook calls lintUnityFiles on the session's changed files; a land gate calls unityPreLint on its branches.
 * Findings are about the files given (all files when none are given), so old breakage elsewhere blocks nobody.
 * Missing .meta is judged only in a project that commits script metas (a never-imported template has none).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STUDIO_STATE_DIR } from './event.mjs';
import { realOrResolved, sha256Hex } from './helpers.mjs';

const UNITY_PATH = /(^|\/)(Assets|Packages|ProjectSettings)(\/|$)/;
const YAML_EXT = /\.(unity|prefab|mat|asset|anim|controller|overrideController|mixer|playable|lighting|spriteatlas|physicMaterial)$/i;
const ASM_EXT = /\.(asmdef|asmref)$/i;
const TEXT_EXT = /\.(cs|json|shader|hlsl|uss|uxml|inputactions|meta)$/i;
const BUILTIN_GUID = /^(0{32}|0{16}[ef]0{15})$/i;
const MAX_PROBLEMS = 30;
/** Names Unity never imports, so they carry no .meta. */
const ignored = (name) => /^\.|~$|\.tmp$|^cvs$/i.test(name);
const readable = (rel) => YAML_EXT.test(rel) || ASM_EXT.test(rel) || TEXT_EXT.test(rel);
const note = (s) => process.stderr.write(`[unity-yaml-lint] ${s}\n`);
const parseMeta = (text) => [(/^guid:[ \t]*(\S*)/m.exec(text) || [])[1] || '', /^folderAsset:[ \t]*yes/m.test(text)];

/** An index file of one project, in the studio's state folder: a project or gate checkout must stay clean. */
export const indexFile = (dir, kind) => path.join(STUDIO_STATE_DIR, 'unity-lint',
  `${sha256Hex(realOrResolved(dir)).slice(0, 16)}-${kind}.json`);

/** An index file, {} when absent or unreadable; a failed write only costs the next run. */
function readCache(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') note(`cache rebuilt: ${e.message}`);
    return {};
  }
}
function writeCache(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch (e) { note(`cache not written: ${e.message}`); }
}

function walk(dir, rel, out) {
  let list;
  try { list = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return out;
    throw e;
  }
  for (const e of list) {
    if (ignored(e.name)) continue;
    const r = `${rel}/${e.name}`;
    out.set(r, e.isDirectory());
    if (e.isDirectory()) walk(dir, r, out);
  }
  return out;
}

/** The working tree as a source: entries (path -> is a folder), read, and the meta index cached by mtime and size. */
function fsSource(dir) {
  const entries = walk(dir, 'Packages', walk(dir, 'Assets', new Map()));
  const read = (rel) => {
    try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'EISDIR' || e.code === 'ENOTDIR') return null;
      throw e;
    }
  };
  const metas = () => {
    const file = indexFile(dir, 'metas');
    const was = readCache(file);
    const now = {};
    let fresh = 0;
    for (const [rel, isDir] of entries) {
      if (isDir || !rel.endsWith('.meta')) continue;
      const st = fs.statSync(path.join(dir, rel));
      const hit = was[rel];
      if (hit && hit[0] === st.mtimeMs && hit[1] === st.size) { now[rel] = hit; continue; }
      now[rel] = [st.mtimeMs, st.size, ...parseMeta(read(rel) || '')];
      fresh += 1;
    }
    if (fresh || Object.keys(was).length !== Object.keys(now).length) writeCache(file, now);
    return new Map(Object.entries(now).map(([rel, v]) => [rel, { guid: v[2], folder: v[3] }]));
  };
  return { entries, read, metas, preload: () => {}, git: false };
}

function git(cwd, args, input) {
  const r = spawnSync('git', args, { cwd, input, windowsHide: true, timeout: 20000, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { status: r.status, out: r.stdout, err: String(r.stderr) };
}

function gitOk(cwd, args, input) {
  const r = git(cwd, args, input);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed (${r.status}): ${r.err.slice(0, 200)}`);
  return r.out;
}

/** A committed tree as a source (a branch merged onto its target): the same shape as fsSource. */
function gitSource(dir, tree, prefix) {
  const specs = ['Assets', 'Packages', 'ProjectSettings'].map((d) => `${prefix}${d}`);
  const listed = String(gitOk(dir, ['ls-tree', '-r', '-z', '--full-tree', tree, '--', ...specs])).split('\0').filter(Boolean);
  const entries = new Map();
  const blobs = new Map();
  for (const row of listed) {
    const [head, full] = row.split('\t');
    const parts = full.slice(prefix.length).split('/');
    if (parts.slice(1).some(ignored)) continue;
    for (let i = 2; i < parts.length; i += 1) entries.set(parts.slice(0, i).join('/'), true);
    entries.set(parts.join('/'), false);
    blobs.set(parts.join('/'), head.split(' ')[2]);
  }
  const texts = new Map();
  const preload = (rels) => {
    const want = rels.filter((r) => blobs.has(r) && !texts.has(r));
    if (!want.length) return;
    const out = gitOk(dir, ['cat-file', '--batch'], want.map((r) => `${blobs.get(r)}\n`).join(''));
    let at = 0;
    for (const rel of want) {
      const end = out.indexOf(10, at);
      const size = Number(String(out.subarray(at, end)).split(' ')[2]);
      texts.set(rel, out.toString('utf8', end + 1, end + 1 + size));
      at = end + 2 + size;
    }
  };
  const read = (rel) => { preload([rel]); return texts.has(rel) ? texts.get(rel) : null; };
  const metas = () => {
    const rels = [...blobs.keys()].filter((r) => r.endsWith('.meta') && !r.startsWith('ProjectSettings/'));
    preload(rels);
    return new Map(rels.map((r) => { const [guid, folder] = parseMeta(texts.get(r)); return [r, { guid, folder }]; }));
  };
  return { entries, read, metas, preload, git: true };
}

/** guids of the downloaded packages (Library/PackageCache), cached per package folder: those never change in place. */
export function packageGuids(dir) {
  const base = path.join(dir, 'Library', 'PackageCache');
  let names;
  try { names = fs.readdirSync(base); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  const file = indexFile(dir, 'packages');
  const was = readCache(file);
  const guids = new Set();
  let fresh = false;
  for (const name of names) {
    const key = path.join(base, name);
    if (!was[key]) {
      const found = [...walk(base, name, new Map()).keys()].filter((r) => r.endsWith('.meta'));
      was[key] = found.map((r) => parseMeta(fs.readFileSync(path.join(base, r), 'utf8'))[0]);
      fresh = true;
    }
    for (const g of was[key]) guids.add(g.toLowerCase());
  }
  if (fresh) writeCache(file, was);
  return guids;
}

/** Asset and .meta come in pairs under Assets/, for each path in scope (and the folders above it). */
function pairing(src, metas, scope, add) {
  const tracked = [...metas.keys()].some((r) => r.startsWith('Assets/') && /\.(cs|asmdef)\.meta$/.test(r));
  const seen = new Set();
  const one = (asset) => {
    if (seen.has(asset) || !asset.startsWith('Assets/') || asset.split('/').some(ignored)) return;
    seen.add(asset);
    const meta = metas.get(`${asset}.meta`);
    if (src.entries.has(asset)) {
      if (!meta && tracked) add(asset, `has no .meta (${asset}.meta): add one with a new 32-hex guid, or let Unity import it`);
    } else if (meta && !(src.git && meta.folder)) add(`${asset}.meta`, 'its asset is gone: delete the .meta or restore the asset');
  };
  for (const rel of scope) {
    const asset = rel.replace(/\.meta$/, '');
    one(asset);
    const parts = asset.split('/');
    for (let i = 2; i < parts.length; i += 1) one(parts.slice(0, i).join('/'));
  }
}

function guids(metas, scope, add) {
  const byGuid = new Map();
  for (const [rel, m] of metas) {
    if (scope.has(rel) && !/^[0-9a-f]{32}$/i.test(m.guid)) add(rel, `guid "${m.guid.slice(0, 40)}" is not 32 hex characters`);
    if (!m.guid) continue;
    const g = m.guid.toLowerCase();
    byGuid.set(g, [...(byGuid.get(g) || []), rel]);
  }
  for (const [g, rels] of byGuid) {
    const mine = rels.length > 1 && rels.find((r) => scope.has(r));
    if (mine) add(mine, `duplicate guid ${g}, also in ${rels.filter((r) => r !== mine).join(', ')}`);
  }
  return new Set(byGuid.keys());
}

function textRules(rel, text, add) {
  const conflict = /^(<{7}|>{7})( |\r?$)/m.exec(text);
  if (conflict) add(`${rel}:${text.slice(0, conflict.index).split('\n').length}`, 'merge conflict marker');
  const yaml = YAML_EXT.test(rel);
  if (!yaml && !rel.endsWith('.meta')) return;
  const tab = /^ *\t/m.exec(text);
  if (tab) add(`${rel}:${text.slice(0, tab.index).split('\n').length}`, 'tab indentation (YAML takes spaces only)');
  if (!yaml) return;
  if (!/^\uFEFF?%YAML /.test(text)) add(rel, 'does not start with a %YAML header');
  else if (!/^--- !u!\d+ &-?\d+/m.test(text)) add(rel, 'has no "--- !u!" document header');
  else if (/^---(?! !u!\d+ &-?\d+)/m.test(text)) add(rel, 'has a "---" document line that is not a "--- !u!<class> &<id>" header');
}

/** The guid references of one file, each with whether its target usually lives in a downloaded package. */
function references(rel, text) {
  if (ASM_EXT.test(rel)) return [...text.matchAll(/"GUID:([^"]*)"/g)].map((m) => ({ guid: m[1], packaged: true }));
  if (!YAML_EXT.test(rel)) return [];
  // Only the object-reference form: a mixer's own "guid:" fields name no asset.
  const found = text.matchAll(/^(.*?)\{fileID:\s*-?\d+,\s*guid:\s*([0-9A-Za-z]+)/gm);
  return [...found].map((m) => ({ guid: m[2], packaged: /m_(Script|Shader):/.test(m[1]) }));
}

function asmdefs(src, scope, add) {
  if (![...scope].some((r) => /\.asmdef$/i.test(r))) return;
  const all = [...src.entries].filter(([r, isDir]) => !isDir && /\.asmdef$/i.test(r)).map(([r]) => r);
  src.preload(all);
  const names = new Map();
  for (const rel of all) {
    let name = null;
    try { name = JSON.parse(src.read(rel).replace(/^\uFEFF/, '')).name; } catch (e) {
      if (scope.has(rel)) add(rel, `is not valid JSON: ${String(e.message).slice(0, 120)}`);
      continue;
    }
    if (typeof name !== 'string' || !name) { if (scope.has(rel)) add(rel, 'has no "name"'); continue; }
    names.set(name, [...(names.get(name) || []), rel]);
  }
  for (const [name, rels] of names) {
    const mine = rels.length > 1 && rels.find((r) => scope.has(r));
    if (mine) add(mine, `assembly name "${name}" is also used by ${rels.filter((r) => r !== mine).join(', ')}`);
  }
}

/** Without the package cache, a project with registry packages can't prove a script, shader or asmdef guid wrong. */
function packagesUnread(src, cached) {
  if (cached) return false;
  try {
    const deps = JSON.parse((src.read('Packages/manifest.json') || '{}').replace(/^\uFEFF/, '')).dependencies || {};
    return Object.keys(deps).some((k) => !k.startsWith('com.unity.modules.'));
  } catch (e) {
    note(`Packages/manifest.json not read: ${e.message}`);
    return false;
  }
}

/** The changed paths as a set, a changed folder standing for everything under it; no list: every file. */
function scopeOf(src, dir, changed) {
  const scope = new Set();
  for (const rel of changed || src.entries.keys()) {
    const folder = rel.replace(/\/$/, '');
    // git status names a new folder, not its files.
    if (changed && src.entries.get(folder)) {
      scope.add(folder);
      for (const r of src.entries.keys()) if (r.startsWith(`${folder}/`)) scope.add(r);
    } else scope.add(rel);
  }
  if (!changed) for (const r of walk(dir, 'ProjectSettings', new Map()).keys()) scope.add(r);
  return scope;
}

/**
 * Guids the committed assets already reference and no committed .meta declares: package assets, as far as can be told
 * without the package cache. Empty outside a git repository.
 */
function committedForeign(dir, ref, wanted) {
  const grep = (spec) => {
    const r = git(dir, ['grep', '-h', '-o', '-F', ...wanted.flatMap((g) => ['-e', g]), ref, '--', spec]);
    if (r.status > 1) note(`committed references not read: ${r.err.slice(0, 200).trim()}`);
    return new Set(r.status === 0 ? String(r.out).split(/\s+/).map((g) => g.toLowerCase()).filter(Boolean) : []);
  };
  const used = grep(':(top,exclude)*.meta');
  const declared = grep(':(top)*.meta');
  return new Set([...used].filter((g) => !declared.has(g)));
}

/** Every guid a file refers to resolves: in the project, its packages, or (no package cache) the committed assets. */
function checkRefs({ src, dir, ref, add }, texts, known) {
  const open = [];
  for (const [rel, text] of texts) {
    for (const r of references(rel, text)) {
      const g = r.guid.toLowerCase();
      if (!BUILTIN_GUID.test(g) && !known.has(g)) open.push({ rel, g, packaged: r.packaged });
    }
  }
  if (!open.length) return;
  const packages = packageGuids(dir);
  let left = open.filter((o) => !packages?.has(o.g));
  if (left.length && packagesUnread(src, packages)) {
    const hard = left.filter((o) => !o.packaged);
    const foreign = hard.length ? committedForeign(dir, ref, [...new Set(hard.map((o) => o.g))]) : new Set();
    const sure = hard.filter((o) => !foreign.has(o.g));
    note(`${left.length - sure.length} package reference(s) not verified: ${path.join(dir, 'Library', 'PackageCache')} is absent`);
    left = sure;
  }
  for (const line of new Set(left.map((o) => `${o.rel}\n${o.g}`))) {
    const [rel, g] = line.split('\n');
    add(rel, `references guid ${g}, which no .meta in the project or its packages has`);
  }
}

/** Lint one project's source. changed: project-relative paths, or null for every file. ref: the committed tree. */
function lintSource(ctx, changed) {
  const { src, dir, add } = ctx;
  const metas = src.metas();
  const scope = scopeOf(src, dir, changed);
  pairing(src, metas, scope, add);
  const known = guids(metas, scope, add);
  asmdefs(src, scope, add);
  const files = [...scope].filter((r) => readable(r) && src.entries.get(r) !== true);
  src.preload(files);
  const texts = new Map();
  for (const rel of files) {
    const text = src.read(rel);
    if (text === null || text.includes('\0')) continue;
    textRules(rel, text, add);
    texts.set(rel, text);
  }
  checkRefs(ctx, texts, known);
}

function result(t0, problems, extra = {}) {
  const more = problems.length - MAX_PROBLEMS;
  const shown = more > 0 ? [...problems.slice(0, MAX_PROBLEMS), `… ${more} more`] : problems;
  return { ok: problems.length === 0, problems: shown, ms: Math.round(performance.now() - t0), ...extra };
}

/** Changed files (relative to root), grouped by the Unity project that holds them: Map(project folder -> paths). */
function byProject(files) {
  const out = new Map();
  for (const f of files) {
    const file = f.replace(/\\/g, '/');
    const m = UNITY_PATH.exec(file);
    if (!m) continue;
    const project = file.slice(0, m.index);
    out.set(project, [...(out.get(project) || []), file.slice(m.index + m[1].length)]);
  }
  return out;
}

/** { ok, problems, ms } for the Unity files among `files` (relative to root); no list: root is a project, lint it all. */
export function lintUnityFiles(root, files = null) {
  const t0 = performance.now();
  const problems = [];
  try {
    for (const [project, changed] of files ? byProject(files) : [['', null]]) {
      const dir = path.join(root, project);
      const add = (where, what) => problems.push(`${project ? `${project}/` : ''}${where}: ${what}`);
      lintSource({ src: fsSource(dir), dir, ref: 'HEAD', add }, changed);
    }
  } catch (e) {
    problems.push(`unity-yaml-lint crashed: ${e?.message || e}`);
  }
  return result(t0, problems);
}

/**
 * The land gate's call, before an editor starts: each branch as it would merge onto target, read from git (the folder
 * need not have it checked out). A merge that conflicts is left to the land command and listed in `skipped`.
 */
export function unityPreLint(dir, { branches = [], target = 'HEAD' } = {}) {
  const t0 = performance.now();
  const problems = [];
  const skipped = [];
  try {
    const prefix = String(gitOk(dir, ['rev-parse', '--show-prefix'])).trim();
    for (const branch of branches) {
      gitOk(dir, ['rev-parse', '--verify', `${branch}^{commit}`]);
      const merge = git(dir, ['merge-tree', '--write-tree', target || 'HEAD', branch]);
      if (merge.status === 1) { skipped.push(`${branch}: conflicts with ${target}`); continue; }
      if (merge.status !== 0) throw new Error(`git merge-tree ${branch} failed (${merge.status}): ${merge.err.slice(0, 200)}`);
      const tree = String(merge.out).split('\n')[0].trim();
      const diff = gitOk(dir, ['diff', '--name-only', '--no-renames', '--relative', '-z', target || 'HEAD', tree]);
      const changed = String(diff).split('\0').filter((f) => /^(Assets|Packages|ProjectSettings)\//.test(f));
      const add = (where, what) => problems.push(`${where}: ${what}`);
      if (changed.length) lintSource({ src: gitSource(dir, tree, prefix), dir, ref: target || 'HEAD', add }, changed);
    }
  } catch (e) {
    problems.push(`unity-yaml-lint crashed: ${e?.message || e}`);
  }
  for (const s of skipped) note(`not linted, ${s}`);
  return result(t0, problems, { skipped });
}

function main() {
  const [dir, ...files] = process.argv.slice(2);
  if (!dir) { process.stderr.write('usage: node harness/unity-yaml-lint.mjs <projectDir> [files...]\n'); process.exit(2); }
  const r = lintUnityFiles(path.resolve(dir), files.length ? files : null);
  const said = r.ok ? `PASS (${r.ms} ms)` : `FAIL ${r.problems.length} (${r.ms} ms):\n  ${r.problems.join('\n  ')}`;
  console.log(`[unity-yaml-lint] ${said}`);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
