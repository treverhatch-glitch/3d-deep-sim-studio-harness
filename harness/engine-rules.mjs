/**
 * harness/engine-rules.mjs — the engine's rules check (plain-code rules, e.g. `dotnet test`), run before the long land run.
 * It judges the batch as it would land, without the editor, and bisects a red batch. studio/game.json (owner's, protected):
 *   "engines": { "<x>": { "rules": "<command>" } }  or  "rules": { "test": "<command>", "inputs": ["<folder>", ...] }
 * Default for unity when "rules" is absent: `dotnet test tools/SimTests` when the target branch has that folder. "rules": false
 * or STUDIO_ENGINE_RULES=off: no check. Other keys: "inputs" (git-ignored files the tests read), "timeoutMin" (30), "env", "lfs",
 * "keyEnv", "inputsIgnore", "inputsWritten", "paths", "ignore", "focus" (changed systems only, a full run every fullEveryHours; "focus.auto", "focus.shared"), "share", "maxLanes",
 * "play.focus", "landGate", "ahead", "shards", "byName", "ratchets", "build", "infra" (docs/NATIVE-ENGINE.md). The batch runs first; a red batch asks the
 * target, a red target judges no lane, and a red is narrowed by its failing tests by name. Results are kept per tree, command and inputs.
 *   node harness/engine-rules.mjs [--engine unity] [--ref <branch|commit>] [--full] [--fresh] [--json] | show [--engine unity]
 *   node harness/engine-rules.mjs plan --branch <b> [--branch <c>] [--json]   (what a batch's check would run; runs nothing)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runLimitedSync } from './run-limited.mjs';
import { runCompiled } from './compile-residue.mjs';
import { emitEvent } from './event.mjs';
import { mainRoot } from './worktree.mjs';
import { engineTarget, engineFiles, ENGINE_NAME_RE } from './engine-tracks.mjs';
import { failingTests, compileErrorFiles, unityTrack } from './unity-gate.mjs';
import { PLAY_FILTER_SAFE } from './engine-steps.mjs';
import { engineTimeouts, timeoutPatternsOf } from './timeout-rerun.mjs';
import { quarantineFilterOf, withQuarantine, namesInForce, staleGreen, judged as qJudged } from './engine-quarantine.mjs';
import { gateRunners, redBeforeTimeout, cancelledEnv } from './truth-qw.mjs';
import { keptAnswers, keptFromSay, keptLine, provedNow } from './rules-kept.mjs';
import { compilerLines, compileSearch } from './engine-compile.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { targetRedTask, targetRedSeen } from './engine-target-red.mjs';
import { splitPlan, judged, INFRA_DOTNET, partEndLine, withInfraRetry } from './rules-parts.mjs';
import { afterRun, laneConfig, partCommand } from './test-split.mjs'; import { engineKey } from './pipelines/result-cache.mjs';
import { flagOf, git, isOff as off, num, pushToOf, slash, stdoutOf as out, sha1Hex, engineFileOf, doorV2, wholeMs } from './helpers.mjs';
import { matchAny } from './merge-lane.mjs';
import { isTestFile } from './train-tail.mjs';
import { acquireHeavy, quietHolding } from './heavy.mjs';
import { recordTimes, partLines, filterMinutes, relOk, timesConfig } from './rules-times.mjs';
import { slowStart, slowLines } from './rules-slow.mjs';
import { runLimit, timedOutActive, partsJob, finishRun, timeoutAlert } from './rules-finish.mjs';
import { retryHung, hangLines } from './hang.mjs';
import { rulesKind, runSample, runNumbers, costLines, partMemory } from './run-cost.mjs';

const on = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
const short = (sha) => String(sha || '').slice(0, 10);
const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
const sha1 = (s) => sha1Hex(String(s), 12);
const lastLine = (r) => String(r.stderr || r.error?.message || '').trim().split('\n').pop();

export const rulesFile = engineFileOf('rules.json');

/** Default rules command per engine, used when the target branch has the files it needs. */
const DEFAULTS = { unity: { has: 'tools/SimTests', test: 'dotnet test tools/SimTests' } };

