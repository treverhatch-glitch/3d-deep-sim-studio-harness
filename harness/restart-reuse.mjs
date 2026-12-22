/**
 * harness/restart-reuse.mjs — what a restarted train may keep from the batch it came from, and the compile key. Pure: no
 * file, git or clock; the callers (train-restart.mjs, compile-reuse.mjs) read the facts and act.
 * A restart may keep a parent's green only when it is proven shrink-only from recorded lane heads: the same target, every
 * lane of it in the parent at the same head, and at least one parent lane removed. A green part is kept when its read
 * set misses every file the removed lanes changed; a part with no read set (an empty include list too) reads everything,
 * so any removed change makes it run again. An unreadable pattern counts as no read set. Failing tests on the new tip
 * always run again. Any added or changed lane turns reuse off (non_shrink_restart).
 * The compile key is "tree|engine version|sorted defines"; a missing field is a typed failure, never an empty key part.
 */

export const KINDS = Object.freeze(['rules', 'land', 'play']);
export const MODEL_LABEL = 'modelled from recorded part times';
const HEX = /^[0-9a-f]{7,64}$/i;

const laneList = (x) => (Array.isArray(x?.lanes) ? x.lanes : []).map((l) => ({ task: String(l?.task || ''), head: String(l?.head || '') }));
const byKind = (f) => Object.fromEntries(KINDS.map((k) => [k, f(k)]));

/**
 * The shape of a restart from recorded heads. parent / current: { target, lanes: [{ task, head }] }. { reuse, reason, removed,
 * added, changed }; reason is shrink_only, same_batch, off, no_parent, heads_unrecorded, target_unrecorded, target_moved
 * or non_shrink_restart.
 */
export function restartShape({ parent = null, current = null, on = true } = {}) {
  const no = (reason, extra = {}) => ({ reuse: false, reason, removed: [], added: [], changed: [], ...extra });
  if (!on) return no('off');
  if (!parent || !laneList(parent).length) return no('no_parent');
  const p = laneList(parent);
  const c = laneList(current);
  if (![...p, ...c].every((l) => l.task && HEX.test(l.head))) return no('heads_unrecorded');
  if (!HEX.test(String(parent.target || '')) || !HEX.test(String(current?.target || ''))) return no('target_unrecorded');
  if (parent.target !== current.target) return no('target_moved');
  const ph = new Map(p.map((l) => [l.task, l.head]));
  const added = c.filter((l) => !ph.has(l.task)).map((l) => l.task);
  const changed = c.filter((l) => ph.has(l.task) && ph.get(l.task) !== l.head).map((l) => l.task);
  if (added.length || changed.length) return no('non_shrink_restart', { added, changed });
  const now = new Set(c.map((l) => l.task));
  const removed = p.filter((l) => !now.has(l.task));
  return { reuse: true, reason: removed.length ? 'shrink_only' : 'same_batch', removed, added: [], changed: [] };
}

/** A pattern as a RegExp (a string is a regex source), or null when it cannot be read. */
export function patternOf(x) {
  if (x instanceof RegExp) return x;
  if (typeof x !== 'string' || !x) return null;
  try { return new RegExp(x); } catch { return null; }
}
const anyMatch = (res, f) => res.some((re) => re.test(f));

/**
 * Does a part read any of `files`? reads: null (everything) or { include: [pattern] | null, exclude: [pattern], loose }.
 * include null or [] without loose reads everything but `exclude`. loose: also every file isLoose says no part owns.
 * { touched, hits, why }.
 */
