/**
 * harness/play-auto.mjs: engines.<x>.play.focus.auto, the Play test filter worked out from the studio's module
 * manifests, for any engine. A manifest (play.focus.auto.manifests, a glob) declares a module: its folder holds the
 * module's files, nameRe gives its name, refsRe the modules it references, testsRe marks a test module. For changed paths
 * the filter names the test modules that reach (reference, at any depth) the changed modules. Cost cap: past the smoke's
 * minutes + 3 the full stage runs, with the reason. A filter over maxFilterChars (7000) is regrouped by namespace prefix.
 * A path no module folder holds is never dropped: it is listed as unmatched and play.focus.unmatched decides.
 */
import fs from 'node:fs';
import path from 'node:path';
import { globRe } from './merge-lane.mjs';
import { PLAY_FILTER_SAFE } from './engine-steps.mjs';
import { playFocusConfig, playSelection } from './engine-rules.mjs';
import { filterMinutes } from './rules-times.mjs';
import { median } from './helpers.mjs';

export const MAX_FILTER_CHARS = 7000;
export const COST_CAP_MIN = 3;
const SKIP_DIRS = new Set(['node_modules', '.git']);
const WALK_MAX = 200000;

const re = (s, flags = '') => { if (typeof s !== 'string' || !s) return null; try { return new RegExp(s, flags); } catch { return null; } };

/** engines.<x>.play.focus.auto, checked: null when absent or false, else { manifests, nameRe, refsRe, testsRe, ... }. */
export function autoPlayConfig(cfg = {}) {
  const a = cfg?.play?.focus?.auto;
  if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.manifests !== 'string' || !a.manifests.trim()) return null;
  return {
    manifests: a.manifests.trim().replace(/\\/g, '/'),
    nameRe: re(a.nameRe), refsRe: re(a.refsRe, 'g'), testsRe: re(a.testsRe),
    filter: typeof a.filter === 'string' && a.filter.includes('{name}') ? a.filter : '{name}',
    maxFilterChars: Number(a.maxFilterChars) > 0 ? Math.floor(Number(a.maxFilterChars)) : MAX_FILTER_CHARS,
    costCapMin: typeof a.costCapMin === 'number' && a.costCapMin >= 0 ? a.costCapMin : COST_CAP_MIN,
  };
}

