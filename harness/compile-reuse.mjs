/**
 * harness/compile-reuse.mjs — one compile per tree. The compile record (.studio/engine/<x>-compiled.json, kept by
 * queue-compile.mjs by tree and command) holds whether a tree compiled green; this module adds the engine version and the
 * defines to a green record (the key is tree + command + version + defines) and answers whether a land run of exactly
 * that key may skip its own compile: a GREEN record no older than maxAgeH (default 6) hours. The land run is told so only
 * through the run hint run.skipCompile (a key of STUDIO_ENGINE_TUNE's "run"), and only when the land script's last echo
 * says it honours it (land-contract.mjs contractHonours); otherwise it compiles as before. A record without a version
 * and defines, or with an empty version, never matches: the key is "tree|version|defines" (restart-reuse.mjs
 * buildCompileKey) and a missing part is a typed failure. withVersionFile fills in the engine's own version file.
 * Off: engines.<x>.compileReuse false.
 */
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf, git, stdoutOf } from './helpers.mjs';
import { ENGINE_VERSION_FILES } from './config-schemas/land.mjs';
import { contractHonours } from './land-contract.mjs';
import { readTune } from './engine-tracks.mjs';
import { buildCompileKey } from './restart-reuse.mjs';

export const compiledFile = engineFileOf('compiled.json');
export const SKIP_HINT = 'run.skipCompile';
const KEEP = 300;

/** engines.<x>.compileReuse: on unless false; { maxAgeH } may set the window (hours, default 6). */
export function compileReuseOf(cfg = {}) {
  const v = cfg?.compileReuse;
  if (v === false) return { on: false, maxAgeH: 6 };
  const h = Number(v?.maxAgeH);
  return { on: true, maxAgeH: h > 0 ? h : 6 };
}

