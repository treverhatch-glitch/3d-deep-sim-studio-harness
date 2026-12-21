/**
 * harness/result-cache.mjs — NGS-8b content-addressed result cache & telemetry (PR-09).
 * Key: SHA-256(treeHash(declaredReadSet), engineVersion, scriptingDefines, testId, seed).
 * Value: { verdict: 'pass' | 'fail', durationMs, commit, at }.
 * Reuses a cached green ONLY on exact key match, in both rules checks and land runs.
 * Emits one JSONL record per stage to .studio/result-cache.jsonl with hits, misses, hitRate, minutesSaved.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';
import { deriveLaneReadSets } from './unity-modularity.mjs';

export const CACHE_FILE = '.studio/result-cache.json';
export const TELEMETRY_FILE = '.studio/result-cache.jsonl';
const MAX_ENTRIES = 5000;
const SKIP_DIRS = new Set(['.git', '.studio', '.lanes', 'node_modules', 'Library', 'Temp', 'obj', 'bin', 'TestResults']);

function globToRe(glob) {
  const esc = slash(String(glob || ''))
    .replace(/^\/+/, '')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002')
    .replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    .replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*');
  return new RegExp(`^${esc}$`, process.platform === 'win32' ? 'i' : '');
}

function walkRelFiles(root, dir = root, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkRelFiles(root, full, out);
    else out.push(slash(path.relative(root, full)));
  }
  return out;
}

/** Normalize scripting defines into a sorted, unique semicolon-joined string. */
export function normalizeDefines(defines = []) {
  const raw = Array.isArray(defines) ? defines : String(defines || '').split(/[;\s]+/);
  return [...new Set(raw.map((x) => String(x ?? '').trim()).filter(Boolean))].sort().join(';');
}

/**
 * Derive declared read-set globs for testId from the NGS-2 asmdef graph + explicit data globs.
 * Missing or empty read set fails closed to full-tree matching.
 */
export function resolveReadSet({ unityDir = null, testId = '', gameConfig = null, explicitGlobs = [], repo = null, ref = null } = {}) {
  const data = (Array.isArray(explicitGlobs) ? explicitGlobs : [])
    .map((g) => slash(String(g || '').trim()))
    .filter(Boolean);
  if (unityDir && testId) {
    const derived = deriveLaneReadSets({ unityDir, gameConfig, repo, ref });
    const shard = derived.ok ? derived.shards?.[testId] : null;
    if (shard && !shard.fallbackAll && Array.isArray(shard.reads) && shard.reads.length) {
      return {
        reads: [...new Set([...shard.reads, ...data])].sort(),
        excludes: [...(shard.excludes || [])].sort(),
        fallbackAll: false,
        source: 'asmdef',
      };
    }
  }
  if (data.length) {
    return { reads: [...new Set(data)].sort(), excludes: [], fallbackAll: false, source: 'explicit' };
  }
  return { reads: ['**/*'], excludes: [], fallbackAll: true, source: 'default-all' };
}

/**
 * Deterministic SHA-256 hash of all files under root matching readSet (minus excludes).
 * Empty or missing readSet defaults to full-tree hashing.
 */
export function treeHashForReadSet(root, readSet = null, { excludes = [] } = {}) {
  const globs = Array.isArray(readSet) && readSet.length ? readSet : ['**/*'];
  const fullTree = globs.includes('**/*');
  const incRes = fullTree ? [] : globs.map(globToRe);
  const excRes = (Array.isArray(excludes) ? excludes : []).map(globToRe);
  const all = walkRelFiles(root).sort();
  const matched = [];
  const h = crypto.createHash('sha256');
  for (const rel of all) {
    if (excRes.some((re) => re.test(rel))) continue;
    if (!fullTree && !incRes.some((re) => re.test(rel))) continue;
    const content = fs.readFileSync(path.join(root, rel));
    const blob = crypto.createHash('sha256').update(content).digest('hex');
    h.update(`${rel}\0${blob}\n`);
    matched.push(rel);
  }
  return { treeHash: h.digest('hex'), files: matched };
}

/**
 * Compute content-addressed cache key:
 * SHA-256(treeHash(declaredReadSet), engineVersion, scriptingDefines, testId, seed).
 */
export function computeCacheKey({
  root = null,
  treeHash = '',
  readSet = null,
  excludes = [],
  engineVersion = '',
  scriptingDefines = [],
  testId = '',
  seed = 0,
} = {}) {
  const th = treeHash || (root ? treeHashForReadSet(root, readSet, { excludes }).treeHash : '');
  const version = String(engineVersion ?? '').trim();
  const defines = normalizeDefines(scriptingDefines);
  const id = String(testId ?? '').trim();
  const seedStr = String(seed ?? 0);
  const payload = `${th}\0${version}\0${defines}\0${id}\0${seedStr}`;
  const key = crypto.createHash('sha256').update(payload).digest('hex');
  return { key, treeHash: th, engineVersion: version, scriptingDefines: defines, testId: id, seed: seedStr };
}