export function readsTouched(reads, files = [], isLoose = () => false) {
  const list = [...new Set(files)];
  if (!list.length) return { touched: false, hits: [], why: '' };
  if (!reads || typeof reads !== 'object') return { touched: true, hits: list.slice(0, 5), why: 'no read set: reads everything' };
  const raw = [...(reads.include || []), ...(reads.exclude || [])];
  const bad = 'a read pattern cannot be read: reads everything';
  if (raw.some((x) => !patternOf(x))) return { touched: true, hits: list.slice(0, 5), why: bad };
  const inc = (reads.include || []).map(patternOf);
  const exc = (reads.exclude || []).map(patternOf);
  const all = inc.length === 0 && !reads.loose;
  const hits = list.filter((f) => !anyMatch(exc, f) && (all || anyMatch(inc, f) || (reads.loose && isLoose(f))));
  return { touched: hits.length > 0, hits: hits.slice(0, 5), why: hits.length ? (all ? 'reads everything' : 'reads a changed file') : '' };
}

/** A loose-file test: f matches no part's own include patterns and none of notLoose. */
export function looseTest(parts = [], notLoose = []) {
  const owned = parts.flatMap((p) => (p.reads?.include || []).map(patternOf)).filter(Boolean);
  const not = notLoose.map(patternOf).filter(Boolean);
  return (f) => !anyMatch(owned, f) && !anyMatch(not, f);
}

/**
 * Which parent parts a restart keeps. shape: restartShape's. parts: [{ id, kind, status, reads, tests? }]. removedFiles: the
 * files the removed lanes changed; filesComplete false (a lane's files unknown) keeps nothing. failing: test names or part
 * ids red on the new tip. notLoose: patterns of files no part reads as loose. { reuse, reason, kept, rerun, why }.
 */
export function computeReusableParts({ shape, parts = [], removedFiles = [], filesComplete = true, failing = [], notLoose = [] } = {}) {
  const kept = byKind(() => []);
  const rerun = byKind(() => []);
  const why = {};
  const put = (p, list, w) => { (list[KINDS.includes(p.kind) ? p.kind : 'rules']).push(p.id); if (w) why[p.id] = w; };
  const off = !shape?.reuse ? shape?.reason || 'no_parent' : !filesComplete ? 'removed_files_unknown' : '';
  if (off) { for (const p of parts) put(p, rerun, off); return { reuse: false, reason: off, kept, rerun, why }; }
  const isLoose = looseTest(parts, notLoose);
  const red = new Set(failing);
  for (const p of parts) {
    const t = readsTouched(p.reads, removedFiles, isLoose);
    if (!['pass', 'green'].includes(p.status)) put(p, rerun, `not green in the parent (${p.status || 'no result'})`);
    else if (red.has(p.id) || (p.tests || []).some((n) => red.has(n))) put(p, rerun, 'a failing test on the new tip');
    else if (t.touched) put(p, rerun, `${t.why}: ${t.hits.join(', ')}`);
    else put(p, kept, '');
  }
  return { reuse: true, reason: shape.reason, kept, rerun, why };
}

/** The restart_reuse signal's meta (counts and ids, at most 20 re-run ids per kind). */
export function restartReuseMeta({ engine, train, parent, plan, removedLanes = [], carried = null }) {
  const n = (o) => byKind((k) => (o?.[k] || []).length);
  return {
    engine, train, parent: parent || null, reuse: Boolean(plan?.reuse), reason: plan?.reason || 'no_parent',
    kept: n(plan?.kept), rerun: n(plan?.rerun), rerunParts: byKind((k) => (plan?.rerun?.[k] || []).slice(0, 20)),
    removedLanes: removedLanes.map((l) => (typeof l === 'string' ? l : l.task)),
    ...(carried === null ? {} : { carried }),
  };
}

/**
 * What the kept parts would have cost, modelled from recorded part times (seconds by id): the summed seconds not run and
 * the longest part left to run. Never a measurement.
 */
export function modelledSaving(plan, seconds = {}) {
  const s = (ids) => ids.map((id) => Number(seconds[id]) || 0);
  const kept = KINDS.flatMap((k) => s(plan?.kept?.[k] || []));
  const left = KINDS.flatMap((k) => s(plan?.rerun?.[k] || []));
  return { label: MODEL_LABEL, keptSeconds: kept.reduce((a, b) => a + b, 0), rerunLongestSeconds: Math.max(0, ...left) };
}

