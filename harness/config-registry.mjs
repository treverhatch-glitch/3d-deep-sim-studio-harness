#!/usr/bin/env node
/**
 * harness/config-registry.mjs — the studio/game.json settings each feature owns, found from the files themselves.
 * A fragment is one file harness/config-schemas/<id>.mjs whose default export is
 *   { id, keys: ['topKey' | 'top.dotted.path'], starterDefaults: {...}, validate(cfg) -> [problem strings] }
 * (`schema: { key: ... }` is read as keys when `keys` is absent). Files load in name order. Two fragments that own the
 * same key, or a key and a path under it, refuse to load: the error names both. A feature adds its file and nothing
 * else: harness/game-config-check.mjs reads the owned keys and problems, scripts/new-game.mjs the merged defaults.
 *   node harness/config-registry.mjs [--file <game.json>] [--json]    exit 1 on a load or validation problem
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FRAGMENT_DIR = path.join(HERE, 'config-schemas');
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const under = (a, b) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);

/** The keys a fragment owns, as a sorted list of strings ([] when it names none). */
export function keysOf(fragment) {
  const raw = Array.isArray(fragment?.keys) ? fragment.keys : isObj(fragment?.schema) ? Object.keys(fragment.schema) : [];
  return [...new Set(raw.map(String))].sort();
}

/** What is wrong with a list of fragments as a set: a bad shape, a repeated id, a key owned twice. [] = sound. */
export function ownershipProblems(fragments) {
  const out = [];
  const ids = new Map();
  const owned = [];
  for (const f of fragments) {
    const where = f?.file || f?.id || '?';
    const idOk = isObj(f) && typeof f.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(f.id);
    if (!idOk) { out.push(`${where}: a fragment needs an id (lower case, digits, dashes)`); continue; }
    if (ids.has(f.id)) out.push(`${where}: id "${f.id}" is also ${ids.get(f.id)}`);
    ids.set(f.id, where);
    if (!keysOf(f).length) out.push(`${where}: owns no key (keys: [...])`);
    if (f.validate !== undefined && typeof f.validate !== 'function') out.push(`${where}: validate is not a function`);
    if (f.starterDefaults !== undefined && !isObj(f.starterDefaults)) out.push(`${where}: starterDefaults is not an object`);
    for (const k of keysOf(f)) {
      const clash = owned.find((o) => under(o.key, k));
      if (clash) out.push(`${where}: key "${k}" is already owned by ${clash.where} ("${clash.key}")`);
      owned.push({ key: k, where });
    }
  }
  return out;
}

/** Loads every fragment of a folder in name order; throws when one cannot load or the set is unsound. */
export async function loadFragments(dir = FRAGMENT_DIR) {
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort() : [];
  const fragments = [];
  for (const name of names) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    fragments.push({ ...(isObj(mod.default) ? mod.default : {}), file: `config-schemas/${name}` });
  }
  const problems = ownershipProblems(fragments);
  if (problems.length) throw new Error(`config fragments refuse to load:\n  ${problems.join('\n  ')}`);
  return fragments;
}

/** The top-level keys the fragments make known (a dotted key makes its first part known). */
export const topKeysOf = (fragments) => [...new Set(fragments.flatMap((f) => keysOf(f).map((k) => k.split('.')[0])))].sort();

/** Every fragment's problems with one config: ['[id] message']. A validate that throws is a problem, not a crash. */
export function validateConfig(cfg, fragments) {
  const out = [];
  for (const f of fragments) {
    if (typeof f.validate !== 'function') continue;
    try {
      for (const p of f.validate(cfg) || []) out.push(`[${f.id}] ${p}`);
    } catch (err) {
      out.push(`[${f.id}] its validate threw: ${err.message}`);
    }
  }
  return out;
}

/** a with b laid over it, objects merged key by key in sorted order; arrays and scalars of b replace a's. */
export function deepMerge(a, b) {
  if (isObj(b) && !isObj(a)) return deepMerge({}, b);
  if (!isObj(b)) return b === undefined ? a : b;
  const out = {};
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) out[k] = k in b ? deepMerge(a[k], b[k]) : a[k];
  return out;
}

/** The defaults of every fragment merged in id order; two fragments giving one leaf different values throw. */
export function mergedDefaults(fragments) {
  let out = {};
  const seen = new Map();
  const leaves = (o, at = '') => Object.entries(o)
    .flatMap(([k, v]) => (isObj(v) ? leaves(v, `${at}${k}.`) : [[`${at}${k}`, JSON.stringify(v)]]));
  for (const f of [...fragments].sort((x, y) => x.id.localeCompare(y.id))) {
    if (!isObj(f.starterDefaults)) continue;
    for (const [leaf, val] of leaves(f.starterDefaults)) {
      const was = seen.get(leaf);
      if (was && was.val !== val) throw new Error(`default "${leaf}" differs between ${was.id} and ${f.id}`);
      seen.set(leaf, { val, id: f.id });
    }
    out = deepMerge(out, f.starterDefaults);
  }
  return out;
}

/** A new game's config: the fragments' defaults with the given starter laid over them (the starter wins). */
export const starterConfig = (starter, fragments) => deepMerge(mergedDefaults(fragments), starter || {});

/** The report the CLI prints: { fragments: [{ id, keys }], topKeys, problems, defaults, error }. */
export async function registryReport({ dir = FRAGMENT_DIR, file = null } = {}) {
  let fragments;
  try {
    fragments = await loadFragments(dir);
  } catch (err) {
    return { fragments: [], topKeys: [], problems: [], defaults: {}, error: err.message };
  }
  let problems = [];
  if (file && fs.existsSync(file)) {
    try {
      problems = validateConfig(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), fragments);
    } catch (err) {
      problems = [`${path.basename(file)} is not valid JSON: ${err.message}`];
    }
  }
  const list = fragments.map((f) => ({ id: f.id, keys: keysOf(f) }));
  return { fragments: list, topKeys: topKeysOf(fragments), problems, defaults: mergedDefaults(fragments), error: null };
}

/** The same report for a caller that cannot await: this file run as a child. A child that fails is { error }. */
export function registryReportSync({ file = null, dir = null } = {}) {
  const args = [fileURLToPath(import.meta.url), '--json', ...(file ? ['--file', file] : []), ...(dir ? ['--dir', dir] : [])];
  const r = spawnSync(process.execPath, args, { windowsHide: true, encoding: 'utf8', timeout: 30000 });
  try {
    return JSON.parse((r.stdout || '').trim().split('\n').pop());
  } catch (err) {
    const said = `${r.stderr || ''}`.trim().slice(-300) || `exit ${r.status}`;
    return { fragments: [], topKeys: [], problems: [], defaults: {}, error: `the config registry did not report (${said})` };
  }
}

async function main() {
  const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
  const r = await registryReport({ dir: arg('--dir') || FRAGMENT_DIR, file: arg('--file') });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  else {
    for (const f of r.fragments) console.log(`${f.id}: ${f.keys.join(', ')}`);
    for (const p of [...(r.error ? [r.error] : []), ...r.problems]) console.error(`ERROR ${p}`);
  }
  process.exitCode = r.error || r.problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`[config-registry] ${err.stack || err.message}`); process.exitCode = 1; });
}