const foundVersion = new Map();
/** The engine's version file in `repo` at `ref`: at the root, else the only one of that name in the tree, else ''. */
function versionFileIn(repo, ref, name) {
  const at = stdoutOf(git(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{tree}`)).trim();
  if (!at) return '';
  const id = `${repo}|${at}|${name}`;
  if (!foundVersion.has(id)) {
    const named = () => stdoutOf(git(repo, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', at)).split('\n')
      .filter((f) => f.endsWith(`/${name}`));
    const all = git(repo, 'cat-file', '-e', `${at}:${name}`).status === 0 ? [name] : named();
    foundVersion.set(id, all.length === 1 ? all[0] : '');
  }
  return foundVersion.get(id);
}

/**
 * The engine's settings with compileReuse.versionFile filled in when the studio named none: the file its engine keeps its
 * version in, read from the target branch. Without it no compile is ever reused. The settings as given when the reuse is off,
 * the studio named a file, or the repo has none (or several). o: { engine, repo, ref }.
 */
export function withVersionFile(cfg, { engine, repo, ref, files = ENGINE_VERSION_FILES } = {}) {
  const v = cfg?.compileReuse;
  if (!cfg || v === false || (typeof v?.versionFile === 'string' && v.versionFile.trim()) || !files[engine] || !repo || !ref) return cfg;
  const versionFile = versionFileIn(repo, ref, files[engine]);
  return versionFile ? { ...cfg, compileReuse: { ...(v && typeof v === 'object' ? v : {}), versionFile } } : cfg;
}

/** The key parts beside the tree: { version: string, defines: 'A;B' } (defines sorted and unique; order never matters). */
export function compileKeyOf({ version = '', defines = [] } = {}) {
  const raw = Array.isArray(defines) ? defines : String(defines || '').split(/[;\s]+/);
  const list = raw.map((d) => String(d ?? '').trim()).filter(Boolean);
  return { version: String(version ?? '').trim(), defines: [...new Set(list)].sort().join(';') };
}

/**
 * The key parts of a land run now: version = the first line of engines.<x>.compileReuse.versionFile in the tree (unset or
 * unreadable: ''), defines = the lane's tuned batch flags (the {flags} unity-gate.mjs gives the land command).
 * { version, defines, missing: [field], why }: missing names what could not be read (an empty flag list is known).
 */
export function compileKeyNow({ root, engine, repo, tree, cfg = {} } = {}) {
  const vf = typeof cfg?.compileReuse?.versionFile === 'string' ? cfg.compileReuse.versionFile.trim() : '';
  const text = vf && repo && tree ? stdoutOf(git(repo, 'show', `${tree}:${vf}`)) : '';
  const missing = [];
  const why = [];
  let flags = [];
  try { flags = readTune(engine, root).values['batch-flags'] || []; } catch (e) {
    missing.push('defines'); why.push(`the tuned batch flags could not be read (${String(e?.message || e).slice(0, 120)})`);
  }
  const k = compileKeyOf({ version: text.split(/\r?\n/).find((l) => l.trim()) || '', defines: Array.isArray(flags) ? flags : [] });
  if (!k.version) {
    missing.unshift('version');
    const t = String(tree || '').slice(0, 10);
    why.unshift(vf ? `${vf} is not readable at tree ${t}` : `engines.${engine}.compileReuse.versionFile is unset`);
  }
  return { ...k, missing, why: why.join('; ') };
}

/** The deterministic key of a tree now: buildCompileKey's result, with `why` naming the setting or read that failed. */
export function compileKeyFor(o = {}) {
  const k = compileKeyNow(o);
  const defines = k.missing.includes('defines') ? null : k.defines;
  const b = buildCompileKey({ treeSha: o.tree, engineVersion: k.version, defines });
  return b.ok ? b : { ...b, why: [b.why, k.why].filter(Boolean).join(': ') };
}

const records = (root, engine) => { const c = readJson(compiledFile(root, engine), null); return Array.isArray(c) ? c : []; };

/** Put the version and defines on the record of this tree and command (a pass keeps its key; a red is kept as red). */
export function noteCompileKey(root, engine, o = {}) {
  const { tree, command, version = '', defines = [], status = 'pass', now = Date.now(), by = '' } = o;
  if (!tree || !command || !['pass', 'red'].includes(status)) return null;
  const k = compileKeyOf({ version, defines });
  const all = records(root, engine);
  const was = all.find((x) => x?.tree === tree && x.command === command) || {};
  const rec = { ...was, tree, command, status, ...k, at: new Date(now).toISOString(), ...(by ? { by } : {}) };
  try { writeJson(compiledFile(root, engine), [...all.filter((x) => x !== was), rec].slice(-KEEP)); } catch (e) {
    const t = String(tree).slice(0, 10);
    process.stderr.write(`[compile-reuse] ${engine}: the compile key of ${t} was not written: ${e?.message || e}\n`);
    return null;
  }
  return rec;
}

/**
 * Is there a GREEN compile of exactly (tree, version, defines) and, when given, command, no older than maxAgeH hours?
 * `unity` is accepted as the version's name for the Unity track. Returns the record or null.
 */
export function compileReuse(o = {}) {
  const { root, engine, tree, version, unity, defines = [], command = null, now = Date.now(), maxAgeH = 6 } = o;
  if (!root || !engine || !tree) return null;
  const k = compileKeyOf({ version: version ?? unity ?? '', defines });
  if (!k.version) return null;
  const fresh = (x) => { const at = Date.parse(x.at || ''); return Number.isFinite(at) && now >= at && now - at <= maxAgeH * 3600000; };
  const same = (x) => x?.tree === tree && x.status === 'pass' && x.version === k.version && x.defines === k.defines;
  const hit = records(root, engine).filter((x) => same(x) && (!command || x.command === command) && fresh(x));
  return hit.length ? hit[hit.length - 1] : null;
}

/**
 * The run hint for a land run of `tree`: { hints: { skipCompile: true }, why } when compileReuse finds the green and the
 * land script honours run.skipCompile, else { hints: {}, why }. cfg: the engine's studio/game.json block.
 */
export function skipCompileHint(a = {}) {
  const { root, engine, cfg = {}, tree, version = '', defines = [], command = null, now = Date.now(), honours = contractHonours } = a;
  const o = compileReuseOf(cfg);
  if (!o.on) return { hints: {}, why: `engines.${engine}.compileReuse is false` };
  if (!String(version ?? '').trim()) return { hints: {}, why: 'the compile key has no engine version: the land run compiles' };
  const g = compileReuse({ root, engine, tree, version, defines, command, now, maxAgeH: o.maxAgeH });
  if (!g) return { hints: {}, why: `no green compile of this tree, version and defines in the last ${o.maxAgeH} h` };
  if (!honours(root, engine, SKIP_HINT, { now })) return { hints: {}, why: `the land script does not echo ${SKIP_HINT}: it compiles` };
  const by = `${String(g.at).slice(0, 16)} (${g.by || 'an earlier compile'})`;
  return { hints: { skipCompile: true }, why: `tree ${String(tree).slice(0, 10)} compiled green at ${by}: the land run skips its compile` };
}

/** STUDIO_ENGINE_TUNE as unity-gate.mjs writes it, with the run hints merged in under "run". */
export const tuneWithHints = (tune = {}, hints = {}) => JSON.stringify({
  ...(tune || {}), ...(hints && Object.keys(hints).length ? { run: hints } : {}),
});
