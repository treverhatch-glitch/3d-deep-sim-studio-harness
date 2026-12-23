/**
 * harness/engines/unity/modularity.mjs — Unity .asmdef graph, recursive sim purity, and lane read-set derivation (PR-07).
 * Reads a git ref (asmdefsAt, asmGraph; harness/play-gaps.mjs uses them too) and mirrors the same resolution on
 * working trees: parses .asmdef + .asmdef.meta GUIDs, rejects cycles, computes transitive closure per test assembly,
 * maps owning-folder globs with nested-asmdef exclusions, unions studio/game.json#shards dataReads[], and fails closed
 * to a full-tree glob with a warning when unresolved.
 */
import fs from 'node:fs';
import path from 'node:path';
import { filesAt } from '../../git-files.mjs';
import { git, slash, stdoutOf } from '../../helpers.mjs';

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
/** The .asmdef files at `ref` ([{ file, dir }]), listed once per ref in `cache`. */
export const asmdefsAt = (repo, ref, cache) => {
  if (!cache.has(ref)) {
    const files = stdoutOf(git(repo, 'ls-tree', '-r', '--name-only', ref)).split('\n').filter((x) => /\.asmdef$/i.test(x));
    cache.set(ref, files.map((file) => ({ file, dir: path.posix.dirname(file) })));
  }
  return cache.get(ref);
};
/** The assemblies at `ref`: { dir, name, guid, refs, test, play } (play: not an Edit Mode only test assembly). */
export function asmGraph(repo, ref, cache) {
  const list = asmdefsAt(repo, ref, cache);
  const texts = filesAt(repo, ref, list.flatMap((a) => [a.file, `${a.file}.meta`]));
  return list.map((a) => {
    let j = {};
    try { j = JSON.parse(texts.get(a.file)) || {}; } catch { /* unreadable: no name, no references */ }
    const arr = (k) => (Array.isArray(j[k]) ? j[k].map(String) : []);
    const test = arr('defineConstraints').includes('UNITY_INCLUDE_TESTS') || arr('optionalUnityReferences').includes('TestAssemblies')
      || arr('precompiledReferences').includes('nunit.framework.dll');
    const guid = /guid:\s*([0-9a-f]+)/i.exec(texts.get(`${a.file}.meta`) || '')?.[1] || '';
    const play = arr('includePlatforms').join() !== 'Editor';
    return { dir: a.dir, name: String(j.name || ''), guid, refs: arr('references'), test, play };
  });
}

const UNITY_REF = /^(?:Unity|UnityEngine|UnityEditor)\b/i;
const HARNESS_ASM = new Set(['StudioService.Editor', 'StudioEditor']);