/** Repo-relative paths from the owner's list: forward slashes, none absolute or outside. */
const relList = (list) => (Array.isArray(list) ? list : []).map((x) => String(x || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')).filter((x) => x && !x.startsWith('/') && !/(^|\/)\.\.(\/|$)/.test(x) && !/^[A-Za-z]:/.test(x));

/** 2.86: a repo-relative path or template: no absolute path, no drive, no `..`. */
/** 2.86: the characters a system's name may hold to reach a filter (the filter goes onto a command line, as focusFilters' groups). */
const NAME_SAFE = /^[A-Za-z0-9._-]+$/;

/**
 * rules.focus.auto = { root, from?, paths, filter, filters?, inputs? } or (2.95) a list of them, checked. root: a folder whose
 * child folders are the systems; from (2.95): a template whose matching files name them; paths: templates with {name} (a
 * changed path is the system's when it starts with one, letter case aside); filter: the test filter with {name}; filters:
 * { <name>: <filter> }; inputs: templates under rules.inputs. { auto, errors: [plain sentence] }; auto null when absent or bad.
 */
export function autoConfig(a) {
  if (a === undefined || a === null) return { auto: null, errors: [] };
  // 2.95: a list of descriptions (a studio with system folders and system files at once); the bad ones are left out.
  if (Array.isArray(a)) {
    const list = []; const errors = [];
    for (const [i, x] of a.entries()) { const r = autoOne(x, `rules.focus.auto[${i}]`); if (r.auto) list.push(r.auto); errors.push(...r.errors); }
    return { auto: list.length ? list : null, errors };
  }
  return autoOne(a, 'rules.focus.auto');
}

function autoOne(a, label) {
  const bad = (why) => ({ auto: null, errors: [`${label} is not usable: ${why}; it is left out (the shape: { "root": "<folder whose child folders are the systems>", "paths": ["<folder>/{name}/", ...], "filter": "<filter with {name}>" })`] });
  if (!a || typeof a !== 'object' || Array.isArray(a)) return bad('it is not an object');
  const norm = (s) => String(s).trim().replace(/\\/g, '/');
  // 2.95: "from", a path template whose last part holds {name}: the files (or folders) it matches name the systems.
  let from = '';
  if (a.from !== undefined) {
    from = typeof a.from === 'string' ? norm(a.from) : '';
    const last = from.split('/').pop();
    if (!from.includes('{name}') || from.split('{name}').length !== 2 || !last.includes('{name}') || !relOk(from)) return bad(`"from" ${JSON.stringify(a.from)} must be a path inside the repo with {name} once, in its last part (for example "Game/Core/Unit.{name}.cs")`);
  }
  if (!from && (typeof a.root !== 'string' || !norm(a.root).replace(/\/+$/, ''))) return bad('"root" is missing (a folder in the repo whose child folders are the rule systems)');
  const root = typeof a.root === 'string' ? norm(a.root).replace(/\/+$/, '') : '';
  if (root && !relOk(root)) return bad(`"root" ${JSON.stringify(a.root)} is not a folder inside the repo (no absolute path, no ..)`);
  if (!Array.isArray(a.paths) || !a.paths.length) return bad('"paths" must be a non-empty list of path templates, each with {name}');
  const paths = [];
  for (const p of a.paths) {
    if (typeof p !== 'string' || !p.includes('{name}')) return bad(`the path template ${JSON.stringify(p)} has no {name}`);
    if (!relOk(norm(p))) return bad(`the path template ${JSON.stringify(p)} is not inside the repo (no absolute path, no ..)`);
    paths.push(norm(p));
  }
  if (typeof a.filter !== 'string' || !a.filter.includes('{name}')) return bad('"filter" must be a string with {name} in it (for example "Category={name}")');
  const filters = {};
  if (a.filters !== undefined) {
    if (!a.filters || typeof a.filters !== 'object' || Array.isArray(a.filters)) return bad('"filters" must be an object { "<system>": "<filter>" }');
    for (const [k, v] of Object.entries(a.filters)) {
      if (typeof v !== 'string' || !v.trim()) return bad(`"filters" of ${JSON.stringify(k)} is not a filter string`);
      filters[k.toLowerCase()] = v.trim();
    }
  }
  const inputs = [];
  if (a.inputs !== undefined) {
    if (!Array.isArray(a.inputs)) return bad('"inputs" must be a list of templates with {name}');
    for (const p of a.inputs) {
      if (typeof p !== 'string' || !p.includes('{name}') || !relOk(norm(p))) return bad(`the input template ${JSON.stringify(p)} has no {name} or is not inside the repo`);
      inputs.push(norm(p));
    }
  }
  return { auto: { root, paths, filter: a.filter.trim(), filters, inputs, ...(from ? { from } : {}) }, errors: [] };
}

/** 2.95: rules.focus.auto as a list (the object form is a list of one). */
const autosOf = (a) => (Array.isArray(a) ? a : a ? [a] : []);
/** 2.95: a system's id: its name for the first auto description (as before), `<name>@<i>` for the others (names may repeat). */
const sysId = (name, i) => (i ? `${name}@${i}` : name);
const sysOf = (id) => { const k = String(id).lastIndexOf('@'); return k > 0 ? { name: id.slice(0, k), i: Number(id.slice(k + 1)) || 0 } : { name: String(id), i: 0 }; };

/** 2.86: rules.focus.shared, checked: { shared: [repo paths], errors }. */
function sharedList(v) {
  if (v === undefined || v === null) return { shared: [], errors: [] };
  if (!Array.isArray(v)) return { shared: [], errors: ['rules.focus.shared is not usable: it must be a list of folders or files inside the repo; it is left out'] };
  const ok = relList(v);
  const bad = v.filter((x) => typeof x !== 'string' || !ok.includes(String(x).trim().replace(/\\/g, '/').replace(/\/+$/, '')));
  return { shared: ok, errors: bad.length ? [`rules.focus.shared: ${bad.map((x) => JSON.stringify(x)).join(', ')} left out (an entry is a folder or file inside the repo: no absolute path, no ..)`] : [] };
}

const underPath = (p, x) => p === x || p.startsWith(`${x}/`);

/**
 * 2.86: the systems rules.focus.auto finds: the child folders of auto.root in each commit (the target and the batch, so a
 * system the batch adds is one), letter case aside (the batch's spelling first). A folder under rules.focus.shared is not a
 * system; a name a filter cannot carry is left out and listed. { names, skipped }.
 */
export function autoSystems({ repo, shas = [], auto, shared = [] } = {}) {
  const seen = new Map();
  const skipped = [];
  if (!auto || !repo) return { names: [], skipped };
  const add = (name, i, full) => {
    if (!name || name.includes('/') || shared.some((x) => underPath(full, x))) return;
    if (!NAME_SAFE.test(name)) { if (!skipped.includes(name)) skipped.push(name); return; }
    if (!seen.has(sysId(name, i).toLowerCase())) seen.set(sysId(name, i).toLowerCase(), sysId(name, i));
  };
  for (const sha of shas.filter(Boolean)) {
    for (const [i, a] of autosOf(auto).entries()) {
      if (a.root) {
        const r = git(repo, '-c', 'core.quotePath=false', 'ls-tree', '-d', '--name-only', '-z', sha, '--', `${a.root}/`);
        if (r.status === 0) for (const full of String(r.stdout || '').split('\0').filter(Boolean)) add(full.slice(a.root.length + 1), i, full);
      }
      // 2.95: names from files: the entries of the template's folder whose name fits its last part ({name}: no dot, no slash).
      if (a.from) {
        const k = a.from.lastIndexOf('/');
        const folder = k >= 0 ? a.from.slice(0, k) : '';
        const [pre, post] = a.from.slice(k + 1).split('{name}');
        const re = new RegExp(`^${pre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([A-Za-z0-9_-]+)${post.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        const r = git(repo, '-c', 'core.quotePath=false', 'ls-tree', '--name-only', '-z', sha, '--', folder ? `${folder}/` : '.');
        if (r.status === 0) for (const full of String(r.stdout || '').split('\0').filter(Boolean)) { const m = re.exec(full.slice(folder ? folder.length + 1 : 0)); if (m) add(m[1], i, full); }
      }
    }
  }
  return { names: [...seen.values()].sort(), skipped };
}

/** 2.86: the auto system a path belongs to (the longest matching template expansion wins: Sim/MapNav... is MapNav, not Map), or null. */
export function autoNameOf(p, auto, names = []) {
  const pl = String(p).toLowerCase();
  const autos = autosOf(auto);
  let best = null;
  let len = -1;
  for (const id of names) {
    const { name, i } = sysOf(id);
    for (const t of autos[i]?.paths || []) {
      const e = t.split('{name}').join(name).toLowerCase();
      if (e.length > len && pl.startsWith(e)) { best = id; len = e.length; }
    }
  }
  return best;
}
const autoFilterOf = (auto, id) => { const { name, i } = sysOf(id); const a = autosOf(auto)[i]; return a.filters?.[name.toLowerCase()] || a.filter.split('{name}').join(name); };
/** 2.86: is a path under auto's root or a template's fixed start (where a system would be)? */
const underAuto = (p, auto) => { const pl = p.toLowerCase(); return autosOf(auto).some((a) => [a.root ? `${a.root}/` : '', a.from ? a.from.split('{name}')[0] : '', ...a.paths.map((t) => t.split('{name}')[0])].some((x) => x && pl.startsWith(x.toLowerCase()))); };

/**
 * 2.90: engines.<x>.blame, checked: [{ test, re, touches: [glob], say }]. An entry ties failing tests (a regex on the full
 * name) to the files that explain them (a path or glob, or a list). { blame, errors: [plain sentence] }.
 */
export function blameList(v) {
  if (v === undefined || v === null) return { blame: [], errors: [] };
  if (!Array.isArray(v)) return { blame: [], errors: ['engines.<x>.blame is not usable: it must be a list of { "test": "<regex>", "touches": "<path or glob>" }; it is left out'] };
  const blame = []; const errors = [];
  for (const e of v) {
    const touches = (Array.isArray(e?.touches) ? e.touches : [e?.touches]).filter((x) => typeof x === 'string' && relOk(x.trim().replace(/\\/g, '/'))).map((x) => x.trim().replace(/\\/g, '/'));
    let re = null; try { re = typeof e?.test === 'string' && e.test ? new RegExp(e.test) : null; } catch { re = null; }
    if (!re || !touches.length) { errors.push(`engines.<x>.blame entry ${JSON.stringify(e).slice(0, 120)} left out: "test" must be a valid regex and "touches" a path or glob inside the repo`); continue; }
    // 2.96: "names", a regex on the failure's own words whose group 1 names a system; "touches" may hold {name}.
    let names = null;
    if (e.names !== undefined) {
      try { names = typeof e.names === 'string' && /\((?!\?)/.test(e.names) ? new RegExp(e.names, 'g') : null; } catch { names = null; }
      if (!names) { errors.push(`engines.<x>.blame entry ${JSON.stringify(e).slice(0, 120)} left out: "names" must be a valid regex whose group 1 is a name`); continue; }
    }
    blame.push({ test: e.test, re, touches, say: typeof e.say === 'string' ? e.say.trim().slice(0, 300) : '', ...(names ? { names } : {}) });
  }
  return { blame, errors };
}

/** 2.96: the names a blame entry's "names" regex reads in a red's words (group 1, letters, digits, . _ - only), at most 10. */
const namesIn = (re, text) => [...new Set([...String(text || '').matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))].map((m) => m[1]).filter((n) => n && NAME_SAFE.test(n)))].slice(0, 10);

/**
 * 2.90: the lane engines.<x>.blame names for a red: the failing tests an entry matches, and the lanes that change a file
 * its "touches" names. { lane, tests, files, entry } when exactly one lane does; { tied: [lane], tests } when several do;
 * null when no entry matches a failing test or no lane changes its files. 2.96: an entry with "names" reads the names in
 * `text` (the red's words) and fills {name} in "touches" (letter case aside); several lanes so named: { tied, byWords }.
 */
export function blameSuspect({ repo, tip, lanes = [], failures = [], blame = [], text = '' } = {}) {
  const hit = blame.map((b) => ({ b, tests: failures.filter((f) => b.re.test(String(f))), names: b.names ? namesIn(b.names, text) : null })).filter((x) => x.tests.length && (!x.names || x.names.length));
  if (!hit.length) return null;
  const by = new Map();
  for (const lane of lanes) {
    const changed = ownPaths(repo, tip, lane.head) || [];
    for (const { b, tests, names } of hit) {
      const globs = names ? names.flatMap((n) => b.touches.map((t) => t.split('{name}').join(n).toLowerCase())) : b.touches;
      const files = changed.filter((f) => matchAny(names ? f.toLowerCase() : f, globs));
      if (files.length && !by.has(lane.task)) by.set(lane.task, { lane, tests, files: files.slice(0, 6), entry: b, ...(names ? { names } : {}) });
    }
  }
  if (by.size === 1) return [...by.values()][0];
  const words = [...by.values()].every((x) => x.names);
  return by.size > 1 ? { tied: [...by.values()].map((x) => x.lane), tests: hit.flatMap((x) => x.tests), ...(words ? { byWords: [...by.values()] } : {}) } : null;
}

/** 3.30: a test file by its path (train-tail's rule, plus an engine's Tests/ folder or *Tests.<ext> file). */
export const isTestPath = (f) => isTestFile(f) || /(^|\/)Tests\/|Tests?\.[A-Za-z0-9]+$/.test(f);
const NOT_A_NAME = new Set(['class', 'struct', 'where', 'new']);
/** 3.40 (p): the top-level types a source file declares, qualified by namespace; comments, strings and nested types never count. */
export function declaredClasses(text, file = '') {
  const toks = String(text).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|@?\$?"(?:[^"\\\n]|\\.|"")*"|'(?:[^'\\\n]|\\.)*'|#[^\n]*/g, ' ').match(/[A-Za-z_][\w.]*|\S/g) || [];
  const gd = /\.gd$/i.test(file); const out = []; const stack = []; let ns = ''; let pend = null;
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]; const n = toks[i + 1] || '';
    if (t === '{') { stack.push(pend || 'block'); pend = null; } else if (t === '}') stack.pop(); else if (t === ';') { if (pend?.ns) ns = pend.ns; pend = null; } else if (t === 'namespace' && /^[A-Za-z_]/.test(n)) { pend = { ns: n }; i += 1; } else if (/^(class|struct|record|interface|class_name)$/.test(t) && /^[A-Za-z_]\w*$/.test(n) && !NOT_A_NAME.has(n) && (!gd || t === 'class_name')) {
      if (!stack.includes('type') && t !== 'interface') out.push([ns, ...stack.map((f) => f.ns || ''), n].filter(Boolean).join('.'));
      pend = 'type'; i += 1;
    }
  }
  return [...new Set(out)];
}
/**
 * 3.30: the classes the files a lane adds or changes (against the target) declare, read at its head by git grep (refs, no
 * checkout). names: only these classes; tests: only in test files (isTestPath). A Set. 3.40 (p), doorV2: declarations only
 * (declaredClasses), qualified; names picks the files that mention one, and the Set's fileOf maps each class to its file.
 */
export function laneClasses(repo, tip, head, { names = null, tests = false, env = process.env } = {}) {
  const all = (ownPaths(repo, tip, head) || []).filter((f) => !tests || isTestPath(f));
  const files = all.slice(0, 300);
  const set = new Set();
  Object.defineProperty(set, 'capped', { value: all.length > files.length });
  if (!files.length || names?.length === 0) return set;
  if (doorV2(env)) {
    const fileOf = new Map(); Object.defineProperty(set, 'fileOf', { value: fileOf });
    const hit = names ? out(git(repo, 'grep', '-l', '-w', '-E', '-e', names.join('|'), head, '--', ...files)).split('\n').map((l) => l.slice(head.length + 1)).filter(Boolean) : files;
    for (const f of hit) for (const c of declaredClasses(out(git(repo, 'show', `${head}:${f}`)), f)) { set.add(c); if (!fileOf.has(c)) fileOf.set(c, f); }
    return set;
  }
  const r = git(repo, 'grep', '-h', '-o', '-E', '-e', `(class|struct|record|class_name)[[:space:]]+(${names ? names.join('|') : '[A-Za-z_][A-Za-z0-9_]{2,}'})([^A-Za-z0-9_]|$)`, head, '--', ...files);
  for (const l of String(r.stdout || '').split('\n')) { const c = l.trim().split(/\s+/)[1]?.replace(/[^A-Za-z0-9_].*$/, ''); if (c) set.add(c); }
  return set;
}

/** 3.30: which lanes own each failing test: those whose diff adds or changes the file declaring its class (laneClasses). */
export function testOwners({ repo, tip, lanes = [], failures = [], env = process.env } = {}) {
  const v2 = doorV2(env);
  // 3.40 (p), doorV2: the test's class part is a lane's declared class, a nested type of it, or the same class spelled with more or less namespace.
  const part = (t) => String(t).replace(/\(.*$/, '').replace(/\+/g, '.').split('.').slice(0, -1).join('.');
  const mine = (has, t) => { const p = part(t); return Boolean(p) && [...has].some((q) => p === q || p.startsWith(`${q}.`) || p.endsWith(`.${q}`) || q.endsWith(`.${p}`)); };
  const cls = (t) => { const p = String(t).replace(/\(.*$/, '').split('.').filter(Boolean); const c = p.length >= 2 ? p[p.length - 2] : ''; return /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(c) ? c : ''; };
  const tests = [...new Set(failures.map(String))].slice(0, 40);
  const owners = Object.fromEntries(tests.map((t) => [t, []]));
  const want = v2 ? [...new Set(tests.flatMap((t) => part(t).split(/[.+]/)).filter((n) => /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(n)))] : [...new Set(tests.map(cls).filter(Boolean))];
  const capped = [];
  Object.defineProperty(owners, 'capped', { value: capped });
  if (!want.length) return owners;
  for (const lane of lanes) {
    const has = laneClasses(repo, tip, lane.head, { names: want, env });
    if (has.capped) capped.push(lane.task);
    for (const t of tests) if (v2 ? mine(has, t) : has.has(cls(t))) owners[t].push(lane.task);
  }
  return owners;
}

/** 2.97: a path's own names: its folder names and its file's base name (no extension), each at least 3 characters. */
const pathNames = (p) => { const s = String(p).split('/'); const f = s.pop().replace(/\.[^.]*$/, ''); return [...s, f].filter((n) => n.length >= 3); };
const wordIn = (t, w) => new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u').test(t);

/**
 * 2.97: with no blame entry, the lanes a red's own words name. A lane's own names are those of its changed paths
 * (pathNames) that no other lane of the batch changes; one that is a whole word of `text` (letter case aside) makes the
 * lane a suspect. [{ lane, names, files }] when some lanes are named but not all, else null.
 */
export function ownSuspects({ repo, tip, lanes, text }) {
  const per = lanes.map((lane) => ({ lane, names: new Map((ownPaths(repo, tip, lane.head) || []).flatMap((f) => pathNames(f).map((n) => [n.toLowerCase(), { n, f }]))) }));
  const t = String(text || '').toLowerCase();
  const hits = per.map((x) => {
    const own = [...x.names].filter(([k]) => per.every((y) => y === x || !y.names.has(k)) && wordIn(t, k)).map(([, v]) => v);
    return { lane: x.lane, names: [...new Set(own.map((v) => v.n))].slice(0, 5), files: [...new Set(own.map((v) => v.f))].slice(0, 3) };
  }).filter((h) => h.names.length);
  return hits.length && hits.length < lanes.length ? hits : null;
}

/**
 * 2.96: does a test filter (dotnet test's --filter: `|`, `&`, `=`, `!=`, `~`, `!~` on FullyQualifiedName, Name or
 * ClassName; a bare value is FullyQualifiedName~) take this test name? A property it cannot judge (Category) or a
 * bracket answers false: a system named this way is only a first suspect, never a verdict.
 */
export function filterTakes(filter, test) {
  const t = String(test || '');
  const k = t.lastIndexOf('.');
  const props = { fullyqualifiedname: t, name: k >= 0 ? t.slice(k + 1) : t, classname: k >= 0 ? t.slice(0, k) : '' };
  if (!filter || /[()]/.test(filter)) return false;
  const term = (x) => {
    const m = /^\s*(?:([A-Za-z]+)\s*(!?[=~]))?\s*(.+?)\s*$/.exec(x);
    if (!m) return false;
    const v = props[(m[1] || 'FullyQualifiedName').toLowerCase()];
    if (v === undefined) return false;
    const op = m[2] || '~';
    const yes = op.endsWith('~') ? v.includes(m[3]) : v === m[3];
    return op.startsWith('!') ? !yes : yes;
  };
  return filter.split('|').some((or) => or.split('&').every(term));
}

/** The rules check of engine <x>: { command, inputs, timeoutMin, source, env, lfs, paths, focus, share, maxLanes } or null. repo/ref: the engine repo and branch that decide the default. */
export function rulesConfig(engine, { root = mainRoot(), env = process.env, repo = null, ref = null, engineCfg = null } = {}) {
  if (!ENGINE_NAME_RE.test(String(engine || '')) || off(env.STUDIO_ENGINE_RULES)) return null;
  const cfg = laneConfig(engineCfg || engineTarget(engine, { root })?.cfg || {}, { root, engine, repo, ref });
  const r = cfg.rules; if (r === false) return null;
  const o = r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  const dotnet = String(env.STUDIO_DOTNET || '').trim();
  const withSdk = (cmd) => (dotnet && /^dotnet\s/.test(cmd) ? `${/\s/.test(dotnet) ? `"${dotnet}"` : dotnet}${cmd.slice(6)}` : cmd);
  // 2.90: a timeout the studio set (STUDIO_ENGINE_RULES_TIMEOUT_MIN, rules.timeoutMin) is used as it is; unset, the default
  // (STUDIO_ENGINE_RULES_DEFAULT_MIN, 30) follows the suite (rulesTimeout).
  const setRaw = String(env.STUDIO_ENGINE_RULES_TIMEOUT_MIN ?? '').trim() !== '' ? env.STUDIO_ENGINE_RULES_TIMEOUT_MIN : o.timeoutMin;
  const timeoutSet = setRaw !== undefined && setRaw !== null && String(setRaw).trim() !== '' && Number(setRaw) > 0;
  const timeoutMin = timeoutSet ? Math.max(0.05, Number(setRaw)) : Math.max(0.05, num(env.STUDIO_ENGINE_RULES_DEFAULT_MIN, 30));
  const timeoutFrom = timeoutSet ? (String(env.STUDIO_ENGINE_RULES_TIMEOUT_MIN ?? '').trim() !== '' ? 'STUDIO_ENGINE_RULES_TIMEOUT_MIN' : `engines.${engine}.rules.timeoutMin`) : null;
  const inputs = relList(o.inputs);
  const vars = o.env && typeof o.env === 'object' && !Array.isArray(o.env)
    ? Object.fromEntries(Object.entries(o.env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string')) : {};
  const f = o.focus;
  // 2.86: rules.focus.auto (one map entry per system folder, derived from the tree) and rules.focus.shared (paths every
  // part reads). A bad one is named in focusBad and left out; the hand-written map still works without it.
  const au = f && typeof f === 'object' ? autoConfig(f.auto) : { auto: null, errors: [] };
  const sh = f && typeof f === 'object' ? sharedList(f.shared) : { shared: [], errors: [] };
  const focusBad = [...au.errors, ...sh.errors];
  const focus = f && typeof f === 'object' && typeof f.test === 'string' && f.test.includes('{filter}') && (Array.isArray(f.map) || au.auto)
    ? {
      test: withSdk(f.test.trim()),
      map: (Array.isArray(f.map) ? f.map : []).filter((m) => m && typeof m.match === 'string' && typeof m.filter === 'string').map((m) => ({ match: m.match, filter: m.filter })),
      ...(au.auto ? { auto: au.auto } : {}),
      ...(sh.shared.length ? { shared: sh.shared } : {}),
      smoke: typeof f.smoke === 'string' ? f.smoke.trim() : '',
      join: typeof f.join === 'string' && f.join ? f.join : '|',
      fullEveryHours: Math.max(0, num(f.fullEveryHours, 24)),
      // 2.91: past this the owed full run is overdue and runs at the end of a train (default 2 x fullEveryHours).
      fullEveryMaxHours: Number(f.fullEveryMaxHours) >= Math.max(0, num(f.fullEveryHours, 24)) ? Number(f.fullEveryMaxHours) : 2 * Math.max(0, num(f.fullEveryHours, 24)),
      ignore: ignoreList(f.ignore),
      split: f.split === true,
      // 2.85: how many split parts run at once (null: 1) and the GB one test process is expected to take (null: 4, or the largest measured peak).
      splitMax: Number(f.splitMax) >= 1 ? Math.floor(Number(f.splitMax)) : null,
      splitGb: Number(f.splitGb) > 0 ? Number(f.splitGb) : null,
    } : null;
  const maxLanes = Math.max(0, Math.floor(num(o.maxLanes, 0)));
  // 3.20: rules.keyEnv, the STUDIO_* (or any) settings that change what the command does: a green is kept under their values.
  const keyEnv = Object.fromEntries([...new Set(Array.isArray(o.keyEnv) ? o.keyEnv.map((k) => String(k ?? '').trim()).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) : [])].sort().map((k) => [k, String(env[k] ?? '')]));
  if (f && typeof f === 'object' && f.auto !== undefined && !(typeof f.test === 'string' && f.test.includes('{filter}'))) focusBad.push('rules.focus.auto needs rules.focus.test with {filter} in it');
  // 2.90: rules.first, a test filter run before anything else (with rules.focus.test), and engines.<x>.blame.
  let first = null;
  if (typeof o.first === 'string' && o.first.trim()) {
    if (f && typeof f === 'object' && typeof f.test === 'string' && f.test.includes('{filter}')) first = { filter: o.first.trim(), command: withSdk(f.test.trim()).split('{filter}').join(o.first.trim()) };
    else focusBad.push('rules.first needs rules.focus.test with {filter} in it (the command it runs its filter with); it is left out');
  }
  const bl = blameList(cfg.blame);
  focusBad.push(...bl.errors);
  // 2.95: rules.shards (a full run as one command per shard).
  const sd = shardsConfig(o.shards, f, withSdk);
  focusBad.push(...sd.errors);  // 2.98: rules.pins (inputs no tree's pin uses are not inputs).
  const pn = pinsConfig(o.pins);
  focusBad.push(...pn.errors);
  // 2.96: rules.byName (failing test names as a filter, for narrowing a red) and rules.ratchets (count-ratchet tests).
  const bn = byNameConfig(o.byName, f, withSdk);
  const rt = ratchetList(o.ratchets);
  focusBad.push(...bn.errors, ...rt.errors);
  // 2.91: rules.ignore, folders or files the rule tests never read: plain repo paths only (no glob, no `..`).
  const ig0 = (Array.isArray(o.ignore) ? o.ignore : o.ignore === undefined ? [] : [o.ignore]).map((x) => String(x ?? '').trim());
  const ignore = relList(ig0).filter((x) => !/[*?[\]{}!]/.test(x));
  for (const x of ig0) if (x && !ignore.includes(x.replace(/\\/g, '/').replace(/\/+$/, ''))) focusBad.push(`rules.ignore ${JSON.stringify(x).slice(0, 80)} is not a plain repo path (no glob, no .., not absolute); it is left out`);
  // 2.93: rules.landGate, the land run's gate that runs these tests, spelled as harness/unity-gate.mjs landStages reads names.
  const landGate = typeof o.landGate === 'string' ? o.landGate.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 24) : '';
  // 2.98: rules.build (one build per checkout, then tests that do not build) and rules.infra (build faults: not a test result).
  const raw = typeof r === 'string' ? r.trim() : typeof o.test === 'string' && o.test.trim() ? o.test.trim() : DEFAULTS[engine]?.test || '';
  const bu = buildConfig(o, raw, withSdk);
  const inf = withInfraRetry(infraConfig(o.infra, [raw, f?.test]), cfg.infraRetry);
  const qfx = quarantineFilterOf(o.quarantineFilter);
  focusBad.push(...bu.errors, ...inf.errors, ...qfx.errors);
  const extra = { limits: o.limits, timedOutTtlMin: o.timedOutTtlMin !== undefined && Number(o.timedOutTtlMin) >= 0 ? Number(o.timedOutTtlMin) : 60, landGate, env: vars, keyEnv: { ...keyEnv, ...engineKey({ root, engine, repo, ref, cfg }) }, timesFile: timesConfig(root, engine), quarantineFilter: qfx.qf, quarantineTrustNames: cfg.quarantineTrustNames === true, inputsIgnore: relList(o.inputsIgnore).filter((x) => !/[*?[\]{}!]/.test(x)), written: { root, engine, keep: o.inputsWritten === 'keep' }, build: bu.build, infra: inf.infra, lfs: o.lfs === true, paths: relList(o.paths), ignore, focus: focus?.map.length || focus?.auto ? focus : null, ...(focusBad.length ? { focusBad } : {}), share: (Array.isArray(o.share) ? o.share : []).map((x) => String(x ?? '').trim()).filter(Boolean), maxLanes, first, blame: bl.blame, timeoutPatterns: cfg.timeoutPatterns, timeoutRetry: cfg.timeoutRetry !== false, timeoutSet, timeoutFrom, ahead: o.ahead === true, ...(o.peak !== undefined ? { peakIgnored: true } : {}), ...(sd.shards ? { shards: sd.shards } : {}), ...(pn.pins ? { pins: pn.pins } : {}), ...(bn.byName ? { byName: bn.byName } : {}), ...(rt.ratchets.length ? { ratchets: rt.ratchets } : {}) };
  const test = typeof r === 'string' ? r.trim() : typeof o.test === 'string' ? o.test.trim() : '';
  if (test) return { command: withSdk(test), inputs, timeoutMin, source: `studio/game.json engines.${engine}.rules`, ...extra };
  const d = DEFAULTS[engine];
  if (!d || !repo || !ref) return null;
  if (git(repo, 'cat-file', '-e', `${ref}:${d.has}`).status !== 0) return null;
  return { command: withSdk(d.test), inputs, timeoutMin, source: `the ${engine} default (${ref} has ${d.has})`, ...extra };
}

const DOTNET_TEST = /^(?:"[^"]*?dotnet(?:\.exe|\.cmd)?"|\S*?dotnet(?:\.exe|\.cmd)?)\s+test\b/i;
/** 2.98: `dotnet test` options a build does not take (with their value), dropped from the default rules.build. */
const TEST_ONLY = /^--?(filter|logger|l|settings|s|collect|diag|d|test-adapter-path|a|results-directory|environment|e|blame-hang-timeout|blame-crash-dump-type|blame-hang-dump-type)$/;
const TEST_FLAG = /^--(no-build|list-tests|blame|blame-crash|blame-hang|blame-crash-collect-always)$|^-t$/;
/** 2.98: the default rules.build of a `dotnet test` command: test as build, test-only options and `-- <settings>` dropped. */
function dotnetBuildOf(cmd) {
  const t = String(cmd).match(/"[^"]*"|\S+/g) || [];
  const keep = [];
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] === '--') break;
    const name = t[i].split('=')[0];
    if (i === 1 && t[i] === 'test') keep.push('build');
    else if (TEST_FLAG.test(name) || (TEST_ONLY.test(name) && t[i].includes('='))) continue;
    else if (TEST_ONLY.test(name)) i += 1;
    else keep.push(t[i]);
  }
  return keep.join(' ');
}
/**
 * 2.98: rules.build: a command, or false (off). Unset with a `dotnet test` rules.test: that command as a build. A build for
 * another tool may set rules.testAfterBuild, "<words with {command}>" (the test command after the build). { build, errors }.
 */
function buildConfig(o, raw, withSdk) {
  const bad = (why) => ({ build: null, errors: [`rules.build is not usable: ${why}; it is left out (each test command builds as before)`] });
  if (o.build === false) return { build: null, errors: [] };
  if (o.build !== undefined && (typeof o.build !== 'string' || !o.build.trim())) return bad('it must be a command, or false');
  const after = o.testAfterBuild;
  if (after !== undefined && (typeof after !== 'string' || !after.includes('{command}'))) return bad('rules.testAfterBuild must hold {command} (the test command it runs after the build)');
  if (typeof o.build === 'string') return { build: { command: withSdk(o.build.trim()), after: after ? after.trim() : '' }, errors: [] };
  return DOTNET_TEST.test(raw) ? { build: { command: withSdk(dotnetBuildOf(raw)), after: after ? after.trim() : '' }, errors: [] } : { build: null, errors: [] };
}
/** 2.98: a test command as it runs after rules.build: rules.testAfterBuild around it, else `dotnet test` with --no-build. */
function afterBuild(build, cmd) {
  if (!build) return cmd;
  if (build.after) return build.after.split('{command}').join(cmd);
  return DOTNET_TEST.test(cmd) && !/\s--no-build\b/.test(cmd) ? cmd.replace(DOTNET_TEST, (m) => `${m} --no-build`) : cmd;
}
/** 2.98: rules.infra: a list of regexes added to the dotnet defaults (when a test command is dotnet), or false. { infra, errors }. */
function infraConfig(v, cmds) {
  const dn = cmds.some((c) => DOTNET_TEST.test(String(c || '').trim()));
  if (v === false) return { infra: [], errors: [] };
  const list = v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
  const infra = dn ? [...INFRA_DOTNET] : []; const errors = [];
  for (const x of list) { try { if (typeof x !== 'string' || !x.trim()) throw new Error('empty'); new RegExp(x); infra.push(x.trim()); } catch { errors.push(`rules.infra ${JSON.stringify(x).slice(0, 80)} is not a valid regex; it is left out`); } }
  return { infra, errors };
}

/**
 * 2.95: rules.shards, checked: true, a list of filters, or { filters, rest, keep, freshEveryHours }. It needs rules.focus.test
 * with {filter}. { shards: { test, filters, rest, keep, freshEveryHours }, errors }; shards null when unset or bad.
 */
function shardsConfig(v, f, withSdk) {
  if (v === undefined || v === null || v === false) return { shards: null, errors: [] };
  const bad = (why) => ({ shards: null, errors: [`rules.shards is not usable: ${why}; it is left out (a full run stays one command)`] });
  const o = v === true ? {} : Array.isArray(v) ? { filters: v } : v && typeof v === 'object' ? v : null;
  if (!o) return bad('it must be true, a list of test filters, or { "filters": [...], "rest": "<filter>", "keep": "tree" or "reads" }');
  if (!(f && typeof f === 'object' && typeof f.test === 'string' && f.test.includes('{filter}'))) return bad('it needs rules.focus.test with {filter} in it (the command each shard runs its filter with)');
  const filters = o.filters === undefined ? [] : o.filters;
  if (!Array.isArray(filters) || filters.some((x) => typeof x !== 'string' || !x.trim())) return bad('"filters" must be a list of test filters');
  if (o.rest !== undefined && (typeof o.rest !== 'string' || !o.rest.trim())) return bad('"rest" must be a test filter (the tests no other shard runs)');
  if (o.keep !== undefined && !['tree', 'reads'].includes(o.keep)) return bad('"keep" is "tree" (the default) or "reads"');
  // 3.00: looseRestOnly, ignore and reads (docs/ENGINE-TRACKS.md, what moves a shard's key). A bad one is refused whole, said, left out.
  const errors = [];
  const ro = regexList(o.looseRestOnly, 'rules.shards.looseRestOnly', 'loose files move every mapped shard\'s key', errors);
  if (o.ignore !== undefined && typeof o.ignore !== 'boolean') errors.push('rules.shards.ignore is not usable: it is true or false; it is left out (rules.focus.ignore files still move the whole-tree shards)');
  const reads = {};
  if (o.reads !== undefined && !(o.reads && typeof o.reads === 'object' && !Array.isArray(o.reads))) errors.push('rules.shards.reads is not usable: it is { "<filter>" or "smoke" or "rest": ["<regex>", ...] }; it is left out (those shards read the whole tree)');
  else for (const [k, list] of Object.entries(o.reads || {})) { const r = regexList(list, `rules.shards.reads.${k}`, 'that shard reads the whole tree', errors); if (r.length) reads[k.trim()] = r; }
  return { shards: { test: withSdk(f.test.trim()), filters: [...new Set(filters.map((x) => x.trim()))], rest: typeof o.rest === 'string' ? o.rest.trim() : '', keep: o.keep || 'tree', freshEveryHours: Math.max(0, num(o.freshEveryHours, 24)), looseRestOnly: ro, ignore: o.ignore === true, reads }, errors };
}
/** 3.00: a list of regex strings, checked whole: one that is not a regex refuses the list (said in errors, with what follows). */
function regexList(v, name, then, errors) {
  if (v === undefined || v === null) return [];
  const list = (Array.isArray(v) ? v : [v]).map((x) => (typeof x === 'string' ? x.trim() : ''));
  const badOne = list.find((x) => { if (!x) return true; try { new RegExp(x); return false; } catch { return true; } });
  if (badOne === undefined) return list;
  errors.push(`${name} is not usable: ${JSON.stringify(badOne).slice(0, 80)} is not a valid regex; it is left out (${then})`);
  return [];
}
const reCache = new Map();
/** Does p match one of the regex strings (invalid ones are skipped, as ignoreSplit skips them)? */
const anyRe = (list, p) => (list || []).some((x) => { if (!reCache.has(x)) { let r = null; try { r = new RegExp(x); } catch { /* skipped */ } reCache.set(x, r); } return reCache.get(x)?.test(p); });

/**
 * 2.96: rules.byName, how failing test names become one filter for rules.focus.test: "<each with {test}>" or { each, join }.
 * Unset, it is on (FullyQualifiedName~{test} joined by |) when rules.focus.test is `dotnet test`, the runner that default
 * fits; true turns that default on for another runner, false off. { byName: { test, each, join }, errors }.
 */
/** 2.98: rules.pins { file, key (default fingerprint), folder (with {pin}) }, checked. { pins, errors }. */
function pinsConfig(v) {
  if (v === undefined || v === null) return { pins: null, errors: [] };
  const norm = (x) => (typeof x === 'string' ? x.trim().replace(/\\/g, '/').replace(/\/+$/, '') : '');
  const file = norm(v.file);
  const folder = norm(v.folder);
  const bad = (why) => ({ pins: null, errors: [`rules.pins is not usable: ${why}; it is left out`] });
  if (!relOk(file) || !relOk(folder) || !folder.includes('{pin}')) return bad('"file" and "folder" must be paths inside the tree, and "folder" must have {pin} in it');
  return { pins: { file, key: typeof v.key === 'string' && v.key.trim() ? v.key.trim() : 'fingerprint', folder }, errors: [] };
}

function byNameConfig(v, f, withSdk) {
  if (v === false) return { byName: null, errors: [] };
  const bad = (why) => ({ byName: null, errors: [`rules.byName is not usable: ${why}; it is left out (a red is narrowed by whole runs)`] });
  const set = v !== undefined && v !== null && v !== true;
  const unset = v === undefined || v === null;
  if (!(f && typeof f === 'object' && typeof f.test === 'string' && f.test.includes('{filter}'))) return unset ? { byName: null, errors: [] } : bad('it needs rules.focus.test with {filter} in it (the command the failing tests run with)');
  if (unset && !/(^|[\\/"\s])dotnet(\.exe)?"?\s+test\b/i.test(f.test)) return { byName: null, errors: [] };
  const o = !set ? {} : typeof v === 'string' ? { each: v } : v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  if (!o) return bad('it must be "<filter with {test}>" or { "each": "<filter with {test}>", "join": "|" }');
  const each = o.each === undefined ? 'FullyQualifiedName~{test}' : o.each;
  if (typeof each !== 'string' || !each.includes('{test}')) return bad('"each" must be a filter with {test} in it');
  if (o.join !== undefined && (typeof o.join !== 'string' || !o.join)) return bad('"join" must be a string');
  // 3.40 (p): "paths", globs of the test files the by-name runner compiles (read with STUDIO_DOOR_V2 at the hand-in check).
  if (o.paths !== undefined && !(Array.isArray(o.paths) && o.paths.length && o.paths.every((x) => typeof x === 'string' && relOk(x.trim())))) return bad('"paths" must be a list of globs inside the repo');
  return { byName: { test: withSdk(f.test.trim()), each: each.trim(), join: o.join || '|', ...(o.paths ? { paths: o.paths.map((x) => x.trim()) } : {}) }, errors: [] };
}

/** 2.96: rules.ratchets, tests that assert a count is at least N: a list of names or regexes. { ratchets: [RegExp], errors }. */
function ratchetList(v) {
  if (v === undefined || v === null) return { ratchets: [], errors: [] };
  const list = Array.isArray(v) ? v : [v];
  const ratchets = []; const errors = [];
  for (const x of list) { try { if (typeof x !== 'string' || !x.trim()) throw new Error('empty'); ratchets.push(new RegExp(x.trim())); } catch { errors.push(`rules.ratchets ${JSON.stringify(x).slice(0, 80)} is not a test name or valid regex; it is left out`); } }
  return { ratchets, errors };
}

/** 2.96: the characters a failing test's name may hold to reach a filter (a parameter list is cut off first: ~ still takes it). */
const TEST_SAFE = /^[A-Za-z0-9_.+-]+$/;
/**
 * 2.96: the run of only these failing tests (rules.byName): { mode: 'names', filter, command, tests } or null when no filter
 * can be built (no rules.byName, no name, more than 40, a name unsafe on a command line, a filter over 3000 characters).
 */
export function nameFilter(cfg, tests = []) {
  const b = cfg?.byName;
  if (!b) return null;
  const names = [...new Set((tests || []).map((t) => String(t).replace(/\(.*$/s, '').trim()).filter(Boolean))];
  if (!names.length || names.length > 40 || names.some((n) => !TEST_SAFE.test(n))) return null;
  const filter = names.map((n) => b.each.split('{test}').join(n)).join(b.join);
  return filter.length > 3000 ? null : { mode: 'names', filter, command: b.test.split('{filter}').join(filter), tests: names };
}

/** 2.96: is every failing test a count ratchet (rules.ratchets)? */
export const allRatchets = (cfg, failures = []) => Boolean(cfg?.ratchets?.length) && failures.length > 0 && failures.every((t) => cfg.ratchets.some((re) => re.test(String(t))));

/**
 * The files of one input merged over its sources (the first source with a file wins). { found, files: [[name, src]] } sorted by
 * name. A source is a folder (its files as they are now) or 2.97's { dir, sha }: a git checkout read at a commit, never its
 * working files (a lane copy: what lands is its commit). src: a file path, or { dir, sha, oid, size } for a blob of that commit.
 */
export function inputFiles(rel, from = []) {
  const files = new Map();
  let found = false;
  const walk = (p, name) => {
    let st; try { st = fs.lstatSync(p); } catch { return; }
    if (st.isSymbolicLink()) { try { st = fs.statSync(p); } catch { return; } }
    if (st.isDirectory()) { for (const e of fs.readdirSync(p)) walk(path.join(p, e), `${name}/${e}`); return; }
    if (!files.has(name)) files.set(name, p);
  };
  for (const f of from) {
    if (typeof f !== 'string') {
      const r = git(f.dir, 'ls-tree', '-r', '-l', '-z', '--full-tree', f.sha, '--', rel.replace(/\/+$/, ''));
      for (const l of r.status === 0 ? r.stdout.split('\0') : []) {
        const m = /^100\d{3} blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(l);
        if (!m) continue;
        found = true;
        if (!files.has(m[3])) files.set(m[3], { dir: f.dir, sha: f.sha, oid: m[1], size: Number(m[2]) });
      }
      continue;
    }
    const src = path.join(f, ...rel.split('/'));
    if (!fs.existsSync(src)) continue;
    found = true;
    walk(src, rel);
  }
  return { found, files: [...files.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) };
}

const BIG = 64 * 1024 * 1024;
const inputBytes = (src) => (typeof src === 'string' ? fs.readFileSync(src) : spawnSync('git', ['cat-file', 'blob', src.oid], { cwd: src.dir, windowsHide: true, maxBuffer: BIG + 1024 }).stdout);
const inputWhere = (src) => (typeof src === 'string' ? slash(src) : `${slash(src.dir)} at ${short(src.sha)}`);

/** Feed one input file's size and bytes to h (a very large one: its time, or its blob id). false when it is gone. */
function feedInput(h, src) {
  let size; let big;
  if (typeof src === 'string') { let st; try { st = fs.statSync(src); } catch { return false; } size = st.size; big = String(Math.floor(st.mtimeMs)); } else { size = src.size; big = src.oid; }
  h.update(`${size}\0`);
  if (size > BIG) h.update(big); else { try { h.update(inputBytes(src)); } catch { h.update('unreadable'); } }
  return true;
}

/**
 * 2.98: name -> true when rules.pins says no tree uses the file: it is under the folder pattern and its {pin} is not what
 * the pin file of any source pins. No pin readable in any source: nothing is left out.
 */
function pinFilter(pins, from) {
  if (!pins) return () => false;
  const pinned = new Set();
  for (const f of from) {
    let text = '';
    if (typeof f === 'string') { try { text = fs.readFileSync(path.join(f, ...pins.file.split('/')), 'utf8'); } catch { /* none here */ } } else { const r = git(f.dir, 'show', `${f.sha}:${pins.file}`); text = r.status === 0 ? r.stdout : ''; }
    try { const v = JSON.parse(text)[pins.key]; if (v !== undefined && v !== null && v !== '') pinned.add(String(v)); } catch { /* not a pin file */ }
  }
  if (!pinned.size) return () => false;
  const re = new RegExp(`^${pins.folder.split('{pin}').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([^/]+)')}/`);
  return (name) => { const m = re.exec(name); return Boolean(m) && !pinned.has(m[1]); };
}

/** 3.20: rules.inputsIgnore, plain repo paths of input files that runs write: left out of the fingerprint and the digests (still copied). 3.30: and the files a land run of the harness rewrote (the record; rules.inputsWritten "keep" leaves none out). */
const writtenFile = engineFileOf('rules-written.json');
export const writtenRecord = (root, engine) => { const j = readJson(writtenFile(root, engine), null); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; };
const leftOut = (cfg) => { const l = [...(cfg?.inputsIgnore || []), ...(cfg?.written && !cfg.written.keep ? Object.keys(writtenRecord(cfg.written.root, cfg.written.engine)) : [])]; return (name) => l.some((x) => underPath(name, x)); };

/** A fingerprint of the git-ignored inputs ('' with none), over inputFiles' merged view. They are not in the tree, so a kept result and STUDIO_RULES_GREEN are valid only for the same inputs. */
export function inputsPrint(cfg, from = []) {
  if (!cfg?.inputs?.length) return '';
  const h = crypto.createHash('sha1');
  const unpinned = pinFilter(cfg.pins, from);
  const out0 = leftOut(cfg);
  for (const rel of cfg.inputs) {
    const { found, files } = inputFiles(rel, from);
    if (!found) { h.update(`${rel}\0missing\n`); continue; }
    for (const [name, p] of files) { if (unpinned(name) || out0(name)) continue; h.update(`${name}\0`); if (!feedInput(h, p)) h.update('gone\n'); }
  }
  return h.digest('hex').slice(0, 12);
}

/** Copy the merged inputs into a checkout; an existing file is never overwritten. */
function copyInputs(cfg, from, dir) {
  const missing = [];
  for (const rel of cfg.inputs || []) {
    const { found, files } = inputFiles(rel, from);
    if (!found) { missing.push(rel); continue; }
    for (const [name, src] of files) {
      const dest = path.join(dir, ...name.split('/'));
      if (fs.existsSync(dest)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (typeof src === 'string') fs.copyFileSync(src, dest); else fs.writeFileSync(dest, inputBytes(src));
    }
  }
  return missing;
}

/** Copy a lane's new shared input files (cfg.share) to <to>: missing files only; an absolute or `..` entry is refused. { copied, skipped: n, refused } */
export function shareInputs({ cfg, laneDir, to, log = () => {} } = {}) {
  const res = { copied: [], skipped: 0, refused: [] };
  if (!laneDir || !to) return res;
  for (const raw of Array.isArray(cfg?.share) ? cfg.share : []) {
    const e = String(raw ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!e || e.startsWith('/') || /^[A-Za-z]:/.test(e) || path.isAbsolute(e) || e.split('/').includes('..')) {
      res.refused.push(String(raw));
      log(`[engine-rules] share: refused "${raw}" (a share entry is a folder inside the repo: no absolute path, no ..)`);
      continue;
    }
    const walk = (p, rel) => {
      let st; try { st = fs.lstatSync(p); } catch { return; }
      if (st.isSymbolicLink()) return; // a link could point anywhere: shared inputs are plain files
      if (st.isDirectory()) { for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n), `${rel}/${n}`); return; }
      if (!st.isFile()) return;
      const dest = path.join(to, ...rel.split('/'));
      if (fs.existsSync(dest)) { res.skipped += 1; return; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(p, dest, fs.constants.COPYFILE_EXCL);
      res.copied.push(rel);
    };
    walk(path.join(laneDir, ...e.split('/')), e);
  }
  if (res.copied.length) log(`[engine-rules] share: copied ${res.copied.length} file(s) to ${slash(to)}`);
  return res;
}

/**
 * The throwaway checkout's git environment and steps. Large files are not smudged unless rules.lfs is true. With
 * rules.paths: `worktree add --no-checkout`, patterns written to the worktree's own info/sparse-checkout, core.sparseCheckout
 * on the command line (`git sparse-checkout set` would change the engine repo's shared config: a lasting change to the owner's repo).
 */
export function checkoutPlan({ dir, sha, cfg = {}, env = process.env } = {}) {
  const gitEnv = { ...env };
  if (cfg?.lfs !== true) gitEnv.GIT_LFS_SKIP_SMUDGE = '1';
  const paths = Array.isArray(cfg?.paths) ? cfg.paths : [];
  return {
    env: gitEnv,
    sparse: paths.length > 0,
    add: paths.length ? ['worktree', 'add', '--no-checkout', '--detach', dir, sha] : ['worktree', 'add', '--detach', dir, sha],
    patterns: paths.map((p) => `/${p}`),
    checkout: ['-c', 'core.sparseCheckout=true', '-c', 'core.sparseCheckoutCone=false', 'checkout', '-q', '--detach', sha],
    full: ['worktree', 'add', '--detach', dir, sha],
  };
}

/** Remove a throwaway checkout of the engine repo. */
export function removeCheckout(repo, dir) {
  git(repo, 'worktree', 'remove', '--force', dir);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  git(repo, 'worktree', 'prune');
}

/** Make the checkout; a failed sparse one falls back to full. { ok, sparse, why } */
export function rulesCheckout({ repo, sha, dir, cfg = {}, env = process.env, log = () => {}, engine = 'unity' } = {}) {
  const p = checkoutPlan({ dir, sha, cfg, env });
  const g = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: p.env, maxBuffer: 32 * 1024 * 1024 });
  if (p.sparse) {
    let why = '';
    const a = g(repo, p.add);
    if (a.status !== 0) why = lastLine(a);
    else {
      const gd = out(g(dir, ['rev-parse', '--absolute-git-dir']));
      if (!gd) why = 'its git folder was not found';
      else {
        try { fs.mkdirSync(path.join(gd, 'info'), { recursive: true }); fs.writeFileSync(path.join(gd, 'info', 'sparse-checkout'), `${p.patterns.join('\n')}\n`); } catch (e) { why = e.message; }
        if (!why) { const c = g(dir, p.checkout); if (c.status !== 0) why = lastLine(c); }
      }
    }
    if (!why) return { ok: true, sparse: true };
    log(`[engine-rules] ${engine}: the sparse checkout of rules.paths failed (${why}); a full checkout instead`);
    removeCheckout(repo, dir);
  }
  const a = g(repo, p.full);
  return a.status === 0 ? { ok: true, sparse: false } : { ok: false, why: lastLine(a) };
}

/** Repo paths that differ between two commits (renames as delete + add), or null. */
export function changedPaths(repo, a, b) {
  const r = git(repo, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', a, b, '--');
  if (r.status !== 0) return null;
  return String(r.stdout || '').split('\0').filter(Boolean);
}

/** 3.31: where a lane left the target: the merge base of the tip and its head (the tip when git can't tell). */
const baseOf = (repo, tip, head) => out(git(repo, 'merge-base', tip, head)) || tip;
/** 3.31: the paths the lane's OWN commits change (merge base to head), not what the target gained since it branched; or null. */
export const ownPaths = (repo, tip, head) => changedPaths(repo, baseOf(repo, tip, head), head);

/**
 * What a batch runs. changed: the batch's changed repo paths (null: unknown); full: a full run is forced.
 * { mode: 'focus' | 'full', filter, command, changed, why, unchanged? }. Focus only when every changed path (under
 * rules.paths, when set) matches a rules.focus.map entry (focusFilters). Nothing under paths changed: the full command
 * with `unchanged` (the target's kept result answers).
 */
export function rulesSelection({ changed = [], cfg, full = false, fullWhy = '', autoNames = null } = {}) {
  const paths = cfg?.paths || [];
  const ign = cfg?.ignore || [];
  const under = (p) => (!paths.length || paths.some((x) => p === x || p.startsWith(`${x}/`))) && !ign.some((x) => p === x || p.startsWith(`${x}/`));
  const ch0 = changed == null ? null : [...new Set(changed.map((p) => String(p || '').replace(/\\/g, '/')).filter(Boolean))].filter(under);
  // rules.focus.ignore paths (Play Mode, UI files) cannot affect the tests: left out before the "does every path map?" test.
  const ig = cfg?.focus && ch0 ? ignoreSplit(ch0, cfg.focus.ignore) : { kept: ch0, ignored: [], bad: [] };
  const ch = ig.kept;
  const more = { ...(ig.ignored.length ? { ignored: ig.ignored } : {}), ...(ig.bad.length ? { ignoreBad: ig.bad } : {}) };
  const fullSel = (why, extra = {}) => ({ mode: 'full', filter: '', command: cfg.command, changed: ch || [], why, ...more, ...extra });
  if (ch && (paths.length || ign.length) && !ch0.length) return fullSel(`nothing ${paths.length ? 'under rules.paths' : 'outside rules.ignore'} changed: the target's kept result answers`, { unchanged: true });
  if (!cfg?.focus) return fullSel(`no rules.focus${cfg?.focusBad?.length ? ` (${cfg.focusBad[0]})` : ''}`);
  // Only ignored paths changed: the smoke filter alone, else the target's kept result.
  if (ch && ch0.length && !ch.length) {
    if (!cfg.focus.smoke) return fullSel(`every changed path matches rules.focus.ignore (${ig.ignored.length}): the target's kept result answers`, { unchanged: true });
    if (!full) return { mode: 'focus', filter: cfg.focus.smoke, command: cfg.focus.test.split('{filter}').join(cfg.focus.smoke), changed: ch, why: `every changed path matches rules.focus.ignore (${ig.ignored.length}): the smoke filter alone`, filters: [cfg.focus.smoke], sources: {}, ...more, ...splitParts(cfg, [cfg.focus.smoke]) };
  }
  if (full) return fullSel(fullWhy || 'a full run was asked for');
  if (!ch) return fullSel('the batch\'s changed paths are not known');
  if (!ch.length) return fullSel('the batch changes no path');
  // 2.86: a path every part reads (rules.focus.shared) changed: every part's result could change, so a full run.
  const sharedHit = (cfg.focus.shared || []).length ? ch.filter((p) => cfg.focus.shared.some((x) => underPath(p, x))) : [];
  if (sharedHit.length) return fullSel(`${sharedHit.length} changed path(s) under rules.focus.shared (every part reads them): ${sharedHit.slice(0, 5).join(', ')}${sharedHit.length > 5 ? ', ...' : ''}`);
  const auto = cfg.focus.auto && Array.isArray(autoNames) ? cfg.focus.auto : null;
  const ff = focusFilters({ changed: ch, map: cfg.focus.map, smoke: cfg.focus.smoke, join: cfg.focus.join, auto, names: autoNames || [] });
  // 2.85: the why names up to 5 of the unmapped paths, so a studio can extend rules.focus.map.
  if (!ff.ok) {
    const all = ff.unmatchedAll || [ff.unmatched];
    // 2.86: a batch that changes only paths no map entry and no auto root could take (art, UI) runs in full, the safe answer;
    // without rules.paths the check cannot know its tests never read them, so the why names that one setting.
    const unread = !paths.length && all.length === ch.length && !(auto && ch.some((p) => underAuto(p, auto)));
    const hint = unread ? '; none of the changed paths is under a rules.focus.map entry or a rules.focus.auto root: rules.paths is not set, so the check cannot know its tests never read them (list the folders the rules tests read in rules.paths and such a batch skips the check)' : '';
    const badAuto = cfg.focusBad?.length && !auto ? `; ${cfg.focusBad[0]}` : '';
    return fullSel(`${ff.unmatched} matches no rules.focus.map entry${cfg.focus.auto ? ' or rules.focus.auto system' : ''}${all.length > 1 ? ` (${all.length} unmapped paths: ${all.slice(0, 5).join(', ')}${all.length > 5 ? ', ...' : ''})` : ''}${hint}${badAuto}`, { unmapped: all.slice(0, 5), ...(unread ? { pathsHint: true } : {}) });
  }
  return { mode: 'focus', filter: ff.filter, command: cfg.focus.test.split('{filter}').join(ff.filter), changed: ch, why: `${ch.length} changed path(s), all mapped by rules.focus${ig.ignored.length ? ` (${ig.ignored.length} more left out by rules.focus.ignore)` : ''}`, filters: ff.filters, sources: ff.sources, ...more, ...splitParts(cfg, ff.filters) };
}

/** With rules.focus.split, a focused selection runs one command per filter group in sequence (one process holds one system's data). { parts: [{ filter, command }] } or {}. */
function splitParts(cfg, filters = []) {
  if (!cfg?.focus?.split) return {};
  const parts = [...new Set(filters.filter(Boolean))].map((f) => ({ filter: f, command: cfg.focus.test.split('{filter}').join(f) }));
  return parts.length > 1 ? { parts } : {};
}

/** rules.focus.ignore / play.focus.ignore: a list of regex strings; an invalid one is skipped where used (ignoreSplit names it). */
export function ignoreList(v) {
  return (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
}

/** Split changed paths by an ignore list: { kept, ignored, bad (patterns that are not a valid regex) }. */
export function ignoreSplit(changed = [], ignore = []) {
  const res = [];
  const bad = [];
  for (const p of ignore || []) { try { res.push(new RegExp(p)); } catch { bad.push(p); } }
  if (!res.length) return { kept: changed.slice(), ignored: [], bad };
  const kept = [];
  const ignored = [];
  for (const p of changed) (res.some((re) => re.test(p)) ? ignored : kept).push(p);
  return { kept, ignored, bad };
}

/**
 * The focus mapping shared by the rules check and the Play Mode stage. map: [{ match: <regex>, filter }]. Every path must
 * match an entry; the filter has $1..$9 replaced by the regex groups (a group the filter uses with anything but letters,
 * digits, . _ - makes that entry not match: the filter goes onto a command line). { ok: true, filters, filter } (unique, then smoke,
 * joined) or { ok: false, unmatched: <first unmapped path> }.
 */
export function focusFilters({ changed = [], map = [], smoke = '', join = '|', auto = null, names = [] } = {}) {
  const filters = [];
  const unmatchedAll = [];
  // 2.86: which map entries (by index) and auto systems gave each filter: a part's own paths for its kept result.
  const sources = {};
  const src = (f) => (sources[f] ||= { map: [], names: [] });
  for (const p of changed) {
    let hit = false;
    for (const [mi, m] of map.entries()) {
      const f = mapFilterOf(m, p);
      if (!f) continue;
      hit = true;
      if (!filters.includes(f)) filters.push(f);
      if (!src(f).map.includes(mi)) src(f).map.push(mi);
    }
    // 2.86: a path no hand-written entry takes goes to rules.focus.auto (hand-written entries win).
    if (!hit && auto) {
      const n = autoNameOf(p, auto, names);
      if (n) {
        const f = autoFilterOf(auto, n);
        hit = true;
        if (!filters.includes(f)) filters.push(f);
        if (!src(f).names.includes(n)) src(f).names.push(n);
      }
    }
    if (!hit) unmatchedAll.push(p);
  }
  if (unmatchedAll.length) return { ok: false, unmatched: unmatchedAll[0], unmatchedAll };
  if (smoke && !filters.includes(smoke)) filters.push(smoke);
  return { ok: true, filters, filter: filters.join(join), sources };
}

/** The filter one map entry gives a path ('' when it does not take it): $1..$9 from the regex groups, each group safe for a command line. */
function mapFilterOf(m, p) {
  let re; try { re = new RegExp(m.match); } catch { return ''; }
  const g = re.exec(p);
  if (!g) return '';
  const vals = g.slice(1, 10).map((v) => v ?? '');
  // 2.86: only the groups the filter uses reach the command line. A group used for grouping alone, as in
  // "^(Sim/A/|tools/a/)" with a filter that names no $n, holds slashes and made the entry match nothing before.
  const used = [...m.filter.matchAll(/\$([1-9])/g)].map((x) => Number(x[1]) - 1);
  if (used.some((i) => !/^[A-Za-z0-9._-]*$/.test(vals[i] ?? ''))) return '';
  return m.filter.replace(/\$([1-9])/g, (_, i) => vals[Number(i) - 1] ?? '').trim();
}

/**
 * engines.<x>.play.focus = { map, smoke, join (";": the Unity Test Framework's separator), ignore, skip, view, unmatched }, or
 * null (not set or unusable). view: regexes of view-only files, they select the smoke. unmatched: "smoke" (default: a path
 * no map entry takes runs the smoke filter, and is recorded so the map gets filled) or "full".
 */
export function playFocusConfig(cfg = {}) {
  const f = cfg?.play && typeof cfg.play === 'object' ? cfg.play.focus : null;
  if (!f || typeof f !== 'object') return null;
  const map = (Array.isArray(f.map) ? f.map : []).filter((m) => m && typeof m.match === 'string' && typeof m.filter === 'string').map((m) => ({ match: m.match, filter: m.filter }));
  // play.focus.skip: paths that need no Play Mode run; a config with only skip is usable.
  const skip = ignoreList(f.skip);
  const view = ignoreList(f.view);
  const unmatched = f.unmatched === 'full' ? 'full' : 'smoke';
  if (!map.length && !skip.length && !view.length && f.unmatched !== 'smoke') return null;
  return { map, smoke: typeof f.smoke === 'string' ? f.smoke.trim() : '', join: typeof f.join === 'string' && f.join ? f.join : ';', ignore: ignoreList(f.ignore), skip, view, unmatched };
}

/** 2.85: the paths no map entry takes (focusFilters stops at the first), in order. */
export function unmappedPaths(changed = [], map = []) {
  return changed.filter((p) => !focusFilters({ changed: [p], map }).ok);
}

export { PLAY_FILTER_SAFE };

/**
 * What the land's Play Mode stage is told (a hint the land script may use; focus is weaker than full). changed: repo
 * paths (null: unknown); full: a full land run. { mode: 'focus' | 'skip' | 'full', filter, why, refused? }. Focus only
 * when every changed path that play.focus.skip does not take matches a map entry and the filter is PLAY_FILTER_SAFE.
 * fixtures (playFixtures): a focus gives `expectMin` and says it in the why line when the filter's fixtures are known.
 */
export function playSelection({ changed = [], cfg = {}, full = false, fullWhy = '', fixtures = null } = {}) {
  const pf = playFocusConfig(cfg);
  const fullSel = (why, extra = {}) => ({ mode: 'full', filter: '', why, ...extra });
  if (!pf) return fullSel('no play.focus');
  // A full land run never skips, so this stays before play.focus.skip.
  if (full) return fullSel(fullWhy || 'a full land run');
  if (!changed) return fullSel('the batch\'s changed paths are not known');
  const ch0 = [...new Set(changed.map((p) => String(p || '').replace(/\\/g, '/')).filter(Boolean))];
  if (!ch0.length) return fullSel('the batch changes no path');
  // play.focus.ignore, as rules.focus.ignore: only ignored paths changed gives the smoke filter alone, else the full stage.
  const ig = ignoreSplit(ch0, pf.ignore);
  const ch = ig.kept;
  const bad = ig.bad.length ? { ignoreBad: ig.bad } : {};
  if (!ch.length) {
    if (pf.smoke && PLAY_FILTER_SAFE.test(pf.smoke)) return { mode: 'focus', filter: pf.smoke, why: `every changed path matches play.focus.ignore (${ig.ignored.length}): the smoke filter alone`, ignored: ig.ignored, ...bad };
    return fullSel(`every changed path matches play.focus.ignore (${ig.ignored.length}) and there is no smoke filter`, { ignored: ig.ignored, ...bad });
  }
  // Paths that match play.focus.skip need no Play Mode of their own: all of them is no run; else the rest must be mapped.
  let skipped = 0;
  let rest = ch;
  if (pf.skip.length) {
    const sk = ignoreSplit(ch, pf.skip);
    for (const b of sk.bad) if (!bad.ignoreBad) bad.ignoreBad = [b]; else if (!bad.ignoreBad.includes(b)) bad.ignoreBad.push(b);
    if (!sk.kept.length && sk.ignored.length) return { mode: 'skip', filter: '', why: `every changed path (${sk.ignored.length}) matches play.focus.skip: no Play Mode run`, ...bad };
    skipped = sk.ignored.length;
    rest = sk.kept;
  }
  // play.focus.view paths, and (unmatched: "smoke") paths no map entry takes, select the smoke filter instead of the full stage.
  const vw = ignoreSplit(rest, pf.view);
  for (const b of vw.bad) if (!bad.ignoreBad) bad.ignoreBad = [b]; else if (!bad.ignoreBad.includes(b)) bad.ignoreBad.push(b);
  const smokeOk = !!pf.smoke && PLAY_FILTER_SAFE.test(pf.smoke);
  let mapped = vw.kept;
  let smokePaths = vw.ignored.slice();
  let ff = focusFilters({ changed: mapped, map: pf.map, smoke: pf.smoke, join: pf.join });
  let gaps = [];
  if (!ff.ok && pf.unmatched === 'smoke' && smokeOk) {
    gaps = ff.unmatchedAll;
    smokePaths = [...smokePaths, ...ff.unmatchedAll];
    mapped = mapped.filter((p) => !ff.unmatchedAll.includes(p));
    ff = focusFilters({ changed: mapped, map: pf.map, smoke: pf.smoke, join: pf.join });
  }
  if (!ff.ok) {
    // 2.85: name every path no map entry takes (up to 5), so a studio can see what to add to its map.
    const um = unmappedPaths(mapped, pf.map);
    const why = pf.unmatched === 'smoke' ? ' (play.focus.unmatched is "smoke" but there is no usable play.focus.smoke, so the stage runs in full)' : '';
    return fullSel(`${um.length} changed path(s) match no play.focus.map entry: ${um.slice(0, 5).join(', ')}${um.length > 5 ? ', ...' : ''}${pf.map.length ? '' : ' (play.focus has no map)'}${why}`, { unmatched: um.slice(0, 5), unmatchedAll: um, unmatchedCount: um.length, ...bad });
  }
  if (smokePaths.length && !smokeOk) return fullSel(`${smokePaths.length} changed path(s) are view-only (play.focus.view) but there is no usable play.focus.smoke: ${smokePaths.slice(0, 5).join(', ')}${smokePaths.length > 5 ? ', ...' : ''}`, bad);
  if (!ff.filter) return fullSel('the filter is empty', bad);
  if (!PLAY_FILTER_SAFE.test(ff.filter)) return fullSel(`refused the filter "${ff.filter.slice(0, 120)}": only letters, digits, space and _ . ; | ~ = ! ( ) * - may reach the land command`, { refused: true, ...bad });
  const expectMin = filterMinutes(ff.filter, fixtures);
  const more = `${ig.ignored.length ? ` (${ig.ignored.length} more left out by play.focus.ignore)` : ''}${expectMin == null ? '' : `; about ${expectMin} min expected`}`;
  const extra = { ...(expectMin == null ? {} : { expectMin }), ...bad };
  if (smokePaths.length) {
    const parts = [mapped.length ? `${mapped.length} mapped by play.focus` : '', skipped ? `${skipped} need no Play Mode (play.focus.skip)` : '', `${smokePaths.length} went to the smoke filter because they are view or unmatched (${smokePaths.slice(0, 5).join(', ')}${smokePaths.length > 5 ? ', ...' : ''})`].filter(Boolean);
    return { mode: 'focus', filter: ff.filter, why: `${parts.join('; ')}${more}`, smokePaths, unmatchedAll: gaps, ...extra };
  }
  return { mode: 'focus', filter: ff.filter, why: `${rest.length} changed path(s) ${skipped ? `mapped by play.focus, ${skipped} more need no Play Mode (play.focus.skip)` : 'all mapped by play.focus'}${more}`, ...extra };
}

/**
 * Is a full run due (fullEveryHours, STUDIO_ENGINE_RULES_FULL, --full)? '' or why. owe (2.91, the train): only what a person
 * asked for (--full, STUDIO_ENGINE_RULES_FULL, fullEveryHours 0) makes the batch's check full; the hours owe a full run on
 * the target alone instead (fullRulesOwed, fullRulesRun).
 */
export function fullDue(root, engine, cfg, { env = process.env, full = false, owe = false } = {}) {
  if (!cfg?.focus) return '';
  if (full) return 'a full run was asked for (--full)';
  if (on(env.STUDIO_ENGINE_RULES_FULL)) return 'a full run was asked for (STUDIO_ENGINE_RULES_FULL)';
  if (owe && cfg.focus.fullEveryHours > 0) return '';
  const at = Date.parse(readCache(root, engine).lastFullAt || '');
  if (!Number.isFinite(at)) return 'no full pass is recorded yet';
  const h = cfg.focus.fullEveryHours;
  return Date.now() - at >= h * 3600000 ? `the last full pass is older than ${h} h (rules.focus.fullEveryHours)` : '';
}

const cmdKey = (c) => {
  const vars = Object.keys(c.env || {}).sort().map((k) => `${k}=${c.env[k]}`);
  const kv = Object.keys(c.keyEnv || {}).sort().map((k) => `${k}=${c.keyEnv[k]}`);
  return sha1(`${c.command}\n${c.inputs.join('\n')}${vars.length ? `\nenv:${vars.join('\n')}` : ''}${kv.length ? `\nkeyenv:${kv.join('\n')}` : ''}${c.paths?.length ? `\npaths:${c.paths.join('\n')}` : ''}${c.ignore?.length ? `\nignore:${c.ignore.join('\n')}` : ''}${c.lfs ? '\nlfs' : ''}`);
};
const readCache = (root, engine) => { const j = readJson(rulesFile(root, engine), null); return j && typeof j === 'object' && j.trees && typeof j.trees === 'object' ? j : { trees: {}, runs: [] }; };
/** 3.40 (v2): fn() (a synchronous rules run) writes nothing to the rules record: no kept green, red, part or timeout. */
let quiet = 0;
export const withoutRecord = (fn) => { quiet += 1; try { return fn(); } finally { quiet -= 1; } };
function writeCache(root, engine, fn) {
  if (quiet) return;
  try {
    const j = readCache(root, engine);
    fn(j);
    writeJson(rulesFile(root, engine), j);
  } catch { /* the cache is a saving, never a requirement */ }
}
function keep(root, engine, key, rec, run = true) {
  writeCache(root, engine, (j) => {
    delete j.trees[key];
    j.trees[key] = rec;
    const keys = Object.keys(j.trees);
    for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete j.trees[k];
    if (run) j.runs = [...(Array.isArray(j.runs) ? j.runs : []), { at: rec.at, status: rec.status, ms: rec.ms, mode: rec.mode }].slice(-40);
  });
}

/** 2.94: the kept results' keys now, and forgetting those added since such a list. 2.96, 3.51 (f2): see keptOnDrop. */
// keepTree keeps exact-tree greens and shard greens keyed by what they read: facts about those files whatever the land run did.
const keptOnDrop = (k, x, v) => v?.status === 'pass' && (k === 'trees' ? !v.reads : k === 'parts' && /^shard:(tree|reads|files):/.test(x));
export function rulesCacheKeys(root, engine) { const j = readCache(root, engine); return { trees: Object.keys(j.trees), parts: Object.keys(j.parts || {}), timedOut: Object.keys(j.timedOut || {}) }; }
/** 3.40 (measure only): a dropped check ahead's finished shard greens, kept in a side file nothing else reads. */
const droppedFile = engineFileOf('ahead-dropped.json');
export function aheadDropNote(root, engine, before) {
  try {
    const all = Object.entries(readCache(root, engine).parts || {}).filter(([k, v]) => v?.status === 'pass' && !(before?.parts || []).includes(k)); const parts = all.filter(([k, v]) => !keptOnDrop('parts', k, v)).map(([key, v]) => ({ filter: v.filter, key, seconds: Number(v.seconds) || 0 }));
    writeJson(droppedFile(root, engine), { at: new Date().toISOString(), parts, kept: all.length - parts.length });
  } catch { /* a measurement only */ }
}
/** The next rules check, once it knows which shards run: what the side file's greens would have saved. Event once; file removed. */
function aheadMissed(root, engine, keys, ran) {
  try {
    const f = droppedFile(root, engine); const d = readJson(f, null);
    if (!d || !Array.isArray(d.parts) || !(Date.now() - Date.parse(d.at) < 864e5)) return;
    const hit = d.parts.filter((x) => x && Object.values(keys).includes(x.key));
    const seconds = hit.reduce((n, x) => n + (Number(x.seconds) || 0), 0);
    fs.rmSync(f, { force: true });
    emitEvent({ type: 'engine.rules.ahead_missed', agent: 'gates', track: `engine:${engine}`, status: 'ok', msg: `${engine} rules check: ${hit.length} of the ${d.parts.length} shard green(s) of a dropped check ahead match the ${ran} shard(s) run now (${seconds} s)${d.kept ? `; ${d.kept} more were kept and are not counted` : ''}`, meta: { engine, shards: hit.length, seconds, of: ran, dropped: d.parts.length, kept: Number(d.kept) || 0 } });
  } catch { /* a measurement only */ }
}
export function rulesCacheForget(root, engine, before, { keepTree = false } = {}) {
  if (!before) return;
  const exact = (k, x, v) => keepTree && keptOnDrop(k, x, v);
  writeCache(root, engine, (j) => { for (const k of ['trees', 'parts', 'timedOut']) for (const x of Object.keys(j[k] || {})) if (!(before[k] || []).includes(x) && !exact(k, x, j[k][x])) delete j[k][x]; });
}

/** Median minutes of the last recorded runs that ran to the end, or null. */
export function rulesMinutes(root, engine) {
  const runs = (readCache(root, engine).runs || []).filter((r) => ['pass', 'red'].includes(r.status) && r.ms > 0 && r.mode !== 'names').slice(-12).map((r) => r.ms).sort((a, b) => a - b);
  return runs.length ? Math.round(runs[Math.floor(runs.length / 2)] / 6000) / 10 : null;
}

// Results kept per part. With rules.focus.auto or rules.focus.shared, a focused check is a list of parts (one per filter).
// A part's green is kept under the blob ids of its own files, the tree ids of rules.focus.shared, the command, and its own
// input files when rules.focus.auto.inputs attributes them (else all inputs). The smoke part reads everything: it is keyed by
// the whole tree (or rules.paths). Only greens are kept; a red is always run again.

const PART_KEEP = 600;
/** Per-part usage is only on with the 2.86 settings: without them the keys and runs are 2.85's. */
export const perPartOn = (cfg) => Boolean(cfg?.focus && (cfg.focus.auto || cfg.focus.shared?.length));

const treeCache = new Map();
/** Every file of a commit as [path, blob id] (cached for a few commits: one ls-tree per commit per check). */
function treeFiles(repo, sha) {
  const k = `${repo}\0${sha}`;
  if (treeCache.has(k)) return treeCache.get(k);
  const r = spawnSync('git', ['-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', sha], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024 });
  const files = r.status === 0 ? String(r.stdout || '').split('\0').filter(Boolean).map((l) => { const t = l.indexOf('\t'); return [l.slice(t + 1), l.slice(0, t).split(' ')[2]]; }) : null;
  treeCache.set(k, files);
  if (treeCache.size > 6) treeCache.delete(treeCache.keys().next().value);
  return files;
}

/** The files of a commit by the filter that takes them (hand-written map entries first, then auto), as selection does. Map<filter, [path\0id]>. */
function ownersAt(ctx, sha) {
  if (ctx.owners.has(sha)) return ctx.owners.get(sha);
  const by = new Map();
  const files = treeFiles(ctx.repo, sha);
  const add = pushToOf(by);
  // 2.95: what gave each filter (a map entry, auto systems) and the files no filter takes, for rules.shards.
  const kinds = new Map();
  const kind = (f) => { if (!kinds.has(f)) kinds.set(f, { map: false, names: new Set() }); return kinds.get(f); };
  const loose = [];
  for (const [p, id] of files || []) {
    let hit = false;
    for (const m of ctx.cfg.focus?.map || []) { const f = mapFilterOf(m, p); if (f) { hit = true; add(f, `${p}\0${id}`); kind(f).map = true; } }
    if (!hit && ctx.auto && underAuto(p, ctx.auto)) { const n = autoNameOf(p, ctx.auto, ctx.names); if (n) { hit = true; add(autoFilterOf(ctx.auto, n), `${p}\0${id}`); kind(autoFilterOf(ctx.auto, n)).names.add(n); } }
    if (!hit) loose.push(p);
  }
  const own = new Map();
  const ownSet = (f) => { if (!own.has(f)) own.set(f, new Set((by.get(f) || []).map((l) => l.slice(0, l.indexOf('\0'))))); return own.get(f); };
  const res = files ? Object.assign(by, { kinds, loose, looseSet: new Set(loose), ownSet, paths: new Set(files.map(([x]) => x)) }) : null;
  ctx.owners.set(sha, res);
  return res;
}

/** The input files' digests, once per check: [{ rel, name, digest, where }] plus missing inputs as { rel, missing }. */
export function inputIndex(cfg, src, all = false) {
  const list = [];
  const out0 = all ? () => false : leftOut(cfg);
  for (const rel of cfg?.inputs || []) {
    const { found, files } = inputFiles(rel, src);
    if (!found) { list.push({ rel, missing: true }); continue; }
    for (const [name, p] of files) {
      if (out0(name)) continue;
      const h = crypto.createHash('sha1');
      list.push({ rel, name, digest: feedInput(h, p) ? h.digest('hex') : 'gone', where: inputWhere(p) });
    }
  }
  return list;
}

/**
 * 3.30: the harness's own land run, watched: the digests of every rules.inputs file before it starts and, from the returned
 * function, after it ends. A file that differs, appeared or vanished across that pair is "written by the run": it goes in
 * .studio/engine/<x>-rules-written.json and, unless rules.inputsWritten is "keep", is left out of the fingerprint from then on
 * (one warn event the first time). One a run has not rewritten for 20 runs leaves the record. Nobody else's change is added.
 */
export function landWatch({ root, engine, from = [], env = process.env } = {}) {
  let cfg; try { cfg = rulesConfig(engine, { root, env }); } catch { cfg = null; }
  if (!cfg?.inputs?.length) return () => {};
  const digests = () => new Map(inputIndex(cfg, from, true).filter((x) => x.name).map((x) => [x.name, x.digest]));
  let before = digests();
  return () => {
    const after = digests();
    const hit = [...new Set([...before.keys(), ...after.keys()])].filter((n) => before.get(n) !== after.get(n)).sort();
    before = after;
    const rec = writtenRecord(root, engine);
    const at = new Date().toISOString();
    const fresh = hit.filter((n) => !rec[n]);
    for (const n of hit) rec[n] = rec[n] ? { ...rec[n], last: at, runs: rec[n].runs + 1, idle: 0 } : { first: at, last: at, runs: 1, idle: 0 };
    for (const n of Object.keys(rec)) if (!hit.includes(n) && (rec[n].idle = (rec[n].idle || 0) + 1) >= 20) delete rec[n];
    try { if (hit.length || Object.keys(rec).length) writeJson(writtenFile(root, engine), rec); } catch { /* the hint is only a saving */ }
    for (const n of fresh.slice(0, 10)) {
      const rel = cfg.inputs.find((x) => underPath(n, x)) || '';
      try { emitEvent({ type: 'engine.rules_input_written', agent: env.STUDIO_LOCK_OWNER || 'gates', track: `engine:${engine}`, status: 'warn', msg: `${engine} rules check: input file ${n} (folder ${rel}) was rewritten by the land run itself; ${cfg.written.keep ? 'rules.inputsWritten is "keep": it still moves every shard that keys on it' : 'it is left out of the inputs fingerprint from now on (rules.inputsWritten "ignore"); the next check runs once more'}`.slice(0, 400), meta: { engine, folder: rel, file: n, at, keep: cfg.written.keep } }); } catch { /* the record stands */ }
    }
  };
}
/** 3.30: train status: the input files a land run rewrites, and what is done about them. */
export function writtenLines(root, engine) {
  const names = Object.keys(writtenRecord(root, engine));
  if (!names.length) return [];
  const keep = Boolean(rulesConfig(engine, { root })?.written?.keep);
  return [`Rules inputs the land run rewrites (${names.length}): ${names.slice(0, 3).join(', ')}${names.length > 3 ? ', ...' : ''}: ${keep ? 'kept in the fingerprint (rules.inputsWritten "keep"), so each run moves every shard that keys on them' : 'left out of the fingerprint (the land run rewrites them); to judge them, set rules.inputsWritten "keep"; an entry leaves after 20 land runs that do not rewrite it'}.`];
}

/** 2.97: the first input that differs from an inputIndex taken before ('<name> changed (<where>)'), or '' when none does. */
export function inputsChanged(cfg, src, before = []) {
  const k = (x) => x.name || x.rel;
  const was = new Map(before.map((x) => [k(x), x]));
  for (const x of inputIndex(cfg, src)) {
    const b = was.get(k(x));
    was.delete(k(x));
    if (x.missing) { if (!b?.missing) return `${x.rel} is missing now`; continue; }
    if (!b || b.missing) return `${x.name} is new (${x.where})`;
    if (b.digest !== x.digest) return `${x.name} changed (${x.where}${b.where !== x.where ? `; it was read from ${b.where}` : ''})`;
  }
  const gone = [...was.values()][0];
  return gone ? `${k(gone)} is gone (it was read from ${gone.where || 'the input folders'})` : '';
}

/**
 * A check's context for part keys: { repo, cfg, auto, names, owners, inputs }. names: the auto systems (autoSystems).
 */
export function partContext({ repo, cfg, names = [], src = [] } = {}) {
  return { repo, cfg, auto: cfg?.focus?.auto || null, names, owners: new Map(), inputs: inputIndex(cfg, src) };
}

/** The parts of a focused selection: [{ filter, command, smoke, map: [index], names: [system] }]. */
export function selectionParts(sel, cfg) {
  const fs0 = Array.isArray(sel?.filters) && sel.filters.length ? sel.filters : sel?.filter ? [sel.filter] : [];
  return [...new Set(fs0.filter(Boolean))].map((f) => {
    const s = sel.sources?.[f] || { map: [], names: [] };
    return { filter: f, command: cfg.focus.test.split('{filter}').join(f), smoke: f === cfg.focus.smoke /* it reads everything, whatever entry names it */, map: s.map.slice(), names: s.names.slice() };
  });
}

/** { key, exists } of one part at a commit. exists: the part has files there (false: a system the commit does not have yet). 3.00: drop(path) leaves own files out. */
export function partKey(ctx, sha, part, drop = null) {
  const { repo, cfg } = ctx;
  let own;
  let exists = true;
  if (part.smoke || (!part.map.length && !part.names.length)) own = `all:${rulesKey({ repo, sha, cfg, sel: { mode: 'full', filter: '', command: '' } }).split('|')[0]}`;
  else {
    const by = ownersAt(ctx, sha);
    if (!by) return { key: null, exists: false };
    const lines = (by.get(part.filter) || []).filter((l) => !drop || !drop(l.slice(0, l.indexOf('\0'))));
    exists = (by.get(part.filter) || []).length > 0;
    own = `own:${sha1(lines.join('\n'))}`;
  }
  const shared = (cfg.focus.shared || []).map((p) => `${p}\0${out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}:${p}`)) || 'none'}`).join('\n');
  // Inputs: only the part's own (auto.inputs) and the unattributed, else all of them.
  const tpl = autosOf(ctx.auto).map((a) => ({ paths: a.inputs || [] }));
  const attributed = !part.smoke && !part.map.length && part.names.length && part.names.every((id) => tpl[sysOf(id).i]?.paths.length);
  const ins = ctx.inputs.filter((x) => {
    if (!attributed || x.missing) return true;
    const owner = autoNameOf(x.name, tpl, ctx.names);
    return !owner || part.names.some((n) => n.toLowerCase() === owner.toLowerCase());
  }).map((x) => (x.missing ? `${x.rel}\0missing` : `${x.name}\0${x.digest}`));
  return { key: `part:${sha1(part.filter)}|${own}|shared:${sha1(shared)}|${cmdKey({ ...cfg, command: part.command })}|in:${sha1(ins.join('\n'))}`, exists };
}

/** The name a whole run (no filter) goes by when admitted and timed. */
const FULL_STAT = '(full run)';
/**
 * 2.95: the shards of a full run at a commit: the smoke filter, each filter focus.map and focus.auto give the commit's files
 * (one per system), the listed filters, then rest. [{ filter, command, smoke, map, names, whole }] (whole: keyed by the
 * whole tree; no files of its own), or null when the commit cannot be read.
 */
export function shardList(ctx, sha) {
  const { cfg } = ctx;
  const cmd = (f) => cfg.shards.test.split('{filter}').join(f);
  const list = [];
  const add = (p) => { if (p.filter && !list.some((x) => x.filter === p.filter)) list.push({ command: cmd(p.filter), smoke: false, map: [], names: [], whole: true, ...p }); };
  if (cfg.focus?.smoke) add({ filter: cfg.focus.smoke, smoke: true });
  if (cfg.focus) {
    const by = ownersAt(ctx, sha);
    if (!by) return null;
    for (const f of [...by.keys()].sort()) { const k = by.kinds.get(f); add({ filter: f, map: k?.map ? [0] : [], names: [...(k?.names || [])], whole: false }); }
  }
  for (const f of cfg.shards.filters) add({ filter: f });
  if (cfg.shards.rest) add({ filter: cfg.shards.rest, rest: true });
  return list;
}

const underAny = (p, list) => (list || []).some((x) => underPath(p, x));
/** 3.40 (j): every path is under rules.ignore (an empty list or no path: false). */
export const ignoredOnly = (cfg, paths = []) => Boolean(cfg?.ignore?.length) && paths.length > 0 && paths.every((p) => underAny(p, cfg.ignore));
const inScope = (cfg, p) => (!cfg.paths?.length || underAny(p, cfg.paths)) && !underAny(p, cfg.ignore);
/** 3.00: the shard's own regexes (rules.shards.reads, by filter, then "smoke" or "rest"), or null: it reads the whole tree. */
const wholeReads = (cfg, part) => cfg.shards.reads?.[part.filter] || (part.smoke && cfg.shards.reads?.smoke) || (part.rest && cfg.shards.reads?.rest) || null;
/**
 * 3.00: the one rule of what moves a shard's key (docs/ENGINE-TRACKS.md): does a change to path p move it? owners: ownersAt
 * of a tree that holds p. "tree": every path in scope. "reads": a whole-tree shard reads its rules.shards.reads files, else
 * every path but rules.focus.ignore ones with rules.shards.ignore; a mapped shard reads its own files, focus.shared and the
 * loose files (no shard takes them) outside focus.ignore and shards.looseRestOnly; with shards.ignore, never focus.ignore ones.
 */
function shardReads(cfg, part, p, owners) {
  if (!inScope(cfg, p)) return false;
  const sh = cfg.shards;
  if (sh.keep !== 'reads') return true;
  const ign = anyRe(cfg.focus?.ignore, p);
  if (part.whole) { const r = wholeReads(cfg, part); return r ? anyRe(r, p) : !(sh.ignore && ign); }
  if (sh.ignore && ign) return false;
  if (underAny(p, cfg.focus?.shared)) return true;
  if (owners?.looseSet?.has(p)) return !ign && !anyRe(sh.looseRestOnly, p);
  return Boolean(owners?.ownSet?.(part.filter).has(p));
}

/** 2.95: the files no shard takes that a mapped shard reads (shardReads): a hash. 3.00: less rules.shards.looseRestOnly. */
function looseKey(ctx, sha) {
  const by = ownersAt(ctx, sha);
  const lines = (by?.loose || []).filter((p) => !underAny(p, ctx.cfg.focus?.shared) && shardReads(ctx.cfg, { whole: false, filter: '' }, p, by));
  const ids = new Map(treeFiles(ctx.repo, sha) || []);
  return sha1(lines.map((p) => `${p}\0${ids.get(p)}`).join('\n'));
}

/**
 * 2.95: the key a shard's green is kept under. "tree" (the default): the exact tree, command and inputs. "reads": a shard
 * with files of its own is keyed by what it reads (the 2.86 part key) plus the loose files it reads; a shard without files
 * of its own by the whole tree, or (3.00) by the files shardReads gives it when rules.shards.reads or .ignore narrows that.
 */
function shardKey(ctx, sha, part, print) {
  const { cfg } = ctx;
  const narrow = cfg.shards.keep === 'reads' && part.whole && (wholeReads(cfg, part) || (cfg.shards.ignore && cfg.focus?.ignore?.length));
  if (narrow) {
    const files = treeFiles(ctx.repo, sha);
    if (!files) return null;
    const own = files.filter(([p]) => shardReads(cfg, part, p, null)).map(([p, id]) => `${p}\0${id}`);
    return `shard:files:${sha1(part.filter)}|${sha1(own.join('\n'))}|${cmdKey({ ...cfg, command: part.command })}|${print}`;
  }
  if (cfg.shards.keep === 'reads' && !part.whole) {
    const by = cfg.shards.ignore ? ownersAt(ctx, sha) : null;
    const k = partKey(ctx, sha, part, by ? (p) => !shardReads(cfg, part, p, by) : null);
    return k.key ? `shard:reads:${k.key}|loose:${looseKey(ctx, sha)}` : null;
  }
  return `shard:tree:${rulesKey({ repo: ctx.repo, sha, cfg, sel: { mode: 'focus', filter: part.filter, command: part.command }, print })}`;
}

/**
 * 3.10 (r): the key a focus part's green is kept under. With rules.shards.keep "reads" it is that shard's own key (shardKey),
 * so a focus check, a full sharded check, the check ahead and a re-check share one set of greens; else the 2.86 part key.
 */
function focusPartKey(ctx, sha, p, print) {
  const { cfg } = ctx;
  if (cfg.shards?.keep !== 'reads') return partKey(ctx, sha, p).key;
  const sp = (shardList(ctx, sha) || []).find((x) => x.filter === p.filter) || { ...p, whole: p.smoke || (!p.map.length && !p.names.length), command: cfg.shards.test.split('{filter}').join(p.filter) };
  return shardKey(ctx, sha, sp, print);
}

/** 2.95: with rules.shards.keep "reads", is the backstop due (a sharded run that reuses no green from another tree)? '' or why. */
function shardsFreshDue(root, engine, cfg, now = Date.now()) {
  if (cfg?.shards?.keep !== 'reads') return '';
  const h = cfg.shards.freshEveryHours;
  const at = Date.parse(readCache(root, engine).shardsFreshAt || '');
  if (!Number.isFinite(at)) return 'no sharded run has yet reused nothing from another tree';
  return now - at >= h * 3600000 ? `the last sharded run that reused nothing from another tree is older than ${h} h (rules.shards.freshEveryHours)` : '';
}

/** 3.00: the last green of a shard filter (any key) that names its tree, or null. Read from the kept parts. */
function lastGreen(root, engine, filter) {
  const ps = Object.values(readCache(root, engine).parts || {});
  for (let i = ps.length - 1; i >= 0; i -= 1) if (ps[i].filter === filter && ps[i].status === 'pass' && ps[i].tree) return ps[i];
  return null;
}
/** 3.20: what a kept shard green says about its key, to name later what changed: command, other settings, keyEnv values, inputs. */
const relNote = (inputs) => { const by = {}; for (const x of inputs || []) (by[x.rel] ||= []).push(x.missing ? 'missing' : `${x.name}\0${x.digest}`); return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, sha1(v.join('\n')).slice(0, 10)])); };
const partNote = (cfg, filter, print, rels = null) => {
  const t = cfg.shards ? cfg.shards.test : cfg.focus?.test;
  const h = (x) => sha1(String(x)).slice(0, 10);
  return { cmd: h(t ? t.split('{filter}').join(filter) : ''), set: h(cmdKey({ ...cfg, command: '' })), kenv: Object.fromEntries(Object.entries(cfg.keyEnv || {}).map(([k, v]) => [k, h(v)])), in: print || '', ...(rels ? { inr: rels } : {}) };
};
function unreadWhy({ cfg, inputs }, part, print, rec, last, root, engine) {
  if (rec.cmd === undefined) return { text: `its command, a keyEnv setting or its inputs changed since its last green (kept before 3.20, which did not note which; on tree ${short(last)})`, short: 'changed (not noted)', by: 'changed, not noted' };
  const now = partNote(cfg, part.filter, print);
  if (now.cmd !== rec.cmd) return { text: `its command changed since its last green (on tree ${short(last)})`, short: 'command changed', by: 'command' };
  const ks = Object.keys(now.kenv).filter((k) => now.kenv[k] !== (rec.kenv || {})[k]);
  const gone = Object.keys(rec.kenv || {}).filter((k) => !(k in now.kenv));
  if (ks.length || gone.length) { const n = [...ks, ...gone]; return { text: `setting ${n.join(', ')} changed since its last green (rules.keyEnv)`, short: `setting ${n[0]} changed`, by: `setting ${n[0]}` }; }
  if (now.in !== rec.in) {
    const nr = relNote(inputs);
    const rels = Object.keys(rec.inr || {}).concat(Object.keys(nr)).filter((k, i, a) => a.indexOf(k) === i && nr[k] !== (rec.inr || {})[k]);
    const at = rels.map((k) => { const w = (inputs.find((x) => x.rel === k && x.where) || {}).where; return w ? `${k} (e.g. ${w})` : k; });
    // Keep mode: a changed file the harness's own land run rewrites (the record) is named.
    const w = rels.length ? Object.keys(writtenRecord(root, engine)).find((n) => rels.some((k) => underPath(n, k))) : '';
    if (w) return { text: `input folder ${rels[0]} changed: the land run rewrites ${w} (rules.inputsWritten is "keep": it moves every shard that keys on it)`, short: `input ${w} rewritten by a run`, by: `input file ${w}` };
    return { text: `${rels.length ? `input folder ${at.slice(0, 3).join(', ')} changed` : 'the git-ignored input files (rules.inputs) changed'} since its last green`, short: rels.length ? `input ${rels[0]} changed` : 'inputs changed', by: rels.length ? `input folder ${rels[0]}` : 'input folder' };
  }
  if (now.set !== rec.set) return { text: 'a rules setting (rules.env, paths, ignore, lfs or inputs) changed since its last green', short: 'rules setting changed', by: 'rules setting' };
  return { text: `the files it reads are the same as at its last green (on tree ${short(last)}); its kept green was pushed out or forgotten`, short: 'green forgotten', by: 'green forgotten' };
}
const commonDir = (ps) => { let d = ps[0].split('/').slice(0, -1); for (const p of ps) { const s = p.split('/'); let k = 0; while (k < d.length && s[k] === d[k]) k += 1; d = d.slice(0, k); } return d.join('/'); };
/**
 * 3.00: why a shard that is not kept runs again: the files it reads (shardReads) that changed since its last green, by a
 * diff of that green's tree and this one (memo: one diff per tree). { text, short } ("<n> file(s) changed under X/").
 */
/** 3.30: counts by reason, two maps added (at most 12 reasons: the rest is "others"). */
const sumBy = (a = {}, b = {}) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = (o[k] || 0) + v; const ks = Object.keys(o).sort((x, y) => o[y] - o[x]); if (ks.length <= 12) return o; const top = Object.fromEntries(ks.slice(0, 11).map((k) => [k, o[k]])); top.others = ks.slice(11).reduce((n, k) => n + o[k], 0); return top; };
function ranWhy(ctx, root, engine, { sha, tree, part, fresh, hit, memo, print = '' }) {
  if (fresh && hit) return { text: `the backstop is due (${fresh})`, short: 'backstop due', by: 'backstop' };
  const rec = lastGreen(root, engine, part.filter);
  const last = rec?.tree;
  if (!last) return { text: 'no green of it is on record', short: 'no green on record', by: 'no earlier green' };
  if (!memo.has(last)) memo.set(last, last === tree ? [] : changedPaths(ctx.repo, last, tree) || []);
  const now = ownersAt(ctx, sha); const then = ownersAt(ctx, last);
  const by = (p) => (now?.paths.has(p) ? now : then);
  const ps = memo.get(last).filter((p) => shardReads(ctx.cfg, part, p, by(p)));
  if (!ps.length) return unreadWhy(ctx, part, print, rec, last, root, engine);
  const whole = part.whole && ctx.cfg.shards.keep === 'reads' && !wholeReads(ctx.cfg, part) ? ' (whole tree)' : '';
  const dir = commonDir(ps);
  return { text: `${ps.length} file(s) it reads changed since its last green: ${ps.slice(0, 5).join(', ')}${ps.length > 5 ? ', ...' : ''}${whole}`, short: `${ps.length} file(s) changed${dir ? ` under ${dir}/` : ''}`, by: 'files it reads', ps, owners: by };
}

/**
 * 3.40 (w): measurement only: the changed files no shard owns that made every mapped shard run again (rows: ranWhy's of the
 * shards that ran by "files it reads"). { files, dirs, sample, shards, of } or null; it never decides what runs.
 */
function looseOf(ctx, rows, of, t0 = Date.now()) {
  if (ctx.cfg.shards.keep !== 'reads') return null;
  const mine = rows.filter((r) => !r.part.whole && r.ps.every((p) => r.owners(p)?.looseSet?.has(p) && !underAny(p, ctx.cfg.focus?.shared)));
  const files = [...new Set(mine.flatMap((r) => r.ps))];
  if (!files.length || mine.length < 2 || Date.now() - t0 > 2000) return null;
  const n = {};
  for (const p of files) { const d = p.split('/').slice(0, -1).join('/'); n[d] = (n[d] || 0) + 1; }
  return { files: files.length, dirs: Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([dir, k]) => ({ dir, n: k })), sample: files.slice(0, 5), shards: mine.length, of };
}
/** 3.40 (w): the digest's line: 2 or more checks in 24 h ran every mapped shard because of files no shard owns ('' with fewer). */
export function looseDigestLine(events, now = Date.now()) {
  const hit = (events || []).filter((e) => e.type === 'engine.rules' && (Date.parse(e.ts) || 0) >= now - 86400000 && e.meta?.shards?.loose && e.meta.shards.loose.shards === e.meta.shards.loose.of);
  if (hit.length < 2) return '';
  const n = {};
  for (const e of hit) for (const d of e.meta.shards.loose.dirs) n[d.dir] = (n[d.dir] || 0) + d.n;
  const top = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
  return `Rules: ${hit.length} checks in 24 h ran every mapped shard again because of files no shard owns, mostly under ${top || '(the repo root)'}/ (${Math.round(hit.reduce((m, e) => m + (e.meta.ms || 0), 0) / 6000) / 10} min): see docs/ENGINE-TRACKS.md, what moves a shard's key.`;
}

/**
 * 2.95: a full rules check as shards (rules.shards) on one commit. A shard with a kept green is not run; the others run one
 * command each in one checkout (runRulesAt's split runner: one at a time unless splitMax and free RAM allow more). Full
 * (mode 'full') only with rules.shards.rest; else mode 'shards', never a full pass. only: the filters to run (a narrowing
 * step). The result is runRulesAt's plus shards: { n, kept, keptOther, ran, complete, keep, fresh? }.
 */
export function shardsRun({ engine = 'unity', repo, sha, cfg, from = [], extraFrom = [], only = null, root = mainRoot(), id = 'rules', env = process.env, log = () => {}, useCache = true, admit = null, later = null, run = runRulesAt, measure = looseOf } = {}) {
  const tree = out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{tree}`));
  if (!tree) return { status: 'error', why: `${short(sha)} is not a commit of the ${engine} repo`, ms: 0 };
  const src = [...from, ...extraFrom];
  const print = inputsPrint(cfg, src);
  const complete = Boolean(cfg.shards.rest) && !only;
  const mode = complete ? 'full' : 'shards';
  const sys = cfg.focus?.auto ? autoSystems({ repo, shas: [sha], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
  const ctx = partContext({ repo, cfg, names: sys?.names || [], src });
  let list = shardList(ctx, sha);
  if (!list) return { status: 'error', why: `the files of ${short(sha)} could not be read for rules.shards`, ms: 0, mode };
  if (only) list = only.map((f) => list.find((p) => p.filter === f) || { filter: f, command: cfg.shards.test.split('{filter}').join(f), smoke: false, map: [], names: [], whole: true });
  const fresh = useCache ? shardsFreshDue(root, engine, cfg) : '';
  const info = { n: list.length, kept: 0, keptOther: 0, ran: 0, complete, keep: cfg.shards.keep, ...(fresh ? { fresh } : {}) };
  const whole = keptFull(root, engine, { repo, sha, cfg, print });
  if (useCache && whole && !(fresh && whole.reads)) { info.kept = list.length; log(`[engine-rules] ${engine}: a kept full pass of ${short(sha)} answers every shard: not run again`); return { status: 'pass', why: 'a kept full pass of this tree', cached: true, allKept: true, mode, shards: info }; }
  if (fresh) log(`[engine-rules] ${engine}: rules.shards: this run reuses no green from another tree (${fresh})`);
  const todo = []; const keptHits = [];
  const keys = {};
  const whys = {};
  const ranBy = {};
  const rows = [];
  const memo = new Map();
  for (const p of list) {
    const key = shardKey(ctx, sha, p, print);
    const hit = useCache ? keptPart(root, engine, key, log) : null;
    if (hit && (provedNow(hit, cfg) || !(fresh && hit.tree !== tree))) {
      info.kept += 1; keptHits.push(hit);
      if (hit.tree !== tree) info.keptOther += 1;
      log(`[engine-rules] ${engine}: rules shard ${p.filter} pass kept for ${short(sha)} (${hit.tree !== tree ? 'a green of what it reads, from another tree' : 'this tree'}): not run again`);
      continue;
    }
    todo.push({ filter: p.filter, command: p.command });
    if (key) keys[p.filter] = key;
    // 3.00: why it runs again, said once per shard and kept on the result (rules show says the same for the target).
    if (useCache && !only) { const w = ranWhy(ctx, root, engine, { sha, tree, part: p, fresh, hit, memo, print }); whys[p.filter] = w.short; if (w.ps) rows.push({ part: p, ps: w.ps, owners: w.owners }); ranBy[w.by] = (ranBy[w.by] || 0) + 1; log(`[engine-rules] ${engine}: rules shard ${p.filter} ran again: ${w.text}`); }
  }
  log(`[engine-rules] ${engine}: ${list.length} shard(s) on ${short(sha)}: ${info.kept} kept${info.keptOther ? ` (${info.keptOther} from another tree)` : ''}, ${todo.length} to run${keptHits.length ? ` (${keptFromSay(keptHits, list.length)})` : ''}; ${complete ? 'with rules.shards.rest this is a full run' : only ? 'a narrowing step' : 'not a full run: rules.shards has no rest, so a test no shard filter matches does not run'}`);
  const wk = Object.keys(whys);
  if (wk.length) { info.ranBy = ranBy; info.why = Object.fromEntries(wk.slice(0, 50).map((f) => [f, whys[f]])); log(`[engine-rules] ${engine}: ${list.length} shards: ${info.kept} kept, ${todo.length} ran (${wk.slice(0, 3).map((f) => `${f}: ${whys[f]}`).join(', ')}${wk.length > 3 ? ', ...' : ''})`); }
  // 3.40 (w): says, never decides: a throw or a late answer leaves no field.
  try { const l = wk.length ? measure(ctx, rows, list.filter((p) => !p.whole).length) : null; if (l) { info.loose = l; log(`[engine-rules] ${engine}: ${l.shards} shard(s) ran again because of ${l.files} file(s) no shard owns (${l.dirs.map((d) => `${d.dir || '.'}/ ${d.n}`).join(', ')}): give them an owner (rules.focus.map) or leave them to the whole-tree shards (rules.shards.looseRestOnly) if no mapped shard's tests read them; npm run engine -- config-diff shows what a proposal would keep`); } } catch { /* no field */ }
  if (!only && !String(id).endsWith('-ahead')) aheadMissed(root, engine, keys, todo.length);
  // 3.00: later (the shards the check ahead runs for the same key) go last, so the others run beside it.
  if (later?.length) todo.sort((a, b) => Number(later.includes(a.filter)) - Number(later.includes(b.filter)));
  const sel = { mode, filter: complete ? '' : list.map((p) => p.filter).join(cfg.focus?.join || '|'), command: cfg.command, parts: todo, partKeys: keys, inNote: relNote(ctx.inputs), shards: true };
  const markFresh = () => { if (!only && cfg.shards.keep === 'reads' && !info.keptOther) writeCache(root, engine, (j) => { j.shardsFreshAt = new Date().toISOString(); }); };
  if (!todo.length) {
    const rec = { status: 'pass', why: `every shard has a kept green (${list.length})`, ms: 0, at: new Date().toISOString(), mode, ...(info.keptOther ? { reads: true } : {}) };
    if (useCache) keep(root, engine, rulesKey({ repo, sha, cfg, sel, print }), rec, false);
    markFresh();
    return { ...rec, cached: true, allKept: true, shards: info };
  }
  // A whole answer kept for this tree that leans on another tree's greens is not asked when the backstop is due.
  const r = run({ engine, repo, sha, cfg, from, extraFrom, sel, root, id, env, log, useCache: useCache && !fresh, admit });
  info.ran = (r.groups || []).filter((gr) => !gr.lent).length;
  if (r.status === 'pass' && !r.cached) {
    if (info.keptOther) writeCache(root, engine, (j) => { const k = rulesKey({ repo, sha, cfg, sel, print }); if (j.trees[k]) j.trees[k].reads = true; });
    markFresh();
  }
  return { ...r, mode: r.mode || mode, shards: info };
}

/** 2.95: each shard at a commit, for rules-plan and rules show: [{ filter, kept ('this tree', 'another tree' or ''), why? (3.00: not kept), peakGb?, seconds? }]. */
function shardsState(root, engine, { repo, cfg, sha, src = [] }) {
  const tree = out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{tree}`));
  const sys = cfg.focus?.auto ? autoSystems({ repo, shas: [sha], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
  const ctx = partContext({ repo, cfg, names: sys?.names || [], src });
  const print = inputsPrint(cfg, src);
  const fresh = shardsFreshDue(root, engine, cfg);
  const whole = keptFull(root, engine, { repo, sha, cfg, print });
  const stats = partStats(root, engine);
  const shards = shardList(ctx, sha) || [];
  const mem = partMemory(root, engine, shards.map((p) => p.filter));
  const memo = new Map();
  return shards.map((p, i) => {
    const hit = whole && !(fresh && whole.reads) ? { tree } : keptPart(root, engine, shardKey(ctx, sha, p, print));
    const kept = hit && !(fresh && hit.tree !== tree) ? (hit.tree === tree ? 'this tree' : 'another tree') : '';
    const st = stats[p.filter] || {};
    const why = kept ? '' : ranWhy(ctx, root, engine, { sha, tree, part: p, fresh, hit, memo, print }).text;
    return { filter: p.filter, kept, ...(why ? { why } : {}), ...(mem.list[i].measured ? { peakGb: mem.list[i].gb } : {}), ...(st.seconds ? { seconds: st.seconds } : {}) };
  });
}

/** 3.00: each shard's key at a commit ({ <filter>: key }), as shardsRun keys them; null without rules.shards. */
export function shardKeysAt({ repo, sha, cfg, from = [], extraFrom = [] }) {
  if (!cfg?.shards || !sha) return null;
  const src = [...from, ...extraFrom];
  const sys = cfg.focus?.auto ? autoSystems({ repo, shas: [sha], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
  const ctx = partContext({ repo, cfg, names: sys?.names || [], src });
  const print = inputsPrint(cfg, src);
  const list = shardList(ctx, sha);
  return list ? Object.fromEntries(list.map((p) => [p.filter, shardKey(ctx, sha, p, print)])) : null;
}

/**
 * 3.40 (r): what a change to engines.<x> does to test selection, read-only (no cache write, no engine command): for the
 * target's tip, the rules shards kept and to run (and the minutes their last recorded runs took) under the engine config
 * `before` and `after`, and (with play.focus) the Play Mode selection for the last landing's paths. Never throws:
 * { notComputed } on an error or past limitMs. { rules, play, zero (kept more than 0 before, 0 after), line }.
 */
export function selectionReport(root, engine, { before = {}, after = {}, env = process.env, limitMs = 60000 } = {}) {
  const t0 = Date.now();
  const left = () => { if (Date.now() - t0 > limitMs) throw new Error(`it took over ${Math.round(limitMs / 1000)} s`); };
  try {
    const dir = (d) => (typeof d === 'string' && d.trim() ? path.resolve(root, d) : null);
    const track = unityTrack(engine);
    const repo = [before.gateWorktree, track?.folder, before.cwd].map(dir).find((d) => d && fs.existsSync(d) && git(d, 'rev-parse', '--git-dir').status === 0);
    if (!repo) throw new Error(`the ${engine} repo was not found (gateWorktree, the track's folder or cwd)`);
    const target = before.target;
    const tip = target ? out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${target}^{commit}`)) : '';
    if (!tip) throw new Error(`the ${engine} repo has no target branch${target ? ` ${target}` : ''}`);
    const from = [...new Set([track?.folder, before.gateWorktree, before.cwd].map(dir).filter(Boolean).concat(repo))];
    const tree = out(git(repo, 'rev-parse', `${tip}^{tree}`));
    const side = (ec) => {
      const cfg = rulesConfig(engine, { root, env, repo, ref: target, engineCfg: ec });
      if (!cfg?.shards) return null;
      const sys = cfg.focus?.auto ? autoSystems({ repo, shas: [tip], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
      const ctx = partContext({ repo, cfg, names: sys?.names || [], src: from });
      const print = inputsPrint(cfg, from);
      const list = shardList(ctx, tip);
      if (!list) throw new Error('the files of the target could not be read');
      const fresh = shardsFreshDue(root, engine, cfg);
      const whole = keptFull(root, engine, { repo, sha: tip, cfg, print });
      const all = Boolean(whole && !(fresh && whole.reads));
      const stats = partStats(root, engine);
      let kept = 0; let secs = 0; let unknown = false;
      for (const p of list) {
        left();
        const hit = all ? { tree } : keptPart(root, engine, shardKey(ctx, tip, p, print));
        if (hit && !(fresh && hit.tree !== tree)) { kept += 1; continue; }
        if (stats[p.filter]?.seconds > 0) secs += stats[p.filter].seconds; else unknown = true;
      }
      return { shards: list.length, kept, run: list.length - kept, minutes: unknown ? null : Math.round(secs / 6) / 10 };
    };
    const a = side(before); const b = side(after);
    const rules = a || b ? { before: a, after: b } : null;
    let play = null;
    if (before.play?.focus || after.play?.focus) {
      const last = readJson(path.join(root, '.studio', 'train', engineFiles(engine).last), null);
      const changed = last?.landed?.length ? changedPaths(repo, `${tip}^`, tip) : null;
      play = changed ? { source: `the last landing (${last.landed.slice(0, 3).join(', ')}) at ${short(tip)}: ${changed.length} path(s)`, ...Object.fromEntries([['before', before], ['after', after]].map(([k, c]) => { const x = playSelection({ changed, cfg: c }); return [k, { mode: x.mode, filters: x.filter ? x.filter.split(playFocusConfig(c)?.join || ';').length : 0 }]; })) } : { why: last?.landed?.length ? 'the last landing has no parent to compare with' : 'no landing is on record (.studio/train)' };
    }
    const zero = Boolean(a && b && a.kept > 0 && b.kept === 0);
    const extra = a && b && a.minutes !== null && b.minutes !== null && b.minutes > a.minutes ? `, about ${Math.round(b.minutes - a.minutes)} minutes more` : '';
    const line = [rules ? (a && b ? `rules: ${a.kept} of ${a.shards} kept now, ${b.kept} of ${b.shards} after this change${extra}` : 'rules: shards are on one side only') : '', play?.before ? `play: ${play.before.mode} (${play.before.filters} filter(s)) now, ${play.after.mode} (${play.after.filters}) after` : ''].filter(Boolean).join('; ') || 'no change to the rules shards or the play focus';
    return { rules, play, zero, line };
  } catch (e) { return { notComputed: String(e.message || e).slice(0, 200), line: `selection not computed: ${String(e.message || e).slice(0, 200)}` }; }
}

/** A part's kept green at a key, or null. */
export function keptPart(root, engine, key, log = null) {
  const hit = key ? readCache(root, engine).parts?.[key] : null;
  const stale = hit ? staleGreen(root, engine, hit) : '';
  if (stale && log) log(`[engine-rules] ${engine}: rules part ${hit.filter || key}: ${stale}`);
  return hit && hit.status === 'pass' && !stale ? hit : null;
}
/** The last measured seconds of each part filter: { <filter>: { seconds, at, runs (3.00: the last 5) } }. */
export const partStats = (root, engine) => readCache(root, engine).partStats || {};
/** 3.00: a part's usual seconds, the median of its recorded runs, or null (none on record). */
export function usualSeconds(root, engine, filter) {
  const st = partStats(root, engine)[filter];
  const xs = (st?.runs || (st?.seconds ? [st.seconds] : [])).filter((x) => x > 0).sort((a, b) => a - b);
  return xs.length ? xs[xs.length >> 1] : null;
}

/** Keep parts' greens (bounded) and their measurements. list: [{ key, filter, seconds, tree? }]. 2.95: tree, the tree it ran on. */
function keepParts(root, engine, list, meta = null) {
  if (!list.length) return;
  writeCache(root, engine, (j) => {
    // 3.00: a list of times only (a whole run) adds no parts table.
    if (list.some((x) => x.key)) j.parts = j.parts && typeof j.parts === 'object' ? j.parts : {};
    j.partStats = j.partStats && typeof j.partStats === 'object' ? j.partStats : {};
    const at = new Date().toISOString();
    for (const x of list) {
      if (x.key) { delete j.parts[x.key]; j.parts[x.key] = { status: 'pass', at, filter: x.filter, ...(meta?.train ? { train: meta.train } : {}), ...(meta?.excluded?.length ? { excluded: meta.excluded } : {}), ...(Number.isFinite(x.seconds) ? { seconds: x.seconds } : {}), ...(x.tree ? { tree: x.tree } : {}), ...(x.key && meta ? partNote(meta.cfg, x.filter, meta.print, meta.rels) : {}) }; }
      if (Number.isFinite(x.seconds)) { const was = j.partStats[x.filter]; delete j.partStats[x.filter]; j.partStats[x.filter] = { seconds: x.seconds, at, runs: [...(was?.runs || (was?.seconds ? [was.seconds] : [])), x.seconds].slice(-5) }; }
    }
    const keys = Object.keys(j.parts || {});
    for (const k of keys.slice(0, Math.max(0, keys.length - PART_KEEP))) delete j.parts[k];
    const fk = Object.keys(j.partStats);
    for (const k of fk.slice(0, Math.max(0, fk.length - 300))) delete j.partStats[k];
  });
}

/**
 * 2.91: an id of tree object `id` without the repo paths in `drop` (relative to it): one `git ls-tree` per tree on the way
 * down each dropped path, never the whole tree. The id itself when nothing in it is dropped; null when nothing is left
 * (a folder that held only dropped paths is no folder, as git sees it).
 */
function treeWithout(repo, id, drop) {
  if (!drop.length) return id;
  if (drop.includes('')) return null;
  const ls = out(git(repo, 'ls-tree', '-z', id)).split('\0').filter(Boolean);
  const lines = [];
  for (const l of ls) {
    const [meta, name] = [l.slice(0, l.indexOf('\t')), l.slice(l.indexOf('\t') + 1)];
    if (drop.includes(name)) continue;
    const below = drop.filter((d) => d.startsWith(`${name}/`)).map((d) => d.slice(name.length + 1));
    const [mode, type, oid] = meta.split(' ');
    const kept = below.length && type === 'tree' ? treeWithout(repo, oid, below) : oid;
    if (kept) lines.push(`${mode} ${type} ${kept}\t${name}`);
  }
  return lines.length ? `less:${sha1(lines.join('\n'))}` : null;
}

/** The key a result is kept under: tree (or rules.paths ids; 2.91: less rules.ignore), command, inputs, selection. */
export function rulesKey({ repo, sha, cfg, sel = null, print = '' }) {
  const s = sel || { mode: 'full', filter: '', command: cfg.command };
  const ign = cfg.ignore || [];
  let base;
  const at = (p) => out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}:${p}`));
  // An ignored path inside a rules.paths entry is left out of that entry's id; one that holds the entry drops it.
  const less = (p, id) => { if (!id || !ign.length) return id; const d = ign.filter((x) => x === p || x.startsWith(`${p}/`) || p.startsWith(`${x}/`)).map((x) => (x === p || p.startsWith(`${x}/`) ? '' : x.slice(p.length + 1))); return d.length ? treeWithout(repo, id, d) || 'dropped' : id; };
  if (cfg.paths?.length) base = `paths:${sha1(cfg.paths.map((p) => `${p}\0${less(p, at(p)) || 'none'}`).join('\n'))}`;
  else if (ign.length) { const t = out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{tree}`)); base = t ? treeWithout(repo, t, ign) || 'less:empty' : ''; }
  else base = out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{tree}`));
  return `${base}|${cmdKey({ ...cfg, command: s.command })}${print ? `|${print}` : ''}${s.mode === 'focus' ? `|focus:${sha1(s.filter)}` : ''}${s.mode === 'shards' ? `|shards:${sha1(s.filter)}` : ''}${s.mode === 'names' ? `|names:${sha1(s.filter)}` : ''}`;
}

/** 2.93: the kept full pass of a commit's tree, or null. A full pass answers a narrower question too (every subset passed). */
export function keptFull(root, engine, { repo, sha, cfg, print = '' }) {
  const hit = readCache(root, engine).trees[rulesKey({ repo, sha, cfg, print })];
  return hit?.status === 'pass' ? hit : null;
}

/**
 * 2.93: what a landing tells the rules check. A pass of rules.landGate (the land run's own gate of the rules tests, read
 * from its STUDIO_LAND_RESULT) is kept as a full pass of the landed tree. Without one, a full pass of the checked batch
 * head counts when the target landed with the same rules key. Either writes lastFullAt. Returns 'gate', 'head' or ''.
 */
export function rulesLanded({ root, engine = 'unity', repo, cfg, tip, head = null, mode = null, stages = [], from = [] } = {}) {
  if (!cfg || !tip) return '';
  const at = new Date().toISOString();
  const g = cfg.landGate ? (Array.isArray(stages) ? stages : []).find((x) => x?.name === cfg.landGate) : null;
  if (g && /^(pass|passed|ok)$/i.test(String(g.status || ''))) {
    keep(root, engine, rulesKey({ repo, sha: tip, cfg, print: inputsPrint(cfg, from) }), { status: 'pass', why: `the land run's ${cfg.landGate} gate passed on ${short(tip)}`, at, mode: 'full', land: true }, false);
    writeCache(root, engine, (j) => { j.lastFullAt = at; delete j.fullRed; });
    return 'gate';
  }
  if (!head || mode !== 'full' || rulesKey({ repo, sha: head, cfg }) !== rulesKey({ repo, sha: tip, cfg })) return '';
  writeCache(root, engine, (j) => { j.lastFullAt = at; });
  return 'head';
}

/** 2.90: the ceiling of a timeout that follows the suite, in minutes. */
const TIMEOUT_CAP = 120;
const min2 = (x) => Math.round(x * 100) / 100;
/**
 * 2.90: the timeout of a run of this mode: { min, why, set }. The studio's value as it is; else the larger of the default,
 * 1.5 times the longest passing run of the mode on record, and the raise a timeout left (doubled), at most 120.
 */
export function rulesTimeout(root, engine, cfg = {}, mode = 'full') {
  if (cfg.timeoutSet) return { min: cfg.timeoutMin, set: true, why: `${cfg.timeoutFrom}, the studio's` };
  const j = readCache(root, engine);
  const cap = Math.max(cfg.timeoutMin, TIMEOUT_CAP);
  let min = cfg.timeoutMin; let why = `the default ${cfg.timeoutMin} min`;
  const longest = Math.max(0, ...(j.runs || []).filter((r) => r.status === 'pass' && (r.mode || 'full') === mode && r.ms > 0).map((r) => r.ms)) / 60000;
  if (longest > 0 && min2(Math.min(cap, longest * 1.5)) > min) { min = min2(Math.min(cap, longest * 1.5)); why = `1.5 x the longest passing ${mode} run on record (${min2(longest)} min)`; }
  const rz = j.raise?.[mode];
  if (rz && Number(rz.min) > min) { min = Math.min(cap, Number(rz.min)); why = `doubled: a ${mode} run timed out on ${rz.where || 'the target'} after ${rz.from} min (${String(rz.at || '').slice(0, 16)})`; }
  return { min, set: false, why };
}
/** 2.90: trains in a row whose rules check judged no lane because of the target: { n, minutes, why, fix, since } or null. */
export function rulesNoJudge(root, engine) { const x = readCache(root, engine).noJudge; return x && x.n > 0 ? x : null; }

/**
 * 2.91: the full run rules.focus.fullEveryHours owes, run on the target alone (fullRulesRun), never as a batch's check.
 * { why, overdue, hours, maxHours, blocked } ('' why: not owed now). Overdue past rules.focus.fullEveryMaxHours. blocked:
 * the last owed run was red or timed out on this target's rules key: it is not run again until the target moves under what
 * the tests read, fullEveryHours pass, or (a timeout) the timeout grew. 2.96: a kept full pass of the tip's tree: not owed.
 */
export function fullRulesOwed(root, engine, cfg, { repo = null, tip = null, now = Date.now(), from = null } = {}) {
  const no = { why: '', overdue: false, hours: null, maxHours: null, blocked: null };
  const h = cfg?.focus?.fullEveryHours;
  if (!(h > 0)) return no;
  const maxHours = cfg.focus.fullEveryMaxHours || 2 * h;
  if (repo && tip && from) { try { const k = keptFull(root, engine, { repo, sha: tip, cfg, print: inputsPrint(cfg, from) }); if (k && !k.reads) return { ...no, hours: h, maxHours, kept: k }; } catch { /* asked as before */ } }
  const j = readCache(root, engine);
  const at = Date.parse(j.lastFullAt || '');
  const age = Number.isFinite(at) ? now - at : Infinity;
  if (age < h * 3600000) return { ...no, hours: h, maxHours };
  const overdue = age >= maxHours * 3600000;
  const why = !Number.isFinite(at) ? 'no full pass is recorded yet' : overdue ? `the last full pass is older than ${maxHours} h (rules.focus.fullEveryMaxHours): overdue` : `the last full pass is older than ${h} h (rules.focus.fullEveryHours)`;
  const fr = j.fullRed;
  if (fr && repo && tip && now - Date.parse(fr.at || '') < h * 3600000 && !(fr.timeoutMin && rulesTimeout(root, engine, cfg, 'full').min > fr.timeoutMin)) {
    let key = null;
    try { key = rulesKey({ repo, sha: tip, cfg }); } catch { /* not blocked */ }
    if (key && key === fr.key) return { ...no, hours: h, maxHours, blocked: { ...fr, owed: why } };
  }
  return { why, overdue, hours: h, maxHours, blocked: null };
}

/**
 * 2.91: the owed full rules run on the target alone (the full command; a kept result of the same key counts). A pass writes
 * lastFullAt. A red or a timeout judges no lane: it is kept as fullRed (this target's key, fullRulesOwed) for train status
 * and the Line Producer; a timeout nobody set doubles the next one, as the 2.90 calibration does. Returns runRulesAt's result.
 * 2.95: with rules.shards it runs as shards; green without rules.shards.rest it is not the full run (notFull): still owed.
 */
export function fullRulesRun({ engine = 'unity', repo, tip, cfg, from = [], root = mainRoot(), id = 'rules', env = process.env, log = () => {}, run = runRulesAt } = {}) {
  const r = cfg.shards ? shardsRun({ engine, repo, sha: tip, cfg, from, root, id: `${id}-full`, env, log, run }) : run({ engine, repo, sha: tip, cfg, from, sel: { mode: 'full', filter: '', command: cfg.command }, root, id: `${id}-full`, env, log, useCache: true });
  if (r.status === 'pass' && r.mode === 'shards') return { ...r, notFull: true };
  if (r.status === 'pass') { writeCache(root, engine, (j) => { j.lastFullAt = new Date().toISOString(); delete j.fullRed; }); targetRedSeen(root, engine, { source: 'the full rules run', green: true, all: true, count: false, days: engineTarget(engine, { root })?.cfg?.knownRedDays }); return r; }
  if (r.notJudged) return r; // 2.98: a build fault twice: no answer, nothing kept; still owed.
  const tmo = Boolean(r.timedOut);
  if (tmo && !r.notRun && !r.timeoutSet) writeCache(root, engine, (j) => { j.raise = { ...(j.raise || {}), full: { min: Math.min(Math.max(cfg.timeoutMin, TIMEOUT_CAP), min2(r.timeoutMin * 2)), from: r.timeoutMin, at: new Date().toISOString() } }; });
  let key = null;
  try { key = rulesKey({ repo, sha: tip, cfg }); } catch { /* kept without a key: not blocked */ }
  writeCache(root, engine, (j) => { j.fullRed = { key, tip, status: r.status, why: String(r.why || '').slice(0, 200), failures: (r.failures || []).slice(0, 10), at: new Date().toISOString(), timeoutMin: tmo ? r.timeoutMin || null : null }; });
  if (r.status === 'red' && !tmo) targetRedTask(root, { engine, target: engineTarget(engine, { root })?.cfg?.target, source: 'full-rules', tests: r.failures, why: r.why, train: id });
  return r;
}

/** 2.91: the owed full rules run's red or timeout on the target, kept by fullRulesRun: { tip, status, why, failures, at } or null. */
export function rulesFullRed(root, engine) { const x = readCache(root, engine).fullRed; return x && x.at ? x : null; }

/**
 * 2.93: a rules run started outside a train (the CLI, the done-time check) takes a machine:heavy slot as a verify does, so
 * the Line Producer's hold for a queued engine land (line.engine_hold) and a running land keep it from starting. fn's
 * value, or { status: 'error', notRun, why } when no slot came within STUDIO_HEAVY_WAIT_MIN.
 */
export function outsideTrain(root, engine, fn, { env = process.env, log = () => {}, label = 'rules check' } = {}) {
  const qh = quietHolding(root);
  if (qh) log(`[engine-rules] ${engine}: the ${label} waits: ${qh.why || 'a quiet hold on the machine'} (a rules run outside the train starts after it, as a verify does)`);
  let lk;
  try { lk = acquireHeavy(root, `${engine} ${label}`, { env, log, kind: 'heavy' }); } catch (e) {
    if (e?.code === 'HEAVY_BUSY') return { status: 'error', notRun: true, why: `not run: ${String(e.message).replace(/^\[heavy\]\s*/, '')}` };
    throw e;
  }
  try { return fn(); } finally { lk.release(); }
}

/** 2.96: output that says a filtered run ran no test (dotnet test, NUnit, a plain count of 0). */
const NO_TESTS = /No test matches the given testcase filter|No test is available in|Total tests: 0\b|Test Count: 0\b|\b0 tests? (?:ran|run|passed)\b/i;
/**
 * 2.96: a red's lines that a blame "names" regex reads (at most 40), kept with the red so its words can name lanes later.
 * 2.97: also the lines that say what failed (FAIL, error, differs, expected), the words a rules.first red is read by.
 */
const FAIL_SAID = /\b(?:fail\w*|error\w*|differs?|expected|assert\w*|mismatch\w*)\b/i;
const saidOf = (cfg, text) => {
  const res = (cfg?.blame || []).filter((b) => b.names).map((b) => new RegExp(b.names.source));
  const all = String(text || '').split('\n');
  const lines = [...new Set([...all.filter((l) => res.some((re) => re.test(l))), ...all.filter((l) => FAIL_SAID.test(l))])].slice(0, 40);
  return lines.length ? { said: lines.map((l) => l.slice(0, 300)) } : {};
};

/** 2.98: the file in a checkout's own git folder that says it is built: "<tree> <build command's hash>". */
function builtMark(dir) {
  const dot = path.join(dir, '.git');
  try {
    if (fs.statSync(dot).isDirectory()) return path.join(dot, 'studio-rules-built');
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
    return m ? path.join(path.resolve(dir, m[1].trim()), 'studio-rules-built') : null;
  } catch { return null; }
}
/**
 * 2.98: rules.build, once per checkout: { status: 'pass' } (also when the mark says this tree is built), { status: 'red',
 * build: true, why, lines, files, tail } (a compile red: the compiler's lines, as the compile search reads them),
 * { status: 'error', why } or { notJudged }. runJudged: runRulesAt's runner (a build fault runs once more).
 */
function buildOnce({ cfg, dir, sha, runJudged, log, engine, root }) {
  const mark = builtMark(dir);
  const tree = out(git(dir, 'rev-parse', 'HEAD^{tree}'));
  const want = `${tree} ${sha1(cfg.build.command)}`;
  let had = ''; try { had = mark ? fs.readFileSync(mark, 'utf8').trim() : ''; } catch { /* not built */ }
  if (tree && had === want) { log(`[engine-rules] ${engine}: this checkout is built at ${short(tree)} (rules.build): not built again`); return { status: 'pass', why: 'built' }; }
  log(`[engine-rules] ${engine}: ${cfg.build.command} on ${short(sha)}: the build, once for this checkout (rules.build); the tests after it do not build`);
  const { r, text, notJudged } = runJudged(cfg.build.command, 'the build', () => runSample(root, engine, 'compile', { label: `${engine} rules build` }));
  if (notJudged) return { notJudged };
  if (r.error) return { status: 'error', why: r.error.code === 'ETIMEDOUT' ? `the build timed out after ${cfg.timeoutMin} min (rules.build)` : `the build could not run: ${r.error.code || r.error.message}` };
  if (r.status === 0) { try { if (mark && tree) fs.writeFileSync(mark, `${want}\n`); } catch { /* built again next time */ } return { status: 'pass', why: 'built' }; }
  const d = slash(dir);
  return { status: 'red', build: true, why: `the build failed (exit ${r.status ?? r.signal ?? '?'}, rules.build: ${cfg.build.command})`, lines: compilerLines(text, dir), files: compileErrorFiles(text).map((f) => (f.startsWith(`${d}/`) ? f.slice(d.length + 1) : f)), tail: text.split('\n').slice(-8).join('\n') };
}

/**
 * Run the rules check on one commit in a throwaway checkout (never the land script's worktree or a lane).
 * { status: 'pass' | 'red' | 'error', why, ms, failures?, tail?, cached?, mode }; 'error' (could not run, or timed out)
 * blames nobody. from / extraFrom: input source folders; sel: default the full command. 2.95: admit({ filter }) before each
 * test command (true, or why it may not start: the run stops there, its greens kept).
 */
export function runRulesAt({ engine = 'unity', repo, sha, cfg, from = [], extraFrom = [], sel = null, root = mainRoot(), id = 'rules', env = process.env, log = () => {}, useCache = true, freeGb = null, admit = null } = {}) {
  const tree = out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{tree}`));
  if (!tree) return { status: 'error', why: `${short(sha)} is not a commit of the ${engine} repo`, ms: 0 };
  const src = [...from, ...extraFrom];
  const s = sel || { mode: 'full', filter: '', command: cfg.command };
  const print = inputsPrint(cfg, src);
  const key = rulesKey({ repo, sha, cfg, sel: s, print });
  // 2.90: this run's timeout (rulesTimeout), said in the log; a tree that timed out with no smaller timeout is not run again.
  // 2.95: shards without rules.shards.rest run what a full run runs: they get its time limit.
  const cfg0 = cfg; const tmo0 = rulesTimeout(root, engine, cfg, s.mode === 'shards' ? 'full' : s.mode);
  const tmo = runLimit(tmo0, { root, engine, cfg, env, log, train: id, parts: s.parts, usual: (f) => usualSeconds(root, engine, f) });
  cfg = { ...cfg, timeoutMin: tmo.min };
  // 3.20: rules.quarantineFilter leaves the quarantined tests out of every command; a green says which it left out.
  const qx = cfg.quarantineFilter ? namesInForce(root, engine, env) : [];
  if (useCache) {
    const hit0 = readCache(root, engine).trees[key] || (s.mode !== 'full' ? keptFull(root, engine, { repo, sha, cfg: cfg0, print }) : null);
    const stale = hit0?.status === 'pass' ? staleGreen(root, engine, hit0) : '';
    if (stale) log(`[engine-rules] ${engine}: ${short(sha)}: ${stale}`);
    const hit = stale ? null : hit0;
    // 2.86: a kept whole pass of these parts is each part's green too.
    if (hit?.status === 'pass' && s.partKeys) keepParts(root, engine, Object.entries(s.partKeys).map(([filter, k]) => ({ key: k, filter, tree })), { cfg: cfg0, print, rels: s.inNote, excluded: hit.excluded, train: id });
    if (hit && ['pass', 'red'].includes(hit.status)) return { ...hit, cached: true };
  }
  const was = useCache ? readCache(root, engine).timedOut?.[key] : null;
  if (timedOutActive(was, tmo, cfg.timedOutTtlMin ?? 60)) return { status: 'error', timedOut: true, notRun: true, timeoutMin: tmo.min, timeoutSet: tmo.set, mode: s.mode, ms: 0, why: `not run again: this tree timed out after ${was.min} min (${String(was.at || '').slice(0, 16)}) and the timeout is still ${tmo.min} min (${tmo.why})` };
  const dir = path.join(root, '.studio', 'tmp', `rules-${safe(id)}-${short(sha)}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  removeCheckout(repo, dir);
  const co = rulesCheckout({ repo, sha, dir, cfg, env, log, engine });
  if (!co.ok) return { status: 'error', why: `could not check ${short(sha)} out for the rules check: ${co.why}`, ms: 0 };
  const t0 = Date.now();
  const r9 = (() => { try {
    const missing = copyInputs(cfg, src, dir);
    if (missing.length) log(`[engine-rules] ${engine}: input(s) not found in the engine's folder: ${missing.join(', ')} (engines.${engine}.rules.inputs)`);
    const runEnv = { ...env, ...(cfg.env || {}), STUDIO_ENGINE: engine, STUDIO_RULES_COMMIT: sha, STUDIO_RULES_DIR: dir, STUDIO_ENGINE_REPO: repo, STUDIO_RULES_MODE: s.shards ? 'shard' : s.mode };
    const stopped = (why, extra = {}) => ({ status: 'error', stopped: true, why: `stopped before ${why}`, ms: Date.now() - t0, mode: s.mode, ...extra });
    const deadline = t0 + cfg.timeoutMin * 60000;
    // 2.98: a build fault (rules.infra) is not a test result: the command runs once more, alone; twice ends "not judged".
    const runJudged = (command, label, smpOf = () => null, shard = '') => {
      for (let a = 0; ; a += 1) {
        let smp = null;
        // 3.10 (k): a hung run is ended and run once more; hung again, it is not judged (harness/hang.mjs).
        const r = runCompiled(command, runEnv, { workDir: dir, log }, (cmd, cenv) => retryHung(() => runLimitedSync(cmd, { sample: (smp = smpOf()), cwd: dir, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeoutMs: wholeMs(deadline - Date.now()), env: cenv }), { root, engine, step: `rules ${label}`, shard, train: id, log }));
        const text = `${r.stdout || ''}${r.stderr || ''}`.replace(/\r\n?/g, '\n').trimEnd();
        if (r.hungOut) return { r, text, smp, notJudged: r.hungOut };
        if (r.cancelled || cancelledEnv(runEnv)) return { r, text, smp, notJudged: 'the train was cancelled' };
        const j = r.error ? null : judged(r.status, text, cfg.infra);
        if (j?.status !== 'infra') return { r, text, smp };
        if (a) return { r, text, smp, ...(!j.cat || j.kind === 'build-fault' ? { notJudged: j.line } : {}) }; // a crash twice: a red
        log(`[engine-rules] ${engine}: ${label} met a build fault, not a test result (${j.line}): it runs once more, alone`);
      }
    };
    const notJudged = (line, extra = {}) => ({ status: 'error', notJudged: line, why: `not judged: ${line}`, ms: Date.now() - t0, mode: s.mode, ...extra });
    // 2.98: rules.build once for this checkout (a mark in its git folder says it is built at this tree); every test after it does not build.
    let tc = (c) => c;
    if (cfg.build) {
      const b = buildOnce({ cfg, dir, sha, runJudged, log, engine, root });
      if (b.notJudged) return notJudged(b.notJudged);
      if (b.status !== 'pass' || s.mode === 'build') return { ...b, ms: Date.now() - t0, mode: s.mode };
      tc = (c) => afterBuild(cfg.build, c);
    }
    const tcB = tc;
    tc = (c, f = '') => withQuarantine(partCommand(tcB(c), f, cfg.timesFile), f, cfg.quarantineFilter, qx);
    if (qx.length) log(`[engine-rules] ${engine}: ${qx.length} quarantined test(s) left out of the rules check (rules.quarantineFilter): ${qx.slice(0, 3).join(', ')}`);
    // rules.focus.split: one command per group. 2.85: how many run at once is decided by free RAM (harness/rules-parts.mjs): at least
    // one, more only while free RAM - the floor holds another splitGb, never over rules.focus.splitMax (unset: sized to the machine).
    // Red on the first red (its output kept). The time limit covers the whole.
    // 2.95: rules.shards runs here too, one shard or more (s.shards); each part needs its own recent sampled peak.
    if (Array.isArray(s.parts) && (s.parts.length > 1 || (s.shards && s.parts.length))) {
      const plan = splitPlan(cfg.focus || {}, { env, memory: partMemory(root, engine, s.parts.map((p) => p.filter)) });
      const parts = s.parts.map((p, k) => ({ ...p, command: tc(p.command, p.filter), usual: usualSeconds(root, engine, p.filter), ...(plan.parts ? { gb: plan.parts[k].gb } : {}) }));
      const what = s.shards ? 'shard' : 'focus, group';
      const timedOut = (n, filter) => `the rules check timed out after ${cfg.timeoutMin} min (${tmo.why}), ${filter ? `in group ${filter}` : `split: ${n} of ${s.parts.length} group(s) done`}`;
      // 2.86: each green part is kept under its own key (s.partKeys), also when a later part is red; 2.95: with the tree it ran on.
      // 3.00: a red part's seconds are recorded too (its usual time, for the slow alarm).
      const keepGreens = (groups) => {
        const list = groups.filter((gr) => ['pass', 'red'].includes(gr.status) && !gr.lent).map((gr) => ({ key: gr.status === 'pass' ? s.partKeys?.[gr.filter] : null, filter: gr.filter, seconds: gr.seconds, tree }));
        if (list.length) keepParts(root, engine, list, { cfg: cfg0, print, rels: s.inNote, excluded: qx, train: id });
      };
      const finish = (groups, texts, splitAtOnce) => {
        const ms = Date.now() - t0;
        keepGreens(groups);
        const redAt = groups.findIndex((gr) => gr.status === 'red');
        if (redAt >= 0) {
          const part = s.parts.find((x) => x.filter === groups[redAt].filter) || s.parts[redAt];
          const text = texts[redAt] || '';
          const rec = { status: 'red', why: `the rules check failed (exit ${groups[redAt].code ?? '?'}, ${what} ${part.filter})`, ms, at: new Date().toISOString(), mode: s.mode, groups: groups.map(({ code, ...gr }) => gr), splitAtOnce, part: { filter: part.filter, command: part.command }, failures: failingTests(text).slice(0, 40), timeouts: engineTimeouts(text, failingTests(text), timeoutPatternsOf(cfg)), tail: text.split('\n').slice(-12).join('\n'), ...saidOf(cfg, text) };
          keep(root, engine, key, rec);
          return rec;
        }
        const rec = { status: 'pass', why: `the rules check passed (${Math.round(ms / 1000)} s, ${s.shards ? `${groups.length} shard(s)` : `focus, ${groups.length} groups`}${splitAtOnce > 1 ? `, up to ${splitAtOnce} at once` : ''})`, ms, at: new Date().toISOString(), mode: s.mode, groups: groups.map(({ code, ...gr }) => gr), splitAtOnce };
        keep(root, engine, key, rec);
        return rec;
      };
      let ran = null;
      // admit decides before every start, so its runs go one at a time.
      if (plan.max > 1 && !admit) {
        const job = { parts, root, engine, train: id, ...(Number(cfg.focus?.splitGb) > 0 ? { handGb: Number(cfg.focus.splitGb) } : {}), cwd: dir, env: runEnv, timeoutMs: wholeMs(deadline - Date.now()), infra: cfg.infra || [], max: plan.max, gb: plan.gb, floorGb: plan.floorGb, ...(typeof freeGb === 'function' && Number.isFinite(Number(freeGb())) ? { freeGb: Number(freeGb()) } : {}) };
        log(`[engine-rules] ${engine}: split of ${s.parts.length} part(s) on ${short(sha)}: ${plan.why}; longest first, by each part's usual time`);
        const w = partsJob(job); // 3.51 (f7): each part's end line, live
        ran = finishRun(w.ran, job, { cfg: cfg0, wholeMin: cfg.timeoutMin, engine, log, keep: keepGreens }); // parts out of time run once more
        if (ran) recordTimes(root, engine, { dir, train: id, command: parts.map((x) => x.filter).join('+'), since: t0 });
        if (!ran) log(`[engine-rules] ${engine}: the parallel runner gave no result (${lastLine(w) || `exit ${w.status}`}); the parts run in sequence`);
        else {
          for (const d of ran.decisions || []) log(`[engine-rules] ${engine}: ${d}`);
          const rs = ran.results.map((r) => r).filter(Boolean);
          const groups = rs.map((r) => ({ filter: r.filter, seconds: r.seconds, status: r.status === 'error' ? 'error' : r.status, code: r.code, ...(r.measured ? { measured: r.measured } : {}) }));
          const bad = redBeforeTimeout(rs, log, engine) ? null : rs.find((r) => r.status === 'error');
          if (bad && (s.shards || bad.timedOut)) keepGreens(groups);
          if (bad?.notJudged) return notJudged(bad.notJudged, { groups: groups.map(({ code, ...gr }) => gr), splitAtOnce: ran.atOnce });
          if (bad) return { status: 'error', why: bad.timedOut ? `${timedOut(rs.filter((r) => r.status === 'pass').length, bad.filter)}${ran.finishNote || ''}` : `the rules check could not run: ${bad.errorCode || bad.why || '?'}`, ms: Date.now() - t0, mode: s.mode, groups: groups.map(({ code, ...gr }) => gr), splitAtOnce: ran.atOnce, ...(ran.finish ? { finish: ran.finish } : {}) };
          return finish(groups, rs.map((r) => String(r.text || '').replace(/\r\n?/g, '\n').trimEnd()), ran.atOnce);
        }
      }
      // One at a time (splitMax 1 or unset, the 2.84 way).
      log(`[engine-rules] ${engine}: split of ${s.parts.length} part(s) on ${short(sha)}: one at a time (${admit ? 'each start waits for its memory' : plan.max > 1 ? 'the parallel runner failed' : 'rules.focus.splitMax is 1, or the machine allows one'})`);
      const groups = []; const texts = [];
      for (const part of parts) {
        const left = cfg.timeoutMin * 60000 - (Date.now() - t0); if (left <= 0) keepGreens(groups);
        if (left <= 0) return { status: 'error', why: timedOut(groups.length), ms: Date.now() - t0, mode: s.mode, groups, splitAtOnce: 1 };
        const ok = admit ? admit({ filter: part.filter }) : true;
        // 3.00: 'kept': the check ahead ran this shard for the same key and its green is kept; it is not run here.
        if (ok === 'kept') { groups.push({ filter: part.filter, seconds: 0, status: 'pass', lent: true }); texts.push(''); continue; }
        if (ok !== true) { keepGreens(groups); return stopped(`${what} ${part.filter}: ${ok}`, { groups: groups.map(({ code, ...gr }) => gr), splitAtOnce: 1 }); }
        log(`[engine-rules] ${engine}: ${part.command} on ${short(sha)} (${what} ${groups.length + 1} of ${s.parts.length})${co.sparse ? ' (sparse checkout)' : ''}`);
        const g0 = Date.now();
        const sw = slowStart(root, engine, { filter: part.filter, usualSec: part.usual, train: id });
        const { r: rp, text, smp, notJudged: nj } = runJudged(part.command, `${what} ${part.filter}`, () => runSample(root, engine, rulesKind(part.filter), { label: `${engine} rules ${part.filter}` }), part.filter);
        sw.stop();
        if (nj) { keepGreens(groups); return notJudged(nj, { groups: groups.map(({ code, ...gr }) => gr), splitAtOnce: 1 }); }
        const gs = { filter: part.filter, seconds: Math.round((Date.now() - g0) / 1000), status: rp.error ? 'error' : rp.status === 0 ? 'pass' : 'red', code: rp.status ?? rp.signal, ...(runNumbers(smp) ? { measured: runNumbers(smp) } : {}) }; log(partEndLine(engine, gs, groups.length + 1, s.parts.length));
        recordTimes(root, engine, { dir, train: id, command: part.filter, since: g0 });
        groups.push(gs);
        texts.push(text);
        if (rp.error) { if (s.shards || rp.error.code === 'ETIMEDOUT') keepGreens(groups); return { status: 'error', why: rp.error.code === 'ETIMEDOUT' ? timedOut(0, part.filter) : `the rules check could not run: ${rp.error.code || rp.error.message}`, ms: Date.now() - t0, mode: s.mode, groups: groups.map(({ code, ...gr }) => gr), splitAtOnce: 1 }; }
        if (rp.status !== 0) return finish(groups, texts, 1);
      }
      return finish(groups, texts, 1);
    }
    const statOf = s.mode === 'full' ? FULL_STAT : s.filter;
    const ok = admit ? admit({ filter: statOf }) : true;
    if (ok !== true) return stopped(`${s.mode === 'full' ? 'the full run' : statOf}: ${ok}`);
    log(`[engine-rules] ${engine}: ${tc(s.command, s.filter)} on ${short(sha)}${s.mode === 'focus' ? ' (focus)' : ''}${co.sparse ? ' (sparse checkout)' : ''}; up to ${tmo.min} min (${tmo.why})`);
    const sw = s.mode === 'names' ? { stop() {} } : slowStart(root, engine, { filter: statOf, usualSec: usualSeconds(root, engine, statOf), train: id });
    const { r, text, smp, notJudged: nj } = runJudged(tc(s.command, s.filter), s.mode === 'full' ? 'the full run' : statOf, () => runSample(root, engine, rulesKind(statOf), { label: `${engine} rules ${statOf}` }));
    sw.stop();
    if (nj) return notJudged(nj);
    const ms = Date.now() - t0;
    const measured = runNumbers(smp);
    recordTimes(root, engine, { dir, train: id, command: statOf, since: t0 });
    if (r.error) return { status: 'error', why: r.error.code === 'ETIMEDOUT' ? `the rules check timed out after ${cfg.timeoutMin} min (${tmo.why})` : `the rules check could not run: ${r.error.code || r.error.message}`, ms, mode: s.mode };
    // 2.96: a run of the failing tests by name that ran no test proves nothing: an error, never a green.
    if (s.mode === 'names' && r.status === 0 && NO_TESTS.test(text)) return { status: 'error', noTests: true, why: doorV2(env) ? 'the by-name run ran no test (rules.byName.each matched none, or the runner does not compile them: rules.byName.paths)' : 'the filter of the failing tests ran no test (rules.byName does not fit how the test runner names them)', ms, mode: s.mode };
    // 2.86: one joined command that passed passed every part in it.
    // 3.00: the seconds of every judged run (a by-name run aside) are recorded under its filter, or one part's when it is one.
    const ks = r.status === 0 && s.partKeys ? Object.entries(s.partKeys) : [];
    const one = ks.length === 1; const seconds = Math.round(ms / 1000);
    keepParts(root, engine, [...ks.map(([filter, k]) => ({ key: k, filter, tree, ...(one ? { seconds } : {}) })), ...(!one && s.mode !== 'names' ? [{ key: null, filter: statOf, seconds }] : [])], { cfg: cfg0, print, rels: s.inNote, excluded: qx, train: id });
    const rec = r.status === 0
      ? { status: 'pass', why: `the rules check passed (${Math.round(ms / 1000)} s${s.mode === 'focus' ? ', focus' : ''})`, ms, at: new Date().toISOString(), mode: s.mode, ...(qx.length ? { excluded: qx } : {}), ...(measured ? { measured } : {}) }
      : { status: 'red', why: `the rules check failed (exit ${r.status ?? r.signal ?? '?'}${s.mode === 'focus' ? ', focus' : s.mode === 'names' ? ', the failing tests by name' : ''})`, ms, at: new Date().toISOString(), mode: s.mode, ...(measured ? { measured } : {}), failures: failingTests(text).slice(0, 40), timeouts: engineTimeouts(text, failingTests(text), timeoutPatternsOf(cfg)), tail: text.split('\n').slice(-12).join('\n'), ...saidOf(cfg, text) };
    keep(root, engine, key, rec);
    return rec;
  } finally { removeCheckout(repo, dir); } })();
  // 2.90: a timeout is recorded for this tree; a pass of the mode clears the raise a timeout on the target left.
  if (r9.status === 'error' && /timed out after/.test(String(r9.why || ''))) {
    writeCache(root, engine, (j) => { j.timedOut = { ...(j.timedOut || {}), [key]: { min: tmo.min, load: tmo.load || 1, at: new Date().toISOString(), mode: s.mode } }; const ks = Object.keys(j.timedOut); for (const k of ks.slice(0, Math.max(0, ks.length - 60))) delete j.timedOut[k]; });
    return { ...r9, timedOut: true, timeoutMin: tmo.min, timeoutSet: tmo.set };
  }
  if (r9.status === 'pass' && !r9.cached && readCache(root, engine).raise?.[s.mode]) writeCache(root, engine, (j) => { delete j.raise[s.mode]; });
  return afterRun(root, engine, r9);
}

/**
 * The batch check before a land run. lanes: the train's lanes in order ({ task, branch, head }); chain(tip, lanes) ->
 * { head } | { error } builds the commit the batch would land as (unity-train.mjs chainOnTarget). Returns { ran, skipped?,
 * why, kept, dropped, runs, ms, green?, inputs, mode, filter }. The batch runs first; a red asks the target, then is bisected
 * (STUDIO_ENGINE_RULES_MAX_RUNS, 12). 2.95: a full selection runs as rules.shards; admit goes to every run (the check ahead).
 */
export function rulesGate(o = {}) {
  // 3.20: a quarantined test's red judges no lane, as in the land run (harness/engine-quarantine.mjs judged).
  const { qn, run0 } = gateRunners(o, runRulesAt);
  const run = (a) => {
    const r = run0(a);
    if (r?.notJudged) throw Object.assign(new Error(r.why), { notJudged: r.notJudged });
    if (r?.status !== 'red' || !qn.length || !r.failures?.length) return r;
    const jq = qJudged(r.failures, qn);
    if (!jq.only) return jq.failures.length < r.failures.length ? { ...r, failures: jq.failures } : r;
    const m = `red only on quarantined test(s) (${r.failures.slice(0, 3).join(', ')})`;
    if (o.cfg.quarantineTrustNames) { o.log?.(`[engine-rules] ${o.engine || 'unity'}: ${m}: engines.<x>.quarantineTrustNames: no lane's fault, it counts green`); return { ...r, status: 'pass', quarantinedOnly: true, failures: [] }; }
    o.log?.(`[engine-rules] ${o.engine || 'unity'}: ${m}; without quarantineTrustNames its red is judged by every name it gave`);
    return r;
  };
  try { return gateRun({ ...o, run }); } catch (e) {
    if (!e?.notJudged) throw e;
    const why = `not judged: ${e.notJudged} (${/\bhung\b/.test(e.notJudged) ? 'a hang' : 'a build fault twice'}, not a test result): no lane is narrowed or handed back, the batch stays queued`;
    o.log?.(`[engine-rules] ${o.engine || 'unity'}: ${why}`);
    return { ran: false, skipped: true, notJudged: e.notJudged, kept: (o.lanes || []).slice(), dropped: [], runs: 0, ms: 0, why, mode: 'full', filter: '', ...(o.batchOnly ? { ahead: 'not-judged' } : {}) };
  }
}

/** rulesGate's body; its run throws on a "not judged" result (2.98). */
function gateRun({ engine = 'unity', repo, tip, lanes, chain, cfg, from = [], extraFrom = [], full = false, owe = false, useCache = true, root = mainRoot(), id = 'rules', env = process.env, log = () => {}, run = runRulesAt, slice = null, batchOnly = false, admit = null, later = null, noSlice = false, onRed = null, onLeftOut = null } = {}) {
  const src = [...from, ...extraFrom];
  const res = { ran: false, kept: lanes.slice(), dropped: [], owned: [], runs: 0, ms: 0, why: '', inputs: inputsPrint(cfg, src), mode: 'full', filter: '' };
  if (!cfg) return { ...res, skipped: true, why: 'no rules check is configured' };
  if (!lanes.length) return { ...res, skipped: true, why: 'no lane to check' };
  // rules.maxLanes (0: off): a bigger batch is checked in slices on the same target, a red slice narrowed within itself.
  // 2.96: then once as the whole batch (noSlice), so a green tells the land run the rules are green.
  if (!slice && !noSlice && cfg.maxLanes > 0 && lanes.length > cfg.maxLanes) {
    const n = Math.ceil(lanes.length / cfg.maxLanes);
    const all = { ...res, ran: false, kept: [], owned: [], sliced: n, slices: [] };
    for (let i = 0; i < n; i += 1) {
      const part = lanes.slice(i * cfg.maxLanes, (i + 1) * cfg.maxLanes);
      log(`[engine-rules] ${engine}: slice ${i + 1} of ${n} (rules.maxLanes ${cfg.maxLanes}): ${part.map((l) => l.task).join(', ')}`);
      const r = rulesGate({ engine, repo, tip, lanes: part, chain, cfg, from, extraFrom, full, owe, useCache, root, id: `${id}-s${i + 1}`, env, log, run, slice: { i: i + 1, n }, batchOnly, admit, later, onRed, onLeftOut });
      if (r.notJudged) throw Object.assign(new Error(r.why), { notJudged: r.notJudged });
      if (batchOnly) all.ahead = all.ahead && all.ahead !== 'pass' ? all.ahead : r.ahead;
      all.ran = all.ran || r.ran;
      if (r.splitAtOnce) all.splitAtOnce = Math.max(all.splitAtOnce || 0, r.splitAtOnce);
      if (r.selWhy) all.selWhy = all.selWhy ? `${all.selWhy}; ${r.selWhy}`.slice(0, 400) : r.selWhy;
      all.parts = (all.parts || 0) + (r.parts || 0);
      all.runs += r.runs; all.ms += r.ms;
      all.kept.push(...r.kept); all.dropped.push(...r.dropped); all.owned.push(...(r.owned || []));
      if (r.stopped) { all.stopped = true; all.ran = true; all.why = r.why; return all; }
      if (r.timeoutFlake) all.timeoutFlake = [...(all.timeoutFlake || []), ...r.timeoutFlake];
      all.slices.push({ lanes: part.map((l) => l.task), why: r.why, ...(r.skipped ? { skipped: true } : {}), ...(r.groups ? { groups: r.groups } : {}) });
      if (i === 0) { all.mode = r.mode; all.filter = r.filter; }
      else if (r.mode !== all.mode) all.mode = 'mixed';
    }
    // 2.96: the lanes left are checked once more as one tree (kept results and shards reused); a check ahead only when every slice passed.
    let w = null;
    if (all.kept.length && (!batchOnly || all.ahead === 'pass')) {
      log(`[engine-rules] ${engine}: the ${n} slices are done; one check of the whole batch left (${all.kept.map((l) => l.task).join(', ')}) decides what the land run is told`);
      w = rulesGate({ engine, repo, tip, lanes: all.kept, chain, cfg, from, extraFrom, full, owe, useCache, root, id: `${id}-whole`, env, log, run, batchOnly, admit, later, noSlice: true, onRed, onLeftOut });
      if (w.notJudged) throw Object.assign(new Error(w.why), { notJudged: w.notJudged });
      if (batchOnly) all.ahead = w.ahead;
      all.ran = all.ran || w.ran; all.runs += w.runs; all.ms += w.ms;
      all.dropped.push(...w.dropped); all.owned.push(...(w.owned || [])); all.kept = w.kept;
      for (const k of ['filtered', 'wholeRuns']) if (w[k]) all[k] = { runs: (all[k]?.runs || 0) + w[k].runs, ms: (all[k]?.ms || 0) + w[k].ms };
      if (w.green) all.green = w.green;
      if (w.timeoutFlake) all.timeoutFlake = [...(all.timeoutFlake || []), ...w.timeoutFlake];
      if (w.shards) all.shards = w.shards;
      if (w.runsSaid) all.runsSaid = w.runsSaid;
      all.wholeCheck = { lanes: all.kept.map((l) => l.task), why: w.why, green: Boolean(w.green), ...(w.skipped ? { skipped: true } : {}) };
    }
    if (!all.ran) all.skipped = true;
    all.why = `${n} slices of at most ${cfg.maxLanes} lanes (rules.maxLanes), then ${w ? `one check of the whole batch (${w.green ? 'green: the land run is told the rules are green' : w.why})` : 'no whole-batch check (no lane left)'}: ${all.dropped.length} lane(s) refused, ${all.kept.length} go to the land run`;
    return all;
  }
  const maxRuns = Math.max(2, Math.floor(num(env.STUDIO_ENGINE_RULES_MAX_RUNS, 12)));
  let first = chain(tip, lanes);
  const due = fullDue(root, engine, cfg, { env, full, owe });
  const headOk = first && !first.error && first.head;
  // 2.86: the systems rules.focus.auto finds on the target and in the batch (a system the batch adds is one).
  const sys = cfg.focus?.auto ? autoSystems({ repo, shas: [headOk ? first.head : null, tip], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
  for (const b of cfg.focusBad || []) log(`[engine-rules] ${engine}: ${b}`);
  if (sys?.skipped.length) log(`[engine-rules] ${engine}: rules.focus.auto: folder(s) ${sys.skipped.slice(0, 5).join(', ')} under ${autosOf(cfg.focus.auto).map((a) => a.root || a.from).join(', ')} are not systems (a name may hold only letters, digits, . _ -)`);
  const sel = rulesSelection({ changed: headOk ? changedPaths(repo, tip, first.head) : null, cfg, full: Boolean(due), fullWhy: due, autoNames: sys ? sys.names : null });
  res.mode = sel.mode;
  res.filter = sel.filter.slice(0, 300);
  res.selWhy = String(sel.why || '').slice(0, 400);
  res.parts = Array.isArray(sel.parts) ? sel.parts.length : 1;
  // 2.95: a full selection with rules.shards runs as shards; without rules.shards.rest it is not a full run (mode 'shards').
  const sharded = sel.mode === 'full' && Boolean(cfg.shards);
  if (sharded && !cfg.shards.rest) { res.mode = 'shards'; res.selWhy = `${res.selWhy}; run as shards without rules.shards.rest: not a full run`.slice(0, 400); }
  if (cfg.focus || sel.unchanged) log(`[engine-rules] ${engine}: ${sel.mode} run: ${sel.why}${sel.filter ? ` (${res.filter})` : ''}`);
  for (const b of sel.ignoreBad || []) log(`[engine-rules] ${engine}: rules.focus.ignore pattern ${JSON.stringify(b).slice(0, 120)} is not a valid regex; skipped`);
  // rules.focus.split: seconds of each group over this batch's uncached runs.
  const groupSecs = new Map();
  const measuredRuns = []; // 2.96 (a): each sampled run's numbers, for the engine.rules event
  // 2.86: results kept per part (perPartOn): a part with a kept green at a commit is not run there again.
  // 3.10 (r): with rules.shards.keep "reads" a focus check is kept per shard too (focusPartKey), whatever runs it.
  const byShard = cfg.shards?.keep === 'reads';
  const perPart = (perPartOn(cfg) || byShard) && sel.mode === 'focus';
  const freshDue = perPart && byShard && useCache ? shardsFreshDue(root, engine, cfg) : '';
  const ctx = perPart ? partContext({ repo, cfg, names: sys?.names || [], src }) : null;
  const allParts = perPart ? selectionParts(sel, cfg) : [];
  if (perPart) res.parts = allParts.length;
  res.reused = 0;
  const subSel = (ps) => {
    const filter = ps.map((p) => p.filter).join(cfg.focus.join);
    return { ...sel, filter, filters: ps.map((p) => p.filter), command: cfg.focus.test.split('{filter}').join(filter), parts: undefined, ...splitParts(cfg, ps.map((p) => p.filter)) };
  };
  const atParts = (sha, ps, what) => {
    if (useCache && keptFull(root, engine, { repo, sha, cfg, print: res.inputs })) { res.reused += ps.length; log(`[engine-rules] ${engine}: a kept full pass of ${short(sha)} answers every part (${what}): not run again`); return { status: 'pass', why: 'a kept full pass of this tree', cached: true, mode: 'focus', allKept: true }; }
    const todo = []; const kept = [];
    const keys = {};
    const tree = byShard ? out(git(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{tree}`)) : '';
    for (const p of ps) {
      const k = focusPartKey(ctx, sha, p, res.inputs);
      const hit = useCache ? keptPart(root, engine, k, log) : null;
      // As shardsRun: while the backstop is due, a green from another tree does not answer.
      if (keptAnswers(hit, tree, freshDue, cfg)) { res.reused += 1; kept.push(hit); log(`[engine-rules] ${engine}: ${byShard ? `rules shard ${p.filter} pass kept for ${short(sha)} (${what}; ${hit.tree === tree ? 'this tree' : 'a green of what it reads, from another tree'}): not run again` : `rules part ${p.filter} pass kept for ${short(sha)} (${what}; a kept green of what this part reads: not run again)`}`); continue; }
      todo.push(p);
      if (k) keys[p.filter] = k;
    }
    if (!todo.length) { if (byShard) log(`[engine-rules] ${engine}: every shard of this focus check has a kept green (${ps.map((p) => p.filter).join(', ')}): no rules test runs for ${what}${kept.length ? `; ${keptFromSay(kept, ps.length)}` : ''}`); return { status: 'pass', why: `every part has a kept green (${ps.length})`, cached: true, mode: 'focus', allKept: true }; }
    if (later?.length) todo.sort((a, b) => Number(later.includes(a.filter)) - Number(later.includes(b.filter)));
    { const kl = keptLine(kept, ps.length, freshDue, cfg); if (kl) log(`[engine-rules] ${engine}: ${kl}`); }
    const r = run({ engine, repo, sha, cfg, from, extraFrom, sel: { ...subSel(todo), partKeys: keys, inNote: relNote(ctx.inputs) }, root, id, env, log, useCache, admit });
    // One part run alone is named as the red part (a run of several parts names its own red group when split).
    return r.status === 'red' && !r.part && todo.length === 1 ? { ...r, part: { filter: todo[0].filter, command: todo[0].command } } : r;
  };
  const atShards = (sha, ps) => {
    const r = shardsRun({ engine, repo, sha, cfg, from, extraFrom, only: ps ? ps.map((p) => p.filter) : null, root, id, env, log, useCache, admit, later, run });
    const x = r.shards || {};
    const t = res.shards || { n: 0, kept: 0, keptOther: 0, ran: 0, complete: Boolean(cfg.shards.rest), keep: cfg.shards.keep };
    res.shards = { ...t, n: Math.max(t.n, x.n || 0), kept: t.kept + (x.kept || 0), keptOther: t.keptOther + (x.keptOther || 0), ran: t.ran + (x.ran || 0), ...(x.fresh ? { fresh: true } : {}), ...(x.ranBy || t.ranBy ? { ranBy: sumBy(t.ranBy, x.ranBy) } : {}) };
    res.parts = Math.max(res.parts || 1, x.n || 0);
    res.reused += x.kept || 0;
    return r;
  };
  const at = (sha, ps = null, what = 'the batch') => {
    const r = perPart ? atParts(sha, ps || allParts, what) : sharded ? atShards(sha, ps) : run({ engine, repo, sha, cfg, from, extraFrom, sel, root, id, env, log, useCache, admit });
    if (r.allKept) return r;
    // 2.85: a kept result is said in the log (a restarted train reusing a green tree is not a silent skip).
    if (r.cached) log(`[engine-rules] ${engine}: rules ${r.status} cached for ${short(sha)} (${r.mode || sel.mode}, kept result of this tree: not run again)`);
    if (Number(r.splitAtOnce) > 0) res.splitAtOnce = Math.max(res.splitAtOnce || 0, Number(r.splitAtOnce));
    if (!r.cached && res.wholeRuns) { res.wholeRuns.runs += 1; res.wholeRuns.ms += r.ms || 0; }
    if (!r.cached) { res.runs += 1; res.ms += r.ms || 0; for (const gr of Array.isArray(r.groups) ? r.groups : []) groupSecs.set(gr.filter, (groupSecs.get(gr.filter) || 0) + (gr.seconds || 0)); measuredRuns.push(...[r, ...(Array.isArray(r.groups) ? r.groups : [])].map((x) => x.measured).filter(Boolean)); }
    return r;
  };
  // 2.90: the smallest red prefix of `set` under atFn: { hi, bad } (set[hi - 1] turns it red), or { stuck }.
  const redPrefix = (set, atFn, bad0) => {
    let lo = 0; let hi = set.length; let bad = bad0;
    while (hi - lo > 1) {
      if (res.runs >= maxRuns) return { stuck: true };
      const mid = Math.floor((lo + hi) / 2);
      const part = chain(tip, set.slice(0, mid));
      if (part.error || !part.head) return { stuck: true };
      const rm = atFn(part.head, mid);
      if (rm.status === 'pass') lo = mid; else if (rm.status === 'red') { hi = mid; bad = rm; } else return { stuck: true };
    }
    return { hi, bad };
  };
  // 2.96: the lanes a red's own evidence names: engines.<x>.blame (by files; by the names in the failure's words), else the
  // lanes that change the files of a system whose rules.focus filter takes a failing test (by name only, fewer than the batch).
  // 2.97: own (rules.first): with no blame entry, the lanes the failure's own words name (ownSuspects). { kind, lanes,
  // why(lane), say } or null.
  const suspectsOf = (set, r, nf, own = false) => {
    if (set.length < 2) return null;
    const fails = r.failures || [];
    const bs = cfg.blame?.length ? blameSuspect({ repo, tip, lanes: set, failures: fails, blame: cfg.blame, text: (r.said || []).join('\n') }) : null;
    const wordsWhy = (x, l) => `engines.${engine}.blame reads ${x.names.join(', ')} in the failure of ${x.tests.slice(0, 3).join(', ')} and ties it to ${x.entry.touches.flatMap((t) => x.names.map((n) => t.split('{name}').join(n))).slice(0, 4).join(', ')}, which ${l.branch} changes (${x.files.slice(0, 3).join(', ')})`;
    if (bs?.lane) return { kind: bs.names ? 'words' : 'blame', lanes: [bs.lane], say: bs.entry.say, why: (l) => (bs.names ? wordsWhy(bs, l) : `engines.${engine}.blame ties ${bs.tests.slice(0, 3).join(', ')} to ${bs.entry.touches.join(', ')}, which only ${l.branch} changes (${bs.files.slice(0, 3).join(', ')})`) };
    if (bs?.byWords) { const m = new Map(bs.byWords.map((x) => [x.lane.task, x])); return { kind: 'words', lanes: bs.tied, say: bs.byWords[0].entry.say, why: (l) => wordsWhy(m.get(l.task), l) }; }
    if (own && !bs) {
      const o = ownSuspects({ repo, tip, lanes: set, text: [...fails, ...(r.said || []), r.tail || ''].join('\n') });
      const m = new Map((o || []).map((h) => [h.lane.task, h]));
      return o && { kind: 'own', lanes: o.map((h) => h.lane), say: '', why: (l) => `its failure names ${m.get(l.task).names.join(', ')}, which only ${l.branch} changes (${m.get(l.task).files.join(', ')})` };
    }
    if (bs || !nf || !cfg.focus) return null;
    const hits = new Map();
    for (const lane of set) {
      for (const p of ownPaths(repo, tip, lane.head) || []) {
        const ff = focusFilters({ changed: [p], map: cfg.focus.map, auto: sys ? cfg.focus.auto : null, names: sys?.names || [] });
        for (const f of ff.ok ? ff.filters : []) {
          const tests = f === cfg.focus.smoke ? [] : fails.filter((t) => filterTakes(f, t));
          if (!tests.length) continue;
          const h = hits.get(lane.task) || { lane, filters: new Set(), tests: new Set(), files: [] };
          h.filters.add(f); for (const t of tests) h.tests.add(t); if (!h.files.includes(p)) h.files.push(p);
          hits.set(lane.task, h);
        }
      }
    }
    if (!hits.size || hits.size >= set.length) return null;
    return { kind: 'system', lanes: [...hits.values()].map((h) => h.lane), say: '', why: (l) => { const h = hits.get(l.task); return `${[...h.tests].slice(0, 3).join(', ')} ${h.tests.size > 1 ? 'are' : 'is'} taken by the rules.focus filter ${[...h.filters].slice(0, 2).join(', ')}, whose files ${l.branch} changes (${h.files.slice(0, 3).join(', ')})`; } };
  };
  // 2.96: the suspects left out at once; green without them, each is added back in batch order: red with it, it is handed
  // back; green, it stays. One suspect: one run (red with it is the batch's own red). [{ lane, without }].
  const confirmSuspects = (set, r, sus, atStep) => {
    const ids = new Set(sus.lanes.map((l) => l.task));
    let kept = set.filter((l) => !ids.has(l.task));
    const c = chain(tip, kept);
    const rw = c.error || !c.head ? null : atStep(c.head, `without ${[...ids].join(', ')}`, null);
    if (rw?.status !== 'pass') { log(`[engine-rules] ${engine}: ${sus.kind === 'system' ? 'the rules.focus filter of the failing tests' : sus.kind === 'own' ? "the failure's own words" : `engines.${engine}.blame`} named ${[...ids].join(', ')}, but the batch without ${ids.size > 1 ? 'them' : 'it'} is ${rw?.status || 'not buildable'}: narrowing as before`); return []; }
    const got = [];
    for (const one of set.filter((l) => ids.has(l.task))) {
      const cand = set.filter((l) => l === one || kept.includes(l));
      let rc = r;
      if (cand.length < set.length) { if (res.runs >= maxRuns) break; const cc = chain(tip, cand); rc = cc.error || !cc.head ? null : atStep(cc.head, `with ${one.task}`, null); }
      if (rc?.status === 'red') got.push({ lane: one, without: kept.map((l) => l.task) });
      else if (rc?.status === 'pass') kept = cand;
      else break;
    }
    return got;
  };
  // 2.90: rules.first, a test filter run before everything else: red, its culprit is refused at once with the failing names.
  if (cfg.first) {
    const fsel = { mode: 'first', filter: cfg.first.filter, command: cfg.first.command };
    const atF = (sha) => { const r = run({ engine, repo, sha, cfg, from, extraFrom, sel: fsel, root, id: `${id}-first`, env, log, useCache, admit }); if (!r.cached) { res.runs += 1; res.ms += r.ms || 0; } return r; };
    let onTip = null;
    let left = lanes.slice();
    while (left.length && res.runs < maxRuns) {
      const c = chain(tip, left);
      if (c.error || !c.head) break;
      const r = atF(c.head);
      log(`[engine-rules] ${engine}: rules.first (${cfg.first.filter}) on ${left.map((l) => l.task).join(' + ')}: ${r.status}`);
      // 2.94: a check ahead runs the batch only and judges no lane.
      if (batchOnly && r.status !== 'pass') return { ...res, ahead: r.status, why: r.why, ...(r.stopped ? { stopped: true } : {}), ...(r.failures?.length ? { failures: r.failures.slice(0, 40) } : {}) };
      if (batchOnly) break;
      if (r.status !== 'red' || r.build) break;
      onTip = onTip || atF(tip);
      if (onTip.status !== 'pass') { log(`[engine-rules] ${engine}: rules.first is ${onTip.status} on the target itself: it judges no lane`); break; }
      // 2.97: no blame entry names suspects: the lanes the failure's own words name are tried first (no setting).
      const sus = suspectsOf(left, r, null, true);
      if (sus?.kind === 'own') log(`[engine-rules] ${engine}: rules.first is red and ${sus.lanes.map((l) => sus.why(l)).join('; ')}: trying without ${sus.lanes.map((l) => l.task).join(', ')} first (an engines.${engine}.blame entry with names makes this exact)`);
      const got = sus ? confirmSuspects(left, r, sus, atF) : [];
      const p = got.length ? null : redPrefix(left, atF, r);
      if (p?.stuck) break;
      const out = p ? [{ lane: left[p.hi - 1], bad: p.bad }] : got.map((g) => ({ ...g, bad: r }));
      for (const { lane, bad, without } of out) {
        const how = without ? `: ${sus.why(lane)}; they are green without it (${without.join(' + ') || 'the target alone'}) and red with it${sus.say ? `. ${sus.say}` : ''}` : `${left.indexOf(lane) ? ` on top of ${left.slice(0, left.indexOf(lane)).map((l) => l.task).join(' + ')}` : ''}; it is green without it`;
        res.dropped.push({ lane, failures: bad.failures || [], first: true, why: `the first tests of the rules check (rules.first ${cfg.first.filter}) are red with ${lane.branch}${how}${bad.failures?.length ? `. Failing: ${bad.failures.slice(0, 8).join(', ')}` : ''}${bad.tail ? `\n${bad.tail.split('\n').map((x) => `  ${x}`).join('\n')}` : ''}` });
      }
      left = left.filter((l) => !out.some((o) => o.lane.task === l.task));
    }
    res.first = { filter: cfg.first.filter, dropped: res.dropped.length };
    if (left.length !== lanes.length) { lanes = left; res.kept = left.slice(); first = left.length ? chain(tip, left) : null; }
    if (!lanes.length) { res.kept = []; res.why = `${res.dropped.length} lane(s) refused by the first tests of the rules check (rules.first), none left`; return res; }
  }
  // 2.90: a timeout nobody set doubles the next run of that mode (rulesTimeout), on the batch or on the target.
  const raiseOn = (r, where = 'the target') => { if (r.timedOut && !r.notRun && !r.timeoutSet) writeCache(root, engine, (j) => { j.raise = { ...(j.raise || {}), [r.mode || sel.mode]: { min: Math.min(Math.max(cfg.timeoutMin, TIMEOUT_CAP), min2(r.timeoutMin * 2)), from: r.timeoutMin, at: new Date().toISOString(), where } }; }); };
  // 2.93: the target is asked only when the batch is red, to tell a red the batch brings from one the target has (a kept
  // result answers first). 2.86: per part, only the parts the target has and that have no kept green there.
  const onTarget = () => {
    if (!perPart) return at(tip, null, 'the target');
    const onTip = allParts.filter((p) => partKey(ctx, tip, p).exists);
    const fresh = allParts.filter((p) => !onTip.includes(p));
    if (fresh.length) log(`[engine-rules] ${engine}: rules part(s) ${fresh.map((p) => p.filter).join(', ')} are new in the batch (the target has none of their files): not run on the target`);
    res.newParts = fresh.length;
    return onTip.length ? at(tip, onTip, 'the target') : { status: 'pass', why: 'every part is new in the batch: nothing to calibrate', allKept: true };
  };
  res.ran = true;
  // 2.96: a red whose failing tests are named is narrowed by runs of those tests only (rules.byName); whole runs are counted
  // apart, for the saved-minutes line. A filter that ran no test turns this off for the rest of the check.
  res.filtered = { runs: 0, ms: 0 };
  res.wholeRuns = { runs: 0, ms: 0 };
  let nfOff = '';
  let fitFilter = '';
  let batchSha = '';
  const byNameRun = (sha, nfx) => {
    const r = run({ engine, repo, sha, cfg, from, extraFrom, sel: nfx, root, id: `${id}-names`, env, log, useCache, admit });
    if (!r.cached) { res.runs += 1; res.ms += r.ms || 0; res.filtered.runs += 1; res.filtered.ms += r.ms || 0; }
    if (!r.noTests) fitFilter = nfx.filter;
    return r;
  };
  // 3.21: "no test" is one of two things. Once this filter has run a test in this check, the tests are not in this tree:
  // not red here (a pass, kept nowhere). Else the same filter runs once on the red batch tree: no test there either means
  // the filter does not fit the runner (by-name off), tests there mean it fits.
  const atN = (sha, nfx, what, fallback) => {
    if (nfOff || !nfx) return fallback();
    const r = byNameRun(sha, nfx);
    if (r.noTests && fitFilter !== nfx.filter && batchSha && sha !== batchSha) byNameRun(batchSha, nfx);
    if (r.noTests && fitFilter === nfx.filter) {
      log(`[engine-rules] ${engine}: the failing tests by name on ${short(sha)} (${what}): the failing tests are not in this tree (no lane in it adds them): not red here`);
      return { status: 'pass', absent: true, why: 'the failing tests are not in this tree', mode: 'names', ms: r.ms };
    }
    if (r.noTests) { nfOff = r.why; log(`[engine-rules] ${engine}: ${r.why}: the narrowing goes on with whole runs`); return fallback(); }
    log(`[engine-rules] ${engine}: the failing tests by name on ${short(sha)} (${what}): ${r.status}${r.cached ? ' (a kept result of this tree)' : ''}`);
    return r;
  };
  const asked = new Set();
  const timeoutTried = new Set();
  let base = null;
  let rounds = 0;
  let set = lanes.slice();
  const dropWhy = (d, r) => `${d}${r.failures?.length ? `. Failing: ${r.failures.slice(0, 8).join(', ')}` : ''}${r.tail ? `\n${r.tail.split('\n').map((x) => `  ${x}`).join('\n')}` : ''}`;
  while (set.length) {
    const whole = first || chain(tip, set);
    first = null;
    if (whole.error || !whole.head) { res.why = `the batch could not be built for the rules check (${whole.error || 'no head'})`; break; }
    batchSha = whole.head;
    let r = at(whole.head);
    // 3.30: ownership first (onRed, the train's): lanes that own every failing test leave before any retry or narrowing.
    const own = r.status === 'red' && !r.build && !batchOnly && set.length > 1 && r.failures?.length && onRed ? onRed({ tests: r.failures, lanes: set, text: r.tail }) : null;
    if (own?.hold?.length) {
      res.owned.push(...set.filter((l) => own.hold.includes(l.task)).map((lane) => ({ lane, tests: r.failures.slice(0, 40) })));
      set = set.filter((l) => !own.hold.includes(l.task));
      // 3.40 (a): a decision that ends the check (train decide --restart): no further run, nothing is green.
      if (own.stop) { res.stopped = true; res.why = `ended by the overseer's decision: ${own.hold.join(', ')} held, the lanes left start again`; log(`[engine-rules] ${engine}: ${res.why}`); break; }
      log(`[engine-rules] ${engine}: ${own.hold.join(', ')} leave the check (their own tests are red with the batch): one whole check of the lanes left decides`);
      continue;
    }
    // 3.20: every failing test ran out of time: those tests once more by name on the same tree (once per test); green counts.
    const tmo = r.status === 'red' && cfg.timeoutRetry !== false && r.failures?.length && r.failures.every((t) => (r.timeouts || []).includes(t) && !timeoutTried.has(t)) ? nameFilter(cfg, r.failures) : null;
    if (tmo) {
      for (const t of tmo.tests) timeoutTried.add(t);
      log(`[engine-rules] ${engine}: the batch is red only by time limits (${tmo.tests.slice(0, 3).join(', ')}): those test(s) run once more by name on the same tree before any narrowing${batchOnly ? ' (the check ahead)' : ''}`);
      const again = run({ engine, repo, sha: whole.head, cfg, from, extraFrom, sel: tmo, root, id: `${id}-timeout`, env, log, useCache: false, admit });
      res.runs += 1; res.ms += again.ms || 0;
      if (again.status === 'pass') { res.timeoutFlake = tmo.tests; log(`[engine-rules] ${engine}: green on the by-name retry: the rules check counts green (timeout-flake)`); r = { ...again, status: 'pass' }; }
      else log(`[engine-rules] ${engine}: red again on the by-name retry (${again.status}): the check goes on as before`);
    }
    if (batchOnly) return { ...res, ahead: r.status, why: r.why, ...(r.status === 'pass' ? { green: whole.head } : {}), ...(r.stopped ? { stopped: true } : {}), ...(r.status === 'red' && r.failures?.length ? { failures: r.failures.slice(0, 40) } : {}) };
    if (r.status === 'pass') { res.green = whole.head; break; }
    // 2.98: a build that fails (rules.build) is a compile red: the compile search (engine-compile.mjs) finds the lanes, never the tests.
    if (r.build) {
      const treeOf = (x) => out(git(repo, 'rev-parse', `${x}^{tree}`));
      const t0 = treeOf(whole.head);
      const cs = compileSearch({ repo, tip, lanes: set, chain, maxRuns: Math.max(2, maxRuns - res.runs), at: (sha) => {
        if (treeOf(sha) === t0) return r;
        const b = run({ engine, repo, sha, cfg, from, extraFrom, sel: { mode: 'build', filter: '', command: cfg.build.command }, root, id: `${id}-build`, env, log, useCache: false });
        res.runs += 1; res.ms += b.ms || 0;
        return b;
      } });
      log(`[engine-rules] ${engine}: the build of the batch failed (rules.build): ${cs.why}`);
      for (const x of cs.left) res.dropped.push({ lane: x.lane, failures: [], compile: { with: x.with, lines: x.lines, files: x.files, tail: x.tail }, why: `the build of the rules check (rules.build: ${cfg.build.command}) fails with ${x.lane.branch}${x.with.length ? ` together with ${x.with.map((l) => l.task).join(', ')}` : ''}${x.lines.length ? `\nThe compiler:\n${x.lines.map((l) => `  ${l}`).join('\n')}` : ''}` });
      if (!cs.left.length) { res.why = cs.targetRed ? `the build (rules.build) is red on the target itself (${cs.why}): it judges no lane, the land run decides` : `the build of the batch failed and ${cs.why}`; break; }
      set = cs.kept;
      continue;
    }
    // The first batch run that timed out or could not run judges no lane and is counted, as a red target is.
    const tmoBatch = rounds++ === 0 && r.status !== 'red';
    if (r.status !== 'red' && !tmoBatch) { raiseOn(r, 'the batch'); res.why = `${r.why}: the land run decides`; break; }
    const nf = r.status === 'red' && !nfOff ? nameFilter(cfg, r.failures || []) : null;
    if (nf) log(`[engine-rules] ${engine}: the batch is red on ${nf.tests.length} named test(s): each narrowing step runs only them (rules.byName: ${nf.filter.slice(0, 200)})`);
    // The target is asked once in whole, or (2.96) by name for each failing test it was not asked about yet.
    if (r.status === 'red' && !(base?.status === 'pass' && (base.whole || (nf && nf.tests.every((t) => asked.has(t)))))) {
      const nfx = nf ? nameFilter(cfg, nf.tests.filter((t) => !asked.has(t))) : null;
      const b0 = nfx ? atN(tip, nfx, 'the target', onTarget) : onTarget();
      const byName = Boolean(nfx) && !nfOff;
      if (byName) for (const t of nfx.tests) asked.add(t);
      base = { ...b0, whole: !byName };
      log(`[engine-rules] ${engine}: the batch is red; on the target itself the check is ${base.status}${base.cached || base.allKept ? ' (a kept result)' : ''}${byName ? ' (the failing tests by name)' : ''}`);
      // A full pass on the target is the backstop for focused runs (fullEveryHours).
      if (!byName && base.status === 'pass' && sel.mode === 'full' && (base.mode || 'full') === 'full' && cfg.focus && !perPart) writeCache(root, engine, (j) => { j.lastFullAt = new Date().toISOString(); });
    }
    const no = tmoBatch ? { ...r, where: 'the batch' } : base.status !== 'pass' ? { ...base, where: 'the target itself' } : null;
    if (no) {
      raiseOn(no, tmoBatch ? 'the batch' : 'the target');
      const tmoOut = Boolean(no.timedOut);
      const fix = tmoOut ? `raise engines.${engine}.rules.timeoutMin, or make the run smaller with rules.focus (map, auto, paths)` : `fix the target, or name the inputs its tests read in studio/game.json engines.${engine}.rules.inputs`;
      const why = `the rules check ${tmoOut ? (no.notRun ? `was not run on ${no.where}` : `timed out on ${no.where}`) : `is ${no.status === 'red' ? 'red' : 'not runnable'} on ${no.where}`} (${no.why}${no.failures?.length ? `: ${no.failures.slice(0, 3).join(', ')}` : ''}), so it judges no lane: ${fix}`;
      let noJudge = null; if (tmoOut) timeoutAlert({ root, engine, train: id, no, ahead: Boolean(admit), log });
      writeCache(root, engine, (j) => { const p = j.noJudge || {}; noJudge = { n: (p.n || 0) + 1, minutes: min2((p.minutes || 0) + res.ms / 60000), since: p.since || new Date().toISOString(), why: String(no.why || '').slice(0, 200), fix, timeout: tmoOut }; j.noJudge = noJudge; });
      return { ...res, ran: false, kept: set.slice(), skipped: true, ...(tmoBatch ? {} : { calibration: no.status }), ...(tmoOut ? { timedOut: true } : {}), noJudge, why, ...(no.status === 'red' && !tmoBatch ? { redTests: (no.failures || []).slice(0, 40) } : {}) };
    }
    if (res.runs >= maxRuns) { res.why = `the rules check is red and its ${maxRuns} runs are used (STUDIO_ENGINE_RULES_MAX_RUNS): the land run decides for ${set.map((l) => l.task).join(', ')}`; break; }
    // 2.86: per part, a prefix runs only the red part's filter (the other parts were green on the whole batch).
    const redPart = perPart && r.part?.filter ? allParts.filter((p) => p.filter === r.part.filter) : sharded && r.part?.filter ? [{ filter: r.part.filter }] : null;
    const atStep = (sha, what, ps = redPart) => atN(sha, nf, what, () => at(sha, ps?.length ? ps : null, `narrowing ${ps?.length ? `part ${ps[0].filter}` : 'the batch'}`));
    // 2.96: a count ratchet (rules.ratchets) is named for what it is; it is still red and still handed back.
    const ratchet = allRatchets(cfg, r.failures || []);
    const said = ratchet ? `a count ratchet tripped (${r.failures.slice(0, 3).join(', ')}): this is not a behaviour regression; raise the count in this branch and queue again. ` : '';
    const by = nf ? 'the failing tests by name are' : 'the check is';
    // 2.90 / 2.96: suspects from engines.<x>.blame (by files, or by the names in the failure's words), else from the system
    // whose focus filter takes the failing tests. Left out at once; each is handed back only when the failing tests are
    // green without it and red with it. A wrong suspect costs one run, never a hand-back.
    const sus = suspectsOf(set, r, nf);
    const got = sus ? confirmSuspects(set, r, sus, atStep) : [];
    if (got.length) {
      for (const g of got) {
        const head = sus.kind === 'blame' && !nf ? `the rules check (${sel.command}) is red on the batch with ${g.lane.branch}: ${sus.why(g.lane)}, and the check is green without it${sus.say ? `. ${sus.say}` : ''}` : `the rules check (${sel.command}) is red on the batch with ${g.lane.branch}: ${sus.why(g.lane)}; ${by} green without it (${g.without.join(' + ') || 'the target alone'}) and red with it${sus.say ? `. ${sus.say}` : ''}`;
        res.dropped.push({ lane: g.lane, failures: r.failures || [], part: r.part?.filter || null, blame: true, ...(ratchet ? { ratchet: true } : {}), why: dropWhy(`${said}${head}`, r) });
      }
      set = set.filter((l) => !got.some((g) => g.lane.task === l.task));
      if (nf) { log(`[engine-rules] ${engine}: ${got.map((g) => g.lane.task).join(', ')} left out by name; one whole check of the lanes left decides`); onLeftOut?.(got.map((g) => g.lane)); }
      continue;
    }
    // The smallest red prefix: its last lane turns the batch red.
    const p = redPrefix(set, (h, mid) => atStep(h, `the first ${mid} lane(s)`), r);
    if (p.stuck) { res.why = `the rules check is red for ${set.map((l) => l.task).join(' + ')} and could not be narrowed: the land run decides`; break; }
    const { hi } = p;
    let { bad } = p;
    const culprit = set[hi - 1];
    const before = set.slice(0, hi - 1).map((l) => l.task);
    // A by-name red names no part: the evidence of the batch's own red is kept with it.
    if (bad.mode === 'names') bad = { ...r, failures: bad.failures?.length ? bad.failures : r.failures };
    res.dropped.push({ lane: culprit, failures: bad.failures || [], part: bad.part?.filter || null, ...(ratchet ? { ratchet: true } : {}), why: `${said}the rules check (${bad.part ? `${bad.part.command}, part ${bad.part.filter} of ${res.parts}` : sel.command}${slice ? `, slice ${slice.i} of ${slice.n}` : ''}) is red with ${culprit.branch}${before.length ? ` on top of ${before.join(' + ')}` : ''}; it is green without it${nf ? ' (the failing tests by name)' : ''}${bad.failures?.length ? `. Failing${bad.part ? ` in part ${bad.part.filter}` : ''}: ${bad.failures.slice(0, 8).join(', ')}${bad.failures.length > 8 ? ', ...' : ''}` : bad.part ? `. Part ${bad.part.filter} failed; no test name was read from its output` : ''}${bad.tail ? `\n${bad.tail.split('\n').map((x) => `  ${x}`).join('\n')}` : ''}` }); if (nf) onLeftOut?.([culprit]);
    set = set.filter((l) => l.task !== culprit.task);
    if (nf) log(`[engine-rules] ${engine}: ${culprit.task} left out by name; one whole check of the lanes left decides`);
  }
  res.kept = set;
  for (const d of res.dropped.filter((x) => x.ratchet)) { try { emitEvent({ type: 'engine.ratchet', agent: env.STUDIO_LOCK_OWNER || 'gates', track: `engine:${engine}`, task: d.lane.task, status: 'warn', msg: `${engine} rules check: a count ratchet tripped with ${d.lane.task} (${(d.failures || []).slice(0, 3).join(', ')}): raise the count in that branch`.slice(0, 400), meta: { engine, lane: d.lane.task, tests: (d.failures || []).slice(0, 10) } }); } catch { /* counted where it can be */ } }
  if ((res.green || (base?.status === 'pass' && !base.absent)) && rulesNoJudge(root, engine)) writeCache(root, engine, (j) => { delete j.noJudge; });
  if (groupSecs.size) res.groups = [...groupSecs.entries()].map(([filter, seconds]) => ({ filter, seconds }));
  if (!res.why) res.why = res.dropped.length ? `${res.dropped.length} lane(s) refused by the rules check, ${set.length} go to the land run` : `the rules check is green for ${set.map((l) => l.task).join(', ')}`;
  if (sel.mode === 'focus') res.why += ` (focus: ${res.filter})`;
  if (res.shards) res.why += ` (${res.shards.n} shard(s), ${res.shards.kept} kept${res.shards.keptOther ? `, ${res.shards.keptOther} from another tree` : ''}${res.shards.complete ? '' : '; no rules.shards.rest: not a full run'})`;
  // 2.96: what narrowing by name cost, beside the whole runs (said only when it ran).
  const mins = (ms) => Math.round(ms / 6000) / 10;
  if (res.filtered.runs) { res.runsSaid = `${res.filtered.runs} run(s) of the failing tests by name (${mins(res.filtered.ms)} min), ${res.wholeRuns.runs} whole run(s) (${mins(res.wholeRuns.ms)} min)`; log(`[engine-rules] ${engine}: rules runs: ${res.runsSaid}`); }
  try { emitEvent({ type: 'engine.rules', agent: env.STUDIO_LOCK_OWNER || 'gates', track: `engine:${engine}`, status: res.dropped.length ? 'warn' : 'ok', msg: `${engine} rules check: ${res.why}${res.runsSaid ? `; ${res.runsSaid}` : ''}`.slice(0, 400), meta: { engine, runs: res.runs, ms: res.ms, kept: set.map((l) => l.task), dropped: res.dropped.map((d) => d.lane.task), green: Boolean(res.green), mode: res.mode, why: res.selWhy, parts: res.parts, ...(perPart ? { reused: res.reused, newParts: res.newParts || 0 } : {}), splitAtOnce: res.splitAtOnce || 1, filter: res.filter, ...(res.groups ? { groups: res.groups } : {}), ...(slice ? { slice: `${slice.i}/${slice.n}` } : {}), ...(res.shards ? { shards: res.shards } : {}), ...(res.filtered.runs ? { filtered: res.filtered, whole: res.wholeRuns } : {}), ...(res.dropped.some((d) => d.ratchet) ? { ratchets: res.dropped.filter((d) => d.ratchet).map((d) => d.lane.task) } : {}), ...(measuredRuns.length ? { peakGb: Math.max(...measuredRuns.map((x) => x.peakGb)), cpuPct: Math.round(measuredRuns.reduce((a, x) => a + (x.cpuPct || 0), 0) / measuredRuns.length), minutes: Math.round(measuredRuns.reduce((a, x) => a + x.minutes, 0) * 10) / 10 } : {}) } }); } catch { /* the check's result stands without its event */ }
  return res;
}

/**
 * 2.86: what the rules check of a batch would do, run nothing (`npm run engine -- rules-plan --branch b [--branch c]`):
 * full or focus and why, the parts, which have a kept green on the target and on the batch, and the minutes their
 * recorded runs suggest (3.00: each part's median), the batch built as the train builds it. 3.00 (j): `lanes` ({ task,
 * branch, head }) and `extraFrom` in place of branches, for boarding. { engine, tip, head, parts, minutes, ... } | { error, message }.
 */
export async function rulesPlan(root, { engine = 'unity', branches = [], lanes: given = null, extraFrom = [], env = process.env } = {}) {
  const { unityTrainSettings, chainOnTarget } = await import('./unity-train.mjs');
  const s = unityTrainSettings(root, engine);
  if (s.error) return { error: s.error, message: s.message };
  if (!branches.length && !given?.length) return { error: 'usage', message: 'Which batch? Pass --branch <name> (as many as the batch has).' };
  const cfg = rulesConfig(engine, { root, env, repo: s.repo, ref: s.target });
  if (!cfg) return { error: 'no-rules', message: `No rules check is configured for ${engine} (studio/game.json engines.${engine}.rules).` };
  const tip = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.target}^{commit}`));
  if (!tip) return { error: 'no-target', message: `The ${engine} repo has no branch ${s.target}.` };
  const lanes = given ? given.slice() : [];
  for (const b of given ? [] : branches) {
    const head = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}^{commit}`));
    if (!head) return { error: 'no-branch', message: `The ${engine} repo has no branch ${b}.` };
    lanes.push({ task: b, branch: b, head });
  }
  const c = chainOnTarget(s.repo, tip, lanes, 'rules-plan', engine);
  if (c.error || !c.head) return { error: 'chain', message: `The batch could not be built: ${c.error || 'no head'}` };
  const left = [...c.conflictTarget, ...c.deferred].map((l) => `${l.branch} (${l.why})`);
  // 2.91: as the train's check: the hours owe a full run on the target alone, they do not make this one full.
  const due = fullDue(root, engine, cfg, { env, owe: true });
  const sys = cfg.focus?.auto ? autoSystems({ repo: s.repo, shas: [c.head, tip], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
  const sel = rulesSelection({ changed: changedPaths(s.repo, tip, c.head), cfg, full: Boolean(due), fullWhy: due, autoNames: sys ? sys.names : null });
  const from = [...new Set([s.folder, s.cfg.gateWorktree ? path.resolve(root, s.cfg.gateWorktree) : null, s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : null, s.repo].filter(Boolean)), ...extraFrom];
  const median = rulesMinutes(root, engine);
  const res = { engine, target: s.target, tip, head: c.head, branches: c.included.map((l) => l.branch), left, selection: { mode: sel.mode, filter: sel.filter, why: sel.why, unmapped: sel.unmapped || [], pathsHint: Boolean(sel.pathsHint) }, focusBad: cfg.focusBad || [], perPart: false, parts: [], minutes: null };
  if (sel.mode === 'focus' && (perPartOn(cfg) || cfg.shards?.keep === 'reads')) {
    res.perPart = true;
    const ctx = partContext({ repo: s.repo, cfg, names: sys?.names || [], src: from });
    const print = inputsPrint(cfg, from);
    const stats = partStats(root, engine);
    let secs = 0;
    let unknown = 0;
    const picked = selectionParts(sel, cfg);
    const mem = partMemory(root, engine, picked.map((p) => p.filter));
    const hand = Number(cfg.focus?.splitGb) > 0 ? Number(cfg.focus.splitGb) : 0;
    for (const [i, p] of picked.entries()) {
      const t = partKey(ctx, tip, p);
      const st = stats[p.filter] || null;
      const onTarget = !t.exists ? 'new in the batch: not run on the target' : keptPart(root, engine, focusPartKey(ctx, tip, p, print)) ? 'kept green' : 'runs';
      const onBatch = keptPart(root, engine, focusPartKey(ctx, c.head, p, print)) ? 'kept green' : 'runs';
      // 2.93: the target is asked only when the batch is red, so the estimate is the batch's runs.
      if (onBatch === 'runs') { const us = usualSeconds(root, engine, p.filter); if (us) secs += us; else unknown += 1; }
      res.parts.push({ filter: p.filter, target: onTarget, batch: onBatch, ...(st?.seconds ? { seconds: st.seconds } : {}), ...(mem.list[i].measured ? { gb: mem.list[i].gb } : {}), ...(mem.list[i].measured && hand && mem.list[i].gb > hand ? { overGb: hand } : {}) });
    }
    res.minutes = unknown ? null : Math.round(secs / 6) / 10;
    res.unknownRuns = unknown;
    res.memoryLine = mem.line;
  } else if (sel.mode === 'full' && cfg.shards) {
    // 2.95: a full run as shards: each shard on the target and the batch, kept or not, and its measured peak.
    const onTip = new Map(shardsState(root, engine, { repo: s.repo, cfg, sha: tip, src: from }).map((x) => [x.filter, x]));
    const onHead = shardsState(root, engine, { repo: s.repo, cfg, sha: c.head, src: from });
    let secs = 0; let unknown = 0;
    res.shards = { complete: Boolean(cfg.shards.rest), keep: cfg.shards.keep, fresh: shardsFreshDue(root, engine, cfg), list: [] };
    for (const x of onHead) {
      const t = onTip.get(x.filter);
      if (!x.kept) { const us = usualSeconds(root, engine, x.filter); if (us) secs += us; else unknown += 1; }
      res.shards.list.push({ filter: x.filter, target: !t ? 'new in the batch' : t.kept ? `kept green (${t.kept})` : 'runs', batch: x.kept ? `kept green (${x.kept})` : 'runs', ...(x.peakGb ? { peakGb: x.peakGb } : {}), ...(x.seconds ? { seconds: x.seconds } : {}) });
    }
    res.parts = res.shards.list.map((x) => ({ filter: x.filter }));
    res.minutes = unknown ? null : Math.round(secs / 6) / 10;
    res.unknownRuns = unknown;
  } else {
    // A whole run: the target's kept result (this tree, command, inputs) answers its half.
    const print = inputsPrint(cfg, from);
    const s0 = sel.mode === 'focus' ? sel : null;
    const kTip = readCache(root, engine).trees[rulesKey({ repo: s.repo, sha: tip, cfg, sel: s0, print })];
    const kHead = readCache(root, engine).trees[rulesKey({ repo: s.repo, sha: c.head, cfg, sel: s0, print })];
    const runs = kHead && ['pass', 'red'].includes(kHead.status) ? 0 : 1;
    res.targetKept = kTip?.status === 'pass';
    res.batchKept = Boolean(kHead && ['pass', 'red'].includes(kHead.status));
    res.parts = (Array.isArray(sel.parts) ? sel.parts : [{ filter: sel.filter || '(all)' }]).map((p) => ({ filter: p.filter }));
    res.minutes = median === null ? null : Math.round(runs * median * 10) / 10;
    res.runs = runs;
  }
  res.median = median;
  return res;
}

export function rulesPlanText(r) {
  const sel = r.selection;
  const L = [`Rules check plan for ${r.branches.join(' + ') || 'no branch'} on ${r.target} at ${short(r.tip)}: ${sel.mode}${sel.mode === 'focus' ? ` (${sel.filter.slice(0, 200)})` : ''}`, `  why: ${sel.why}`];
  for (const b of r.focusBad) L.push(`  setting problem: ${b}`);
  if (r.left.length) L.push(`  not in this batch: ${r.left.join('; ')}`);
  if (r.shards) {
    L.push(`  a full run as ${r.shards.list.length} shard(s) (rules.shards, keep "${r.shards.keep}")${r.shards.complete ? ' with rules.shards.rest: a full run' : ': rules.shards has no rest, so this is NOT a full run (a test no shard filter matches does not run; the land run is not told full and the owed full run stays owed)'}${r.shards.fresh ? `; this run reuses no green from another tree (${r.shards.fresh})` : ''}:`);
    for (const x of r.shards.list) L.push(`    ${x.filter}: target ${x.target}; batch ${x.batch}${x.seconds ? `; last ${Math.round(x.seconds / 6) / 10} min` : ''}${x.peakGb ? `; measured peak ${x.peakGb} GB` : '; peak not measured'}`);
    L.push(`  expected: ${r.minutes === null ? `unknown (${r.unknownRuns} shard run(s) with no recorded time)` : `about ${r.minutes} min`} of rules check before the land run`);
  } else if (r.perPart) {
    L.push(`  parts (${r.parts.length}), results kept per part:`);
    for (const p of r.parts) L.push(`    ${p.filter}: target ${p.target}; batch ${p.batch}${p.seconds ? `; last ${Math.round(p.seconds / 6) / 10} min` : ''}${p.gb ? `; peak ${p.gb} GB` : ''}${p.overGb ? ` (over the ${p.overGb} GB a part is planned for: rules.focus.splitGb)` : ''}`);
    if (r.memoryLine) L.push(`  memory: ${r.memoryLine}`);
    L.push(`  expected: ${r.minutes === null ? `unknown (${r.unknownRuns} part run(s) with no recorded time)` : `about ${r.minutes} min`} of rules check before the land run`);
  } else {
    L.push(`  ${r.parts.length > 1 ? `parts (${r.parts.length}): ${r.parts.map((p) => p.filter).join(', ')}` : 'one run per commit'}; batch: ${r.batchKept ? 'kept result' : 'runs'}; target (asked only if the batch is red): ${r.targetKept ? 'kept green' : 'runs'}`);
    L.push(`  expected: ${r.minutes === null ? 'unknown (no recorded run yet)' : `about ${r.minutes} min (${r.runs} run(s) at the ${r.median} min median of recorded runs)`}`);
  }
  L.push('  (nothing was run; a red batch adds runs on the target and to find the branch)');
  return L.join('\n');
}

/** The command line. Not top-level await: unity-train.mjs imports this module, so that left evaluation unsettled (node exit 13). */
async function cli(argv) {
  const flag = flagOf(argv);
  const engine = flag('engine') || 'unity';
  const root = mainRoot();
  const { unityTrainSettings } = await import('./unity-train.mjs');
  const s = unityTrainSettings(root, engine);
  if (s.error) { console.error(`[engine-rules] ${s.message}`); return 1; }
  const ref = flag('ref') || s.target;
  // 2.86: `plan --branch b [--branch c] [--json]`: what the check of that batch would do; runs nothing.
  if (argv[0] === 'plan') {
    const branches = argv.flatMap((a, i) => (a === '--branch' && argv[i + 1] ? [argv[i + 1]] : []));
    const r = await rulesPlan(root, { engine, branches });
    if (argv.includes('--json')) console.log(JSON.stringify(r));
    else console.log(r.error ? r.message : rulesPlanText(r));
    return r.error ? 1 : 0;
  }
  const cfg = rulesConfig(engine, { root, repo: s.repo, ref: s.target });
  if (argv[0] === 'show' || !cfg) {
    if (!cfg) { console.log(`[engine-rules] ${engine}: no rules check (set studio/game.json "engines": { "${engine}": { "rules": "<command>" } }; the owner's file)`); return 0; }
    const vars = Object.keys(cfg.env || {});
    console.log(`[engine-rules] ${engine}: ${cfg.command} (${cfg.source}); inputs: ${cfg.inputs.join(', ') || 'none'}; up to ${cfg.timeoutMin} min; median of recorded runs: ${rulesMinutes(root, engine) ?? 'none yet'} min`);
    // Variable names only: their values may be private.
    console.log(`[engine-rules] env: ${vars.join(', ') || 'none'}; paths: ${cfg.paths.join(', ') || 'the whole tree'}; large files: ${cfg.lfs ? 'checked out' : 'skipped'}; share: ${cfg.share.join(', ') || 'none'}`);
    console.log(`[engine-rules] focus: ${cfg.focus ? `${cfg.focus.test} with ${cfg.focus.map.length} map entr${cfg.focus.map.length === 1 ? 'y' : 'ies'}${cfg.focus.smoke ? `, smoke ${cfg.focus.smoke}` : ''}; a full run every ${cfg.focus.fullEveryHours} h (last full pass: ${readCache(root, engine).lastFullAt || 'none'})` : 'off (every run is the full command)'}`);
    for (const a of autosOf(cfg.focus?.auto)) console.log(`[engine-rules] auto: systems are ${[a.root ? `the folders under ${a.root}` : '', a.from ? `the names that fit ${a.from}` : ''].filter(Boolean).join(' and ')}; paths ${a.paths.join(', ')}; filter ${a.filter}${Object.keys(a.filters).length ? `; ${Object.keys(a.filters).length} filter(s) by name` : ''}${a.inputs.length ? `; inputs ${a.inputs.join(', ')}` : ''}`);
    if (cfg.focus?.shared) console.log(`[engine-rules] shared (every part reads them; a change runs in full): ${cfg.focus.shared.join(', ')}`);
    for (const b of cfg.focusBad || []) console.log(`[engine-rules] ${b}`);
    if (cfg.peakIgnored) console.log('[engine-rules] rules.peak is no longer read: every run is sampled');
    // 2.96: a batch bigger than rules.maxLanes costs the slices and then one more whole run.
    const bm = Number(s.cfg.batchMax);
    if (cfg.maxLanes > 0 && bm > cfg.maxLanes) console.log(`[engine-rules] WARNING: engines.${engine}.batchMax ${bm} is above rules.maxLanes ${cfg.maxLanes}: a batch that big is checked in slices and then once more as a whole (one more whole run) before the land run is told the rules are green. Set batchMax to ${cfg.maxLanes} or raise maxLanes.`);
    console.log(`[engine-rules] narrowing a red: ${cfg.byName ? `the failing tests by name (rules.byName: ${cfg.byName.each} joined by ${cfg.byName.join})` : 'whole runs (rules.byName is off or rules.focus.test is not set)'}${cfg.ratchets?.length ? `; ${cfg.ratchets.length} count ratchet(s) (rules.ratchets)` : ''}`);
    // 2.97: how a red rules.first is narrowed: by the blame entries with names that match its filter, else by its own words.
    const fv = cfg.first?.filter.replace(/^\s*\w+\s*!?[=~]\s*/, '');
    const fe = cfg.first ? cfg.blame.filter((b) => b.names && (b.re.test(fv) || b.test.replace(/\\(.)/g, '$1').includes(fv))) : [];
    if (cfg.first) console.log(`[engine-rules] rules.first ${cfg.first.filter}: ${fe.length ? fe.map((b) => `blame entry test ${b.test}, names ${b.names.source}, touches ${b.touches.join(', ')}`).join('; ') : `a red first test is narrowed by the words of its failure (a name only one lane changes), then by search; an engines.${engine}.blame entry with test, names and touches makes it exact (docs/NATIVE-ENGINE.md, blame by the failure's own words)`}`);
    if (cfg.focus) console.log(`[engine-rules] ignore: ${cfg.focus.ignore.length ? cfg.focus.ignore.map((p) => { try { new RegExp(p); return p; } catch { return `${p} (not a valid regex: skipped)`; } }).join(', ') : 'none'}`);
    // 2.96 (a): measured cost per kind (rules commands and land runs: the number a land script's own wait can use).
    for (const l of costLines(root, engine)) console.log(`[engine-rules] ${l}`);
    // 2.98: the daily full land run's back-off and the parts green so far.
    { const fl = (await import('./unity-train.mjs')).fullLandLine(root, engine); if (fl) console.log(`[engine-rules] ${fl}`); }
    for (const l of partLines(root, engine)) console.log(`[engine-rules] ${l}`);
    for (const l of slowLines(root, engine)) console.log(`[engine-rules] running slow: ${l}`);
    for (const l of hangLines(root, engine)) console.log(`[engine-rules] ${l}`);
    // 2.97: the check ahead: on or off, and its last outcome (started, kept, dropped, or why it did not start).
    const al = (await import('./rules-ahead.mjs')).aheadLast(root, engine);
    console.log(`[engine-rules] check ahead (rules.ahead): ${cfg.ahead ? 'on' : 'off'}; last: ${al ? `${al.outcome === 'not-started' ? `did not start: ${al.why}` : `${al.outcome}${al.why ? ` (${al.why})` : ''}`}, train ${al.train || '?'}, ${String(al.at).slice(0, 16)}${al.lent ? `; last lent ${al.lent.shards} shard green(s) to train ${al.lent.to}, which checked another tree` : ''}` : 'none yet'}`);
    if (cfg.shards) {
      const fresh = shardsFreshDue(root, engine, cfg);
      console.log(`[engine-rules] shards: a full run is one command per shard (${cfg.shards.test}); ${cfg.shards.rest ? `rest ${cfg.shards.rest}: a sharded run is a full run` : 'no rest: a sharded run is NOT a full run (a test no shard filter matches never runs), so it never tells the land run STUDIO_RULES_MODE=full and never counts as the owed full run; set rules.shards.rest'}; keep "${cfg.shards.keep}"${cfg.shards.keep === 'reads' ? ` (a run that reuses nothing from another tree at least every ${cfg.shards.freshEveryHours} h; ${fresh ? `due: ${fresh}` : `last ${readCache(root, engine).shardsFreshAt}`})` : ' (a green is kept for the exact tree it ran on)'}`);
      if (cfg.shards.keep === 'reads') {
        const sh = cfg.shards; const rd = Object.keys(sh.reads);
        console.log(`[engine-rules] shard keys: ${sh.looseRestOnly.length ? `${sh.looseRestOnly.length} looseRestOnly pattern(s) move only the whole-tree shards` : 'no looseRestOnly'}; ${rd.length ? `own reads for ${rd.join(', ')}` : 'the whole-tree shards read the whole tree'}; rules.focus.ignore ${sh.ignore ? 'moves no shard (rules.shards.ignore)' : 'moves the whole-tree shards'}`);
        if (!sh.ignore && cfg.focus?.ignore?.length) console.log(`[engine-rules] the whole-tree shards (smoke, rest, listed filters) run again when only rules.focus.ignore files change. If no rules test reads those files, set engines.${engine}.rules.shards.ignore to true and such a change runs no shard (docs/ENGINE-TRACKS.md).`);
      }
      const tipS = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.target}^{commit}`));
      if (tipS) for (const x of shardsState(root, engine, { repo: s.repo, cfg, sha: tipS, src: [s.folder, s.repo].filter(Boolean) })) console.log(`[engine-rules]   shard ${x.filter}: ${x.kept ? `kept green on ${s.target} (${x.kept})` : `no kept green on ${s.target}: it would run again: ${x.why}`}; ${x.peakGb ? `measured peak ${x.peakGb} GB` : 'peak not measured'}`);
    }
    return 0;
  }
  const sha = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`));
  if (!sha) { console.error(`[engine-rules] ${ref} is not a branch or commit of the ${engine} repo (${s.repo})`); return 1; }
  const tip = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.target}^{commit}`));
  // 2.93: as the train's check, the hours owe the full run to the train; only --full or STUDIO_ENGINE_RULES_FULL make this one full.
  const due = fullDue(root, engine, cfg, { full: argv.includes('--full'), owe: true });
  const sys = cfg.focus?.auto ? autoSystems({ repo: s.repo, shas: [sha, tip], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }) : null;
  const sel = rulesSelection({ changed: tip ? changedPaths(s.repo, tip, sha) : null, cfg, full: Boolean(due), fullWhy: due, autoNames: sys ? sys.names : null });
  for (const b of sel.ignoreBad || []) console.error(`[engine-rules] ${engine}: rules.focus.ignore pattern ${JSON.stringify(b).slice(0, 120)} is not a valid regex; skipped`);
  const log = (m) => console.error(m);
  const res = outsideTrain(root, engine, () => (sel.mode === 'full' && cfg.shards ? shardsRun : runRulesAt)({ engine, repo: s.repo, sha, cfg, sel, from: [s.folder, s.repo].filter(Boolean), root, id: 'cli', log, useCache: !argv.includes('--fresh') }), { log });
  if (argv.includes('--json')) console.log(JSON.stringify({ ...res, mode: res.shards ? res.mode : sel.mode, filter: sel.filter.slice(0, 300) }));
  else {
    console.log(`[engine-rules] ${res.status.toUpperCase()} ${engine} at ${short(sha)} (${res.shards ? `${res.mode}, ${res.shards.n} shard(s), ${res.shards.kept} kept` : sel.mode}${sel.filter ? `: ${sel.filter.slice(0, 300)}` : ''}): ${res.why}${res.cached ? ' (kept result for this tree)' : ''}`);
    if (res.failures?.length) console.log(`[engine-rules] failing: ${res.failures.join(', ')}`);
    if (res.tail) console.log(`[engine-rules] its last lines:\n${res.tail}`);
  }
  return res.status === 'pass' ? 0 : res.status === 'red' ? 1 : 3;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  cli(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`[engine-rules] ${e?.stack || e}`); process.exit(1); });
}