/**
 * The read set of one rules part from the rules settings (studio/game.json engines.<x>.rules, or rulesConfig's result):
 * a whole-tree part (the smoke filter, rules.shards.filters or .rest) its rules.shards.reads patterns, else everything; a
 * mapped part its focus.map patterns (a filter with groups, "Cat=$1": those of `files`, the removed ones, that give it), its
 * focus.auto paths, focus.shared and the loose files; an unknown filter everything (less focus.ignore: shards.ignore).
 */
export function partReadsOf(rules = {}, filter = '', files = []) {
  const f = rules?.focus || {};
  const sh = rules?.shards || {};
  const exclude = sh.ignore ? [...(f.ignore || [])] : [];
  const sr = sh.reads && typeof sh.reads === 'object' ? sh.reads : {};
  const whole = filter === f.smoke || filter === sh.rest || (sh.filters || []).includes(filter);
  if (whole) {
    const own = sr[filter] || (filter === f.smoke && sr.smoke) || (filter === sh.rest && sr.rest) || null;
    return own ? { include: [].concat(own), exclude, loose: false } : (exclude.length ? { include: [], exclude, loose: false } : null);
  }
  const inc = (f.map || []).flatMap((m) => mapReads(m, filter, files));
  for (const a of [].concat(f.auto || [])) {
    const name = autoName(a, filter);
    if (name) for (const p of a.paths || []) inc.push(`^${esc(String(p).split('{name}').join(name))}`);
  }
  if (!inc.length) return null;
  for (const s of f.shared || []) inc.push(`^${esc(String(s))}`);
  return { include: inc, exclude, loose: true };
}

const GROUPS = /\$([1-9])/g;
const NO_FILE = '(?!)';
/** The filter a map entry gives a file, '' for none (engine-rules.mjs mapFilterOf's rule: a group it names is a plain name). */
function filterOf(m, file) {
  const g = typeof m?.filter === 'string' ? patternOf(m.match)?.exec(file) : null;
  if (!g || [...m.filter.matchAll(GROUPS)].some(([, k]) => !/^[A-Za-z0-9._-]*$/.test(g[Number(k)] ?? ''))) return '';
  return m.filter.replace(GROUPS, (_, k) => g[Number(k)] ?? '');
}
/** Every filter a map gives a file, each once: [] when no entry takes it (engine-rules.mjs focusFilters for one path, map only). */
export const mapFiltersOf = (map, file) => [...new Set((map || []).map((m) => filterOf(m, file).trim()).filter(Boolean))];
/** Of `files`, those a map entry gives to some part, as patterns: they are no loose files. */
export const mappedOf = (map, files = []) => files.filter((f) => (map || []).some((m) => filterOf(m, f))).map((f) => `^${esc(f)}$`);

/** The patterns of one map entry for a part's filter: [] when the entry never gives it. */
function mapReads(m, filter, files) {
  if (typeof m?.filter !== 'string') return [];
  if (!/\$[1-9]/.test(m.filter)) return m.filter === filter ? [m.match] : [];
  if (!givesFilter(m, filter)) return [];
  const own = patternOf(m.match) ? files.filter((f) => filterOf(m, f) === filter) : files;
  return own.length ? own.map((f) => `^${esc(f)}$`) : [NO_FILE];
}
const givesFilter = (m, filter) => new RegExp(`^${m.filter.split(/\$[1-9]/).map(esc).join('[A-Za-z0-9._-]*')}$`).test(filter);

/**
 * The read set of one Play Mode part, for the files the removed lanes changed. focus: engine-rules.mjs playFocusConfig's
 * result; filter: one of a selection's filters; filtersOf(path): the filters the map gives a path. The smoke filter reads
 * everything but the ignored and skipped paths; a mapped one the paths that give it, and the files no part owns. A filter
 * no map entry can give reads everything.
 */