function readStore(root) {
  const j = readJson(path.join(root, CACHE_FILE), null);
  return j && typeof j === 'object' && j.entries && typeof j.entries === 'object' ? j : { version: 1, entries: {} };
}

/** Exact-key lookup: returns cached entry ONLY when verdict === 'pass' and key matches byte-for-byte. */
export function lookupResult(root, key) {
  if (!root || !key || typeof key !== 'string') return null;
  const entry = readStore(root).entries[key];
  if (!entry || entry.verdict !== 'pass') return null;
  return entry;
}

/** Store verdict { verdict: 'pass' | 'fail', durationMs, commit, at } under exact cache key. */
export function storeResult(root, key, { verdict, durationMs = 0, commit = '', at = null } = {}) {
  if (!root || !key || !['pass', 'fail'].includes(verdict)) return null;
  const store = readStore(root);
  const existing = store.entries[key];
  const entry = {
    verdict,
    durationMs: Math.max(0, Number(durationMs) || 0),
    commit: String(commit || ''),
    at: at || existing?.at || new Date().toISOString(),
  };
  delete store.entries[key];
  store.entries[key] = entry;
  const keys = Object.keys(store.entries);
  if (keys.length > MAX_ENTRIES) {
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete store.entries[k];
  }
  writeJson(path.join(root, CACHE_FILE), store);
  return entry;
}

/** Append one stage telemetry JSONL line to .studio/result-cache.jsonl and return the record. */
export function recordCacheStage(root, {
  stage = 'rules',
  hits = 0,
  misses = 0,
  durationSavedMs = 0,
  engine = 'unity',
  train = '',
  commit = '',
  at = new Date().toISOString(),
} = {}) {
  const h = Math.max(0, Number(hits) || 0);
  const m = Math.max(0, Number(misses) || 0);
  const total = h + m;
  const savedMs = Math.max(0, Number(durationSavedMs) || 0);
  const record = {
    at,
    stage: String(stage || 'rules'),
    engine: String(engine || 'unity'),
    train: String(train || ''),
    commit: String(commit || ''),
    hits: h,
    misses: m,
    hitRate: total > 0 ? Number((h / total).toFixed(4)) : 0,
    minutesSaved: Number((savedMs / 60000).toFixed(3)),
    durationSavedMs: savedMs,
  };
  if (root) {
    const file = path.join(root, TELEMETRY_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  }
  return record;
}

/** Format human-readable train/stage summary line from cache telemetry. */
export function formatCacheSummaryLine(stats = {}) {
  const h = Number(stats?.hits) || 0;
  const m = Number(stats?.misses) || 0;
  const pct = Math.round((Number(stats?.hitRate) || 0) * 100);
  const min = Number(stats?.minutesSaved) || 0;
  return `result-cache (${stats?.stage || 'rules'}): ${h} hit(s), ${m} miss(es) (${pct}% hit rate, ${min} min saved)`;
}

/** Hook for harness/engine-rules.mjs to mirror rules pass/fail verdicts & stage telemetry. */
export function recordRulesCacheStage(root, engine, key, rec = {}) {
  try {
    if (!root || !key || !rec) return null;
    const verdict = rec.status === 'pass' ? 'pass' : rec.status === 'red' ? 'fail' : null;
    if (!verdict) return null;
    const ck = computeCacheKey({ treeHash: String(key), engineVersion: String(engine || 'unity'), testId: rec.mode || 'rules' });
    const prev = lookupResult(root, ck.key);
    storeResult(root, ck.key, { verdict, durationMs: Number(rec.ms) || 0, commit: String(rec.sha || ''), at: rec.at || null });
    return recordCacheStage(root, {
      stage: 'rules', engine, commit: String(rec.sha || ''),
      hits: prev ? 1 : 0, misses: prev ? 0 : 1,
      durationSavedMs: prev ? Number(prev.durationMs) || 0 : 0,
    });
  } catch { return null; }
}

/** Hook for harness/compile-reuse.mjs to mirror compile pass/fail verdicts by content-addressed key. */
export function recordCompileCacheStage(root, engine, { tree, version, defines, command, status, durationMs = 0, at = null } = {}) {
  try {
    if (!root || !tree || !version) return null;
    const verdict = status === 'pass' ? 'pass' : status === 'red' ? 'fail' : null;
    if (!verdict) return null;
    const ck = computeCacheKey({
      treeHash: String(tree), engineVersion: String(version),
      scriptingDefines: defines || [], testId: `compile:${command || 'default'}`, seed: 0,
    });
    storeResult(root, ck.key, { verdict, durationMs, commit: String(tree), at });
    return ck.key;
  } catch { return null; }
}