function walkByExt(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (/^\.|~$/.test(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkByExt(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

/** Parse one .asmdef + optional .asmdef.meta under unityDir into a graph node. */
function parseAsmNode(unityDir, file) {
  const relFile = slash(path.relative(unityDir, file));
  const dir = path.posix.dirname(relFile);
  let j = {};
  let valid = true;
  try { j = JSON.parse(readText(file) || '') || {}; } catch { valid = false; }
  const arr = (k) => (Array.isArray(j[k]) ? j[k].map(String) : []);
  const name = String(j.name || path.basename(file, '.asmdef'));
  const meta = readText(`${file}.meta`) || '';
  const guid = /guid:\s*([0-9a-f]+)/i.exec(meta)?.[1]?.toLowerCase() || '';
  const inc = arr('includePlatforms');
  const test = !HARNESS_ASM.has(name) && (
    arr('defineConstraints').includes('UNITY_INCLUDE_TESTS')
    || arr('optionalUnityReferences').includes('TestAssemblies')
    || arr('precompiledReferences').includes('nunit.framework.dll')
    || arr('references').some((r) => /TestRunner/.test(r))
  );
  const play = inc.join() !== 'Editor';
  return {
    file: relFile, dir, name, guid, valid, refs: arr('references'), test, play,
    autoReferenced: j.autoReferenced, noEngineReferences: j.noEngineReferences === true,
    includePlatforms: inc,
  };
}

/** Scan all .asmdef files under <unityDir>/Assets (or git ref via play-gaps.mjs). */
export function scanAsmdefs(unityDir, { repo = null, ref = null, cache = new Map() } = {}) {
  if (repo && ref) {
    const files = asmdefsAt(repo, ref, cache);
    const byDir = new Map(files.map((a) => [a.dir, a.file]));
    return asmGraph(repo, ref, cache).map((n) => ({
      file: byDir.get(n.dir) || `${n.dir}/${n.name}.asmdef`,
      dir: n.dir, name: n.name, guid: String(n.guid || '').toLowerCase(), valid: true,
      refs: n.refs, test: n.test && !HARNESS_ASM.has(n.name), play: n.play,
      autoReferenced: undefined, noEngineReferences: undefined, includePlatforms: n.play ? [] : ['Editor'],
    }));
  }
  const assets = path.join(unityDir, 'Assets');
  return walkByExt(assets, '.asmdef').sort().map((f) => parseAsmNode(unityDir, f));
}

/** Resolve assembly reference (name or GUID:<hex>) against byName / byGuid maps. */
export function resolveAsmRef(ref, byName, byGuid) {
  const s = String(ref || '');
  if (/^GUID:/i.test(s)) return byGuid.get(s.slice(5).toLowerCase()) || null;
  return byName.get(s) || null;
}

/** Build byName/byGuid indexes and run 3-color DFS cycle detection over local .asmdef references. */
export function analyzeAsmGraph(nodes) {
  const byName = new Map();
  const byGuid = new Map();
  for (const n of nodes) {
    if (n.name) byName.set(n.name, n);
    if (n.guid) byGuid.set(n.guid, n);
  }
  const color = new Map();
  const stack = [];
  const cycles = [];
  const visit = (u) => {
    color.set(u.name, 1);
    stack.push(u.name);
    for (const r of u.refs) {
      const v = resolveAsmRef(r, byName, byGuid);
      if (!v) continue;
      const c = color.get(v.name) || 0;
      if (c === 1) cycles.push([...stack.slice(stack.indexOf(v.name)), v.name]);
      else if (c === 0) visit(v);
    }
    stack.pop();
    color.set(u.name, 2);
  };
  for (const n of nodes) if ((color.get(n.name) || 0) === 0) visit(n);
  return { ok: cycles.length === 0, cycles, byName, byGuid };
}

/** Owning .asmdef for a relative path (e.g. Assets/Sim/Sub/Foo.cs), using nearest ancestor folder. */
export function owningAsmdefOf(relPath, nodes) {
  const p = slash(relPath);
  const hits = nodes
    .filter((n) => n.dir && (p === n.dir || p.startsWith(`${n.dir}/`)))
    .sort((a, b) => b.dir.length - a.dir.length);
  return hits[0] || null;
}

/** Nested child .asmdef dirs strictly underneath dir (excluded by Unity's owning-asmdef rule). */
function childDirsOf(dir, nodes) {
  const prefix = `${dir}/`;
  return nodes.filter((n) => n.dir !== dir && n.dir.startsWith(prefix)).map((n) => n.dir).sort();
}

function explicitDataReads(shardsCfg, asmName) {
  if (!shardsCfg || typeof shardsCfg !== 'object') return [];
  const short = asmName.replace(/\.(?:Play)?Tests$/i, '');
  const list = [
    ...(Array.isArray(shardsCfg.globalDataReads) ? shardsCfg.globalDataReads : []),
    ...(Array.isArray(shardsCfg[asmName]?.dataReads) ? shardsCfg[asmName].dataReads : []),
    ...(Array.isArray(shardsCfg[short]?.dataReads) ? shardsCfg[short].dataReads : []),
    ...(Array.isArray(shardsCfg.dataReads?.[asmName]) ? shardsCfg.dataReads[asmName] : []),
    ...(Array.isArray(shardsCfg.dataReads?.[short]) ? shardsCfg.dataReads[short] : []),
  ];
  return [...new Set(list.map((x) => slash(String(x))))];
}

function closureOf(node, byName, byGuid) {
  const seen = new Set();
  const unresolved = [];
  const walk = (cur) => {
    if (seen.has(cur.name)) return;
    seen.add(cur.name);
    for (const r of cur.refs) {
      const target = resolveAsmRef(r, byName, byGuid);
      if (target) walk(target);
      else if (!UNITY_REF.test(r)) unresolved.push({ from: cur.name, ref: r });
    }
  };
  walk(node);
  return { names: [...seen].sort(), unresolved };
}

/**
 * Derive per-test-assembly read sets from .asmdef + .meta graph + studio/game.json#shards dataReads[].
 * Rejects cycles; unresolved refs or shards without a matching .asmdef fail closed to a full-tree glob with a warning.
 */
export function deriveLaneReadSets({ unityDir, gameConfig = null, repo = null, ref = null } = {}) {
  const nodes = scanAsmdefs(unityDir, { repo, ref });
  const g = analyzeAsmGraph(nodes);
  if (!g.ok) {
    const desc = g.cycles.map((c) => c.join(' -> ')).join('; ');
    return { ok: false, cycles: g.cycles, warnings: [`asmdef cycle detected: ${desc}`], assemblies: nodes, shards: {} };
  }
  const shardsCfg = gameConfig?.shards || null;
  const warnings = [];
  const shards = {};
  const tests = nodes.filter((n) => n.test);
  for (const t of tests) {
    const { names, unresolved } = closureOf(t, g.byName, g.byGuid);
    const dataReads = explicitDataReads(shardsCfg, t.name);
    const w = [];
    if (unresolved.length) {
      for (const u of unresolved) w.push(`${t.name}: unresolved ref ${u.ref} from ${u.from}; failing closed to ["**/*"]`);
      warnings.push(...w);
      shards[t.name] = {
        name: t.name, dir: t.dir, platform: t.play ? 'PlayMode' : 'EditMode', closure: names,
        globs: ['**/*'], excludes: [], dataReads, reads: ['**/*'], fallbackAll: true, warnings: w,
      };
      continue;
    }
    const globs = [];
    const excludes = [];
    const ownedDirs = new Set(names.map((nm) => g.byName.get(nm).dir));
    for (const nm of names) {
      const n = g.byName.get(nm);
      globs.push(`${n.dir}/**`);
      for (const cd of childDirsOf(n.dir, nodes)) if (!ownedDirs.has(cd)) excludes.push(`${cd}/**`);
    }
    const reads = [...new Set([...globs, ...dataReads])].sort();
    shards[t.name] = {
      name: t.name, dir: t.dir, platform: t.play ? 'PlayMode' : 'EditMode', closure: names,
      globs: [...new Set(globs)].sort(), excludes: [...new Set(excludes)].sort(),
      dataReads, reads, fallbackAll: false, warnings: [],
    };
  }
  if (shardsCfg && typeof shardsCfg === 'object') {
    for (const k of Object.keys(shardsCfg)) {
      if (['globalDataReads', 'dataReads'].includes(k) || shards[k]) continue;
      const w = `shard "${k}" has no matching test .asmdef; failing closed to ["**/*"]`;
      warnings.push(w);
      shards[k] = {
        name: k, dir: null, platform: 'unknown', closure: [], globs: ['**/*'],
        excludes: [], dataReads: explicitDataReads(shardsCfg, k), reads: ['**/*'], fallbackAll: true, warnings: [w],
      };
    }
  }
  return { ok: true, cycles: [], warnings, assemblies: nodes, shards };
}

function globToRe(glob) {
  const esc = slash(glob)
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002')
    .replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    .replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*');
  return new RegExp(`^${esc}$`, process.platform === 'win32' ? 'i' : '');
}

/** True when a project-relative path triggers shard (respecting owning-asmdef exclusions and full-tree fail-closed). */
export function pathMatchesShard(relPath, shard) {
  const p = slash(relPath).replace(/^\/+/, '');
  if (shard.fallbackAll || shard.reads.includes('**/*')) return true;
  if (shard.excludes.some((ex) => globToRe(ex).test(p))) return false;
  return shard.reads.some((g) => globToRe(g).test(p));
}

/** Sorted test assembly names affected by any changed project-relative path. */
export function affectedTestAssemblies(changedPaths, readSets) {
  const out = [];
  for (const [name, shard] of Object.entries(readSets.shards || {})) {
    if (changedPaths.some((p) => pathMatchesShard(p, shard))) out.push(name);
  }
  return out.sort();
}

/** Scoped Unity EditMode CLI args for one or more test assemblies (never includes -quit). */
export function scopedEditModeArgs(assemblies) {
  const list = [...new Set((assemblies || []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!list.length) return [];
  for (const a of list) if (!/^[A-Za-z0-9_.-]+$/.test(a)) throw new Error(`unsafe assembly name: ${a}`);
  return ['-assemblyNames', list.join(';')];
}

function checkAsmJson(file, relFn, problems, { requirePure = true } = {}) {
  let j = null;
  try { j = JSON.parse(readText(file) || ''); } catch {
    problems.push(`${relFn(file)} is not valid JSON`);
    return null;
  }
  if (requirePure && j.noEngineReferences !== true) {
    problems.push(`${relFn(file)}: "noEngineReferences" must be true (then the compiler itself refuses UnityEngine in the sim)`);
  }
  if (requirePure || j.noEngineReferences === true) {
    const engineRefs = (j.references || []).filter((r) => /^(?:Unity|UnityEngine|UnityEditor)\b|^GUID:/i.test(String(r)));
    if (engineRefs.length) {
      problems.push(`${relFn(file)} references ${engineRefs.join(', ')}: the sim may reference only other pure assemblies, by name`);
    }
  }
  return j;
}

function scanCsFiles(files, { stripCs, banned, relFn, problems }) {
  for (const f of files) {
    const code = stripCs(readText(f) || '').split('\n');
    code.forEach((line, i) => {
      for (const b of banned) if (b.re.test(line)) problems.push(`${relFn(f)}:${i + 1} uses ${b.why}`);
    });
  }
}

/**
 * Recursive sim purity check across simRel (default Assets/Sim) plus Assets/Core and pure Assets/Systems
 * when checking default Assets/Sim. Walks all nested .asmdef files.
 */
export function checkPurity(dir, simRel = 'Assets/Sim', { stripCs, banned, relFn = (f) => slash(f) } = {}) {
  const simDir = path.join(dir, simRel);
  const problems = [];
  if (!fs.existsSync(simDir)) {
    return {
      ok: false, files: 0,
      problems: [`${relFn(simDir)} doesn't exist: keep the game's rules in a pure C# assembly there (see engine/_unity)`],
    };
  }
  const simAsms = walkByExt(simDir, '.asmdef');
  if (!simAsms.length) {
    problems.push(`${relFn(simDir)} has no .asmdef: without one its code joins Assembly-CSharp, which can use the whole engine`);
  }
  for (const a of simAsms) checkAsmJson(a, relFn, problems, { requirePure: true });
  let files = walkByExt(simDir, '.cs');
  scanCsFiles(files, { stripCs, banned, relFn, problems });
  if (slash(simRel) === 'Assets/Sim') {
    const coreDir = path.join(dir, 'Assets', 'Core');
    if (fs.existsSync(coreDir)) {
      const coreAsms = walkByExt(coreDir, '.asmdef');
      for (const a of coreAsms) checkAsmJson(a, relFn, problems, { requirePure: true });
      const coreCs = walkByExt(coreDir, '.cs');
      scanCsFiles(coreCs, { stripCs, banned, relFn, problems });
      files = [...files, ...coreCs];
    }
    const sysDir = path.join(dir, 'Assets', 'Systems');
    if (fs.existsSync(sysDir)) {
      const sysAsms = walkByExt(sysDir, '.asmdef');
      const pureDirs = new Set();
      for (const a of sysAsms) {
        const j = checkAsmJson(a, relFn, problems, { requirePure: false });
        if (j && j.noEngineReferences === true) pureDirs.add(path.dirname(a));
      }
      const sysCs = walkByExt(sysDir, '.cs').filter((f) => {
        for (let d = path.dirname(f); d.length >= sysDir.length; d = path.dirname(d)) {
          if (pureDirs.has(d)) return true;
          if (d === path.dirname(d)) break;
        }
        return false;
      });
      scanCsFiles(sysCs, { stripCs, banned, relFn, problems });
      files = [...files, ...sysCs];
    }
  }
  return { ok: problems.length === 0, problems, files: files.length };
}