export function playReadsOf({ focus, filter = '', files = [], filtersOf = () => [] }) {
  if (!focus || !filter) return null;
  const none = [...(focus.ignore || []), ...(focus.skip || [])];
  if (filter === focus.smoke) return { include: [], exclude: none, loose: false };
  if (!(focus.map || []).some((m) => givesFilter(m, filter))) return null;
  const include = files.filter((f) => filtersOf(f).includes(filter)).map((f) => `^${esc(f)}$`);
  return { include, exclude: [...none, ...(focus.view || [])], loose: true };
}

/** The one line a restart says in the train log and the Studio Status. meta: restartReuseAt's; saved is modelled. */
export function restartReuseLine(meta = {}) {
  const of = (k) => `${meta.kept?.[k] || 0}/${(meta.kept?.[k] || 0) + (meta.rerun?.[k] || 0)}`;
  const saved = Math.round((meta.model?.keptSeconds || 0) / 60);
  return `[restart-reuse] reason=${meta.reason} rules=${of('rules')} play=${of('play')} saved=${saved}m (parent=${meta.parent})`;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function autoName(auto, filter) {
  const t = typeof auto?.filter === 'string' ? auto.filter : '';
  if (!t.includes('{name}')) return '';
  const [a, b] = t.split('{name}');
  if (!filter.startsWith(a) || !filter.endsWith(b) || filter.length <= a.length + b.length) return '';
  const n = filter.slice(a.length, filter.length - b.length);
  return /^[A-Za-z0-9_]+$/.test(n) ? n : '';
}

/** Files no part reads as loose: rules.focus.ignore and rules.shards.looseRestOnly. */
export const notLooseOf = (rules = {}) => [...(rules?.focus?.ignore || []), ...(rules?.shards?.looseRestOnly || [])];

/**
 * Two kept-green keys are the same but for their loose-files part ("loose:<hash>"): the only part a removed lane can move
 * without touching what the part reads. False for any other difference, or a key without a loose part.
 */
export function sameButLoose(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.includes('|loose:') || !b.includes('|loose:')) return false;
  const cut = (k) => k.split('|').filter((x) => !x.startsWith('loose:')).join('|');
  return cut(a) === cut(b);
}

/**
 * The compile key "tree|version|defines" (defines sorted, unique, ";"-joined; [] is a known empty list). { ok: true, key,
 * tree, version, defines } or { ok: false, error: 'compile_key_missing', missing: [field], why }.
 */
export function buildCompileKey({ treeSha, engineVersion, defines } = {}) {
  const missing = [];
  const tree = String(treeSha ?? '').trim();
  const version = String(engineVersion ?? '').trim();
  if (!HEX.test(tree)) missing.push('tree');
  if (!version) missing.push('version');
  if (defines === undefined || defines === null) missing.push('defines');
  if (missing.length) return { ok: false, error: 'compile_key_missing', missing, why: `the compile key has no ${missing.join(', ')}` };
  const raw = Array.isArray(defines) ? defines : String(defines).split(/[;\s]+/);
  const d = [...new Set(raw.map((x) => String(x ?? '').trim()).filter(Boolean))].sort().join(';');
  return { ok: true, key: `${tree}|${version}|${d}`, tree, version, defines: d };
}

/** Normalized read-set glob list for content-addressed caching; missing/empty defaults to full-tree. */
export function readSetGlobsOf(reads = null) {
  if (!reads) return ['**/*'];
  if (Array.isArray(reads)) {
    const list = reads.map((x) => String(x || '').trim()).filter(Boolean);
    return list.length ? [...new Set(list)].sort() : ['**/*'];
  }
  const inc = Array.isArray(reads.include) ? reads.include.map((x) => String(x || '').trim()).filter(Boolean) : [];
  return inc.length && !reads.loose ? [...new Set(inc)].sort() : ['**/*'];
}