/** The manifests under `dir` whose repo path matches the glob: [{ path, text }] (dot folders and node_modules skipped). */
export function readManifests(dir, glob) {
  const want = globRe(glob);
  const found = [];
  const stack = [''];
  let seen = 0;
  while (stack.length && seen < WALK_MAX) {
    const rel = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      seen += 1;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) stack.push(p); continue; }
      if (!e.isFile() || !want.test(p)) continue;
      try { found.push({ path: p, text: fs.readFileSync(path.join(dir, p), 'utf8') }); } catch { /* unreadable */ }
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** The references one manifest names: every refsRe match's first group, split on quotes, commas and spaces. */
function refsOf(text, refsRe) {
  if (!refsRe) return [];
  const outList = [];
  for (const m of String(text).matchAll(refsRe)) for (const x of String(m[1] ?? '').split(/[\s,"'[\]]+/)) if (x) outList.push(x);
  return outList;
}

/**
 * The module graph: { modules: Map name -> { folder, refs, test }, reach: Map test module -> Set of modules it reaches }.
 * A module's folder is its manifest's folder; nameRe's first group names it (else the manifest's file name).
 */
export function moduleGraph(manifests = [], auto) {
  const modules = new Map();
  for (const m of manifests) {
    const p = String(m.path).replace(/\\/g, '/');
    const k = p.lastIndexOf('/');
    const name = (auto.nameRe && auto.nameRe.exec(m.text)?.[1]) || p.slice(k + 1).replace(/\.[^.]*$/, '');
    if (modules.has(name)) continue;
    const test = Boolean(auto.testsRe && (auto.testsRe.test(m.text) || auto.testsRe.test(name)));
    modules.set(name, { folder: k >= 0 ? p.slice(0, k) : '', refs: refsOf(m.text, auto.refsRe).filter((r) => r !== name), test });
  }
  const reach = new Map();
  for (const [name, mod] of modules) {
    if (!mod.test) continue;
    const seen = new Set([name]);
    const todo = [...mod.refs];
    while (todo.length) {
      const r = todo.pop();
      if (seen.has(r) || !modules.has(r)) continue;
      seen.add(r);
      todo.push(...modules.get(r).refs);
    }
    reach.set(name, seen);
  }
  return { modules, reach };
}

/** The module whose folder holds a path (the deepest folder wins), or null. */
export function moduleOf(p, modules) {
  let best = null;
  let len = -1;
  for (const [name, m] of modules) {
    const hit = m.folder === '' || p === m.folder || p.startsWith(`${m.folder}/`);
    if (hit && m.folder.length > len) { best = name; len = m.folder.length; }
  }
  return best;
}

/** The selection of changed paths: { tests, modules, unmatched, untested } (test module names, sorted). */
export function autoTests(changed = [], graph) {
  const modules = new Set();
  const unmatched = [];
  for (const p of changed) {
    const m = moduleOf(String(p).replace(/\\/g, '/'), graph.modules);
    if (m) modules.add(m); else unmatched.push(p);
  }
  const tests = new Set();
  const untested = [];
  for (const m of modules) {
    const by = [...graph.reach].filter(([, set]) => set.has(m)).map(([t]) => t);
    if (!by.length) untested.push(m);
    for (const t of by) tests.add(t);
  }
  return { tests: [...tests].sort(), modules: [...modules].sort(), unmatched, untested };
}

/** Does a filter term cover a test name (the same name, or a namespace prefix of it)? */
export const covers = (term, name) => name === term || name.startsWith(`${term}.`);

/**
 * Tokens regrouped by namespace prefix so the joined filter stays within `limit`: the deepest prefix depth that fits.
 * { tokens, depth } or null when even the first namespace part does not fit. Every input token stays covered.
 */
export function groupByNamespace(tokens = [], { limit = MAX_FILTER_CHARS, join = ';' } = {}) {
  const deepest = Math.max(1, ...tokens.map((t) => t.split('.').length));
  for (let depth = deepest - 1; depth >= 1; depth -= 1) {
    const grouped = [...new Set(tokens.map((t) => t.split('.').slice(0, depth).join('.')))].sort();
    if (grouped.join(join).length <= limit) return { tokens: grouped, depth };
  }
  return null;
}

/** The minutes a list of test modules costs: recorded fixtures, unknown modules at the median of the known ones. */
export function testsMinutes(tests = [], fixtures = []) {
  const known = new Map();
  for (const t of tests) { const m = filterMinutes(t, fixtures); if (m != null) known.set(t, m); }
  if (!known.size) return { minutes: null, unknown: tests.length };
  const med = median([...known.values()]);
  const minutes = tests.reduce((n, t) => n + (known.has(t) ? known.get(t) : med), 0);
  return { minutes: Math.round(minutes * 10) / 10, unknown: tests.length - known.size };
}

/**
 * The filter for a set of test tokens: the cost cap, the length limit (namespace regrouping) and the command-line
 * safety. { mode: 'focus', filter, tokens, minutes?, grouped?, why } or { mode: 'full', why }.
 */
export function finishFilter(tokens, { smoke = '', join = ';', fixtures = null, auto } = {}) {
  const list = [...new Set(tokens)].filter(Boolean);
  if (!list.length) return { mode: 'full', filter: '', why: 'play.focus.auto selects no test' };
  const cost = testsMinutes(list.filter((t) => t !== smoke), fixtures || []);
  const smokeMin = smoke ? filterMinutes(smoke, fixtures || []) || 0 : 0;
  if (cost.minutes != null && cost.minutes > smokeMin + auto.costCapMin) {
    const why = `play.focus.auto selects ${list.length} test module(s), about ${cost.minutes} min, over the smoke's ${smokeMin} min`
      + ` + ${auto.costCapMin}: the full stage runs`;
    return { mode: 'full', filter: '', minutes: cost.minutes, why };
  }
  let use = list;
  let grouped = null;
  if (use.join(join).length > auto.maxFilterChars) {
    grouped = groupByNamespace(use, { limit: auto.maxFilterChars, join });
    const why = `the play.focus.auto filter is over ${auto.maxFilterChars} characters even grouped by namespace: the full stage runs`;
    if (!grouped) return { mode: 'full', filter: '', why };
    use = grouped.tokens;
  }
  const filter = use.join(join);
  if (!PLAY_FILTER_SAFE.test(filter)) {
    const why = `refused the play.focus.auto filter "${filter.slice(0, 120)}": a character may not reach the land command`;
    return { mode: 'full', filter: '', refused: true, why };
  }
  const lim = auto.maxFilterChars;
  const g = grouped ? `; ${list.length} tests grouped by namespace (depth ${grouped.depth}) to stay within ${lim} chars` : '';
  const m = cost.minutes == null ? '' : `; about ${cost.minutes} min${cost.unknown ? ` (${cost.unknown} unknown at the median)` : ''}`;
  const more = { ...(cost.minutes == null ? {} : { minutes: cost.minutes }), ...(grouped ? { grouped: true } : {}) };
  return { mode: 'focus', filter, tokens: use, ...more, why: `play.focus.auto: ${list.length} test module(s)${g}${m}` };
}

/**
 * play.focus.auto for changed paths: { mode, filter, tests, modules, unmatched, why } or null when not configured.
 * `manifests` ([{ path, text }]) or `dir` (read with the glob). unmatched: the paths in no module folder and the modules
 * no test reaches; with `unmatchedRule` "full" any of them makes the stage full, "smoke" adds the smoke filter.
 */
export function autoFilter({ changed = [], cfg = {}, dir = null, manifests = null, fixtures = null, unmatchedRule = 'smoke' } = {}) {
  const auto = autoPlayConfig(cfg);
  if (!auto) return null;
  const pf = playFocusConfig(cfg);
  const join = pf?.join || (typeof cfg?.play?.focus?.join === 'string' && cfg.play.focus.join) || ';';
  const smoke = pf?.smoke || (typeof cfg?.play?.focus?.smoke === 'string' ? cfg.play.focus.smoke.trim() : '');
  const graph = moduleGraph(Array.isArray(manifests) ? manifests : dir ? readManifests(dir, auto.manifests) : [], auto);
  const sel = autoTests(changed, graph);
  const gaps = [...sel.unmatched, ...sel.untested.map((m) => `module ${m} (no test module reaches it)`)];
  const base = { tests: sel.tests, modules: sel.modules, unmatched: sel.unmatched, untested: sel.untested };
  const named = gaps.slice(0, 3).join(', ');
  if (gaps.length && unmatchedRule === 'full') {
    const why = `play.focus.auto: ${gaps.length} unmatched (${named}) and play.focus.unmatched is "full"`;
    return { ...base, mode: 'full', filter: '', why };
  }
  if (gaps.length && !smoke && !sel.tests.length) {
    const why = `play.focus.auto: ${gaps.length} unmatched (${named}) and no smoke filter: the full stage runs`;
    return { ...base, mode: 'full', filter: '', why };
  }
  const tokens = sel.tests.map((t) => auto.filter.split('{name}').join(t));
  if (gaps.length && smoke) tokens.push(smoke);
  const r = finishFilter(tokens, { smoke, join, fixtures, auto });
  const said = gaps.length ? `; ${gaps.length} unmatched${smoke ? ' (smoke filter added)' : ' (no smoke filter)'}: ${named}` : '';
  return { ...base, ...r, why: `${r.why}${said}` };
}

/**
 * The Play selection with play.focus.auto: playSelection's result when it is already a focus without gaps, a skip, a
 * requested full run, or auto is not set; else the paths no play.focus.map entry took go to the module graph and the
 * filters are joined. The hand-written map wins over the generator.
 */
export function autoPlaySelection(o = {}) {
  const { changed = [], cfg = {}, full = false, fullWhy = '', fixtures = null, dir = null, manifests = null } = o;
  const sel = playSelection({ changed, cfg, full, fullWhy, fixtures });
  if (full || !autoPlayConfig(cfg) || !Array.isArray(changed) || sel.mode === 'skip') return sel;
  const pf = playFocusConfig(cfg);
  const gaps = sel.unmatchedAll?.length ? sel.unmatchedAll : !pf ? changed : [];
  if (!gaps.length) return sel;
  const a = autoFilter({ changed: gaps, cfg, dir, manifests, fixtures, unmatchedRule: pf?.unmatched || 'smoke' });
  if (!a || a.mode !== 'focus') return a ? { ...sel, auto: a, why: `${sel.why}; ${a.why}` } : sel;
  const rest = changed.filter((p) => !gaps.includes(p));
  const restSel = rest.length && pf ? playSelection({ changed: rest, cfg, fixtures }) : null;
  if (restSel && restSel.mode === 'full') return { ...sel, auto: a };
  const join = pf?.join || ';';
  const auto = autoPlayConfig(cfg);
  const tokens = [...(restSel?.filter ? restSel.filter.split(join) : []), ...a.filter.split(join)].map((t) => t.trim());
  const r = finishFilter(tokens, { smoke: pf?.smoke || '', join, fixtures, auto });
  return { ...r, auto: a, why: `${restSel ? `${restSel.why}; ` : ''}${a.why}${r.grouped ? `; ${r.why}` : ''}` };
}
