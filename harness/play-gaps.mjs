/**
 * harness/play-gaps.mjs — the paths no play.focus.map entry takes. Each land run whose Play Mode stage ran in full for
 * that reason leaves its unmatched paths in .studio/engine/<x>-play-gaps.jsonl (noteUnmatched). The digest counts those
 * runs of the last 24 hours (gapsDigestLine). `npm run engine -- play-plan --propose` groups the paths by folder and
 * proposes an entry for each: skip when the rules tests already judge the folder, else a map entry to fill in.
 * `engine -- play-map` prints the gaps with the full runs and minutes each cost; --apply writes a studio proposal.
 * 3.41 (d), STUDIO_PLAY_MAP_FILL: a proposed map entry gets a filter from the evidence (tests under the folder, test assemblies
 * that reference its assembly, red Play Mode tests of the kept full runs); a full run red on a class a landed focus or skip left
 * out is a map miss (playMapMiss), proposed as a change to the entries that took those paths.
 */
import fs from 'node:fs';
import path from 'node:path';
import { escapeRe, slash, engineFileOf, git, isOn, stdoutOf as out } from './helpers.mjs';
import { emitEvent, readRecentEvents } from './event.mjs';
import { focusFilters, playFocusConfig, rulesConfig, PLAY_FILTER_SAFE } from './engine-rules.mjs';
import { PROPOSALS_DIR, parseProposal, proposalRel } from './config-proposal.mjs';
import { filterMinutes, playFixtures, timesConfig } from './rules-times.mjs';

const DAY = 86400000;
const KEEP_LINES = 200;
const gapsFile = engineFileOf('play-gaps.jsonl');
const folderOf = (p) => { const d = path.posix.dirname(slash(p)); return d === '.' ? '(top folder)' : `${d}/`; };
const mapOn = (env = process.env) => isOn(env.STUDIO_PLAY_MAP_FILL);
const gameEngine = (root, engine) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'studio', 'game.json'), 'utf8')).engines?.[engine] || {}; } catch { return {}; } };

/** Keep the unmatched paths of one train's play stage (mode: 'full', 'smoke' when the smoke filter ran instead, 'miss': a map miss, with `more`). Never throws. */
export function noteUnmatched(root, engine, { train = '', paths = [], now = Date.now(), mode = 'full', more = null } = {}) {
  try {
    const list = [...new Set((paths || []).map(slash).filter(Boolean))].slice(0, 500);
    if (!list.length) return;
    const f = gapsFile(root, engine);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
    fs.writeFileSync(f, `${[...old, JSON.stringify({ at: new Date(now).toISOString(), train: String(train), paths: list, ...(mode === 'full' ? {} : { mode }), ...(more || {}) })].slice(-KEEP_LINES).join('\n')}\n`);
  } catch { /* a note that cannot be kept is not worth a failed train */ }
}

/** [{ at, train, paths }] of one engine, newest last. since: ms. */
export function readUnmatched(root, engine, { since = 0 } = {}) {
  let lines = [];
  try { lines = fs.readFileSync(gapsFile(root, engine), 'utf8').split('\n').filter(Boolean); } catch { return []; }
  const out = [];
  for (const l of lines) { try { const r = JSON.parse(l); if (Array.isArray(r.paths) && (Date.parse(r.at) || 0) >= since) out.push(r); } catch { /* skipped */ } }
  return out;
}

const isFull = (r) => !r.mode || r.mode === 'full';

/** The digest line for the last 24 hours, or ''. */
export function gapsDigestLine(root, { now = Date.now() } = {}) {
  let names = [];
  try { names = fs.readdirSync(path.join(root, '.studio', 'engine')).map((n) => /^([a-z][a-z0-9-]*)-play-gaps\.jsonl$/.exec(n)?.[1]).filter(Boolean); } catch { return ''; }
  let runs = 0;
  const byFolder = new Map();
  for (const e of names) for (const r of readUnmatched(root, e, { since: now - DAY }).filter(isFull)) { runs += 1; for (const p of r.paths) byFolder.set(folderOf(p), (byFolder.get(folderOf(p)) || 0) + 1); }
  if (!runs) return '';
  const top = [...byFolder].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([f]) => f);
  return `Play Mode ran in full ${runs} time${runs === 1 ? '' : 's'} in 24 h for unmapped paths: ${top.join(', ')}; npm run engine -- play-map`;
}

/** The start of every path a rules.focus.auto description names (lower case). */
function autoStarts(auto) {
  return (Array.isArray(auto) ? auto : auto ? [auto] : []).flatMap((a) => [a.root ? `${a.root}/` : '', a.from ? a.from.split('{name}')[0] : '', ...(a.paths || []).map((t) => t.split('{name}')[0])]).filter(Boolean).map((x) => x.toLowerCase());
}

/** What the kept fixture times say about one proposed entry (fixtures: null when play.times is not set). */
function costOf(kind, folder, fixtures) {
  if (kind === 'skip') return 'no Play Mode time: it is skipped';
  if (!fixtures) return 'cost unknown: engines.<x>.play.times is not set';
  if (!fixtures.length) return 'cost unknown: no Play Mode times are kept yet';
  const seg = folder.replace(/\/$/, '').split('/').pop();
  const hit = fixtures.filter((f) => f.name.toLowerCase().includes(seg.toLowerCase()));
  return hit.length ? `fixtures with "${seg}" in the name take ${Math.round(hit.reduce((n, f) => n + f.minutes, 0) * 10) / 10} min (${hit.length})` : `no kept fixture has "${seg}" in its name`;
}

/** 2.85: the .asmdef files at `ref` ([{ file, dir }]), listed once per ref in `cache`. */
const asmdefsAt = (repo, ref, cache) => {
  if (!cache.has(ref)) cache.set(ref, out(git(repo, 'ls-tree', '-r', '--name-only', ref)).split('\n').filter((x) => /\.asmdef$/i.test(x)).map((file) => ({ file, dir: path.posix.dirname(file) })));
  return cache.get(ref);
};
/** 2.85: a file's assembly folder: the nearest folder above it holding an .asmdef at `ref`, else its own folder. */
export function asmFolderOf(repo, ref, file, cache) {
  const dirs = asmdefsAt(repo, ref, cache).map((a) => a.dir).filter((d) => d !== '.' && file.startsWith(`${d}/`)).sort((a, b) => b.length - a.length);
  return dirs[0] || path.posix.dirname(file);
}

/** 3.41 (d): the assemblies at `ref`: { dir, name, guid, refs, test, play } (play: not an Edit Mode only test assembly). */
function asmGraph(repo, ref, cache) {
  return asmdefsAt(repo, ref, cache).map((a) => {
    let j = {}; try { j = JSON.parse(out(git(repo, 'show', `${ref}:${a.file}`))) || {}; } catch { /* an unreadable .asmdef has no name and no references */ }
    const arr = (k) => (Array.isArray(j[k]) ? j[k].map(String) : []);
    const test = arr('defineConstraints').includes('UNITY_INCLUDE_TESTS') || arr('optionalUnityReferences').includes('TestAssemblies') || arr('precompiledReferences').includes('nunit.framework.dll');
    return { dir: a.dir, name: String(j.name || ''), guid: /guid:\s*([0-9a-f]+)/i.exec(out(git(repo, 'show', `${ref}:${a.file}.meta`)))?.[1] || '', refs: arr('references'), test, play: arr('includePlatforms').join() !== 'Editor' };
  });
}

/** 3.41 (d): the test classes at `ref` by file (C# files with a [Test]-like attribute): Map file -> ['Namespace.Class']. */
function testClassesAt(repo, ref) {
  const files = new Set(out(git(repo, 'grep', '-l', '-E', '-e', '\\[(UnityTest|Test|TestCase|TestCaseSource)[](,]', ref, '--', '*.cs')).split('\n').filter(Boolean).map((l) => l.slice(l.indexOf(':') + 1)));
  const by = new Map();
  for (const l of out(git(repo, 'grep', '--null', '-E', '-e', '^[[:space:]]*namespace[[:space:]]', '-e', 'class[[:space:]]+[A-Za-z_]', ref, '--', '*.cs')).split('\n')) {
    const f = l.slice(l.indexOf(':') + 1, l.indexOf('\0'));
    if (!files.has(f)) continue;
    const t = l.slice(l.indexOf('\0') + 1);
    const e = by.get(f) || { ns: '', cls: [] };
    const ns = /^\s*namespace\s+([A-Za-z_][\w.]*)/.exec(t)?.[1];
    if (ns && !e.ns) e.ns = ns; else for (const m of t.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)) e.cls.push(m[1]);
    by.set(f, e);
  }
  return new Map([...by].map(([f, e]) => [f, e.cls.map((c) => (e.ns ? `${e.ns}.${c}` : c))]));
}

/** A test's class: its full name less the method (and a parameter list). */
const classOf = (t) => { const p = String(t).replace(/\(.*$/, '').split('.'); return p.length > 1 ? p.slice(0, -1).join('.') : p[0]; };

/**
 * 3.41 (d): what the repo (src: { repo, ref }) and the log (runs: the gap log's full runs, reds: task.train.<x>.red events)
 * show for one folder: { kind: 'map' | 'all', filter ('' when no evidence (a) or (b) names a test), lines, a, b, c }.
 */
function folderEvidence(folder, { src, runs = [], reds = [], join = ';', cache = new Map() }) {
  const lines = [];
  let a = []; let b = []; let all = '';
  if (!src) lines.push('(a) (b) not read: the engine repo or its target branch was not found');
  else {
    const cls = cache.get(`cls:${src.ref}`) || cache.set(`cls:${src.ref}`, testClassesAt(src.repo, src.ref)).get(`cls:${src.ref}`);
    a = [...new Set([...cls].filter(([f]) => f.startsWith(folder)).flatMap(([, c]) => c))].sort();
    lines.push(a.length ? `(a) ${a.length} test class(es) under the folder: ${a.join(', ')}` : '(a) no test class under the folder');
    const graph = asmGraph(src.repo, src.ref, cache);
    const own = graph.find((x) => x.dir === asmFolderOf(src.repo, src.ref, `${folder}x`, cache));
    const byRef = (r) => graph.find((x) => (r.startsWith('GUID:') ? x.guid && x.guid === r.slice(5) : x.name === r));
    const reaches = (x, seen = new Set()) => { if (x === own) return true; if (seen.has(x)) return false; seen.add(x); return x.refs.some((r) => { const y = byRef(r); return Boolean(y) && reaches(y, seen); }); };
    const tests = graph.filter((x) => x.test && x.play);
    const hit = own ? tests.filter((x) => reaches(x)) : [];
    if (!own) lines.push('(b) the folder is in no assembly definition: no test assembly can reference it');
    else if (tests.length && hit.length === tests.length) all = `every Play Mode test assembly (${tests.length}) references ${own.name || own.dir}`;
    else {
      const dirs = new Set(hit.map((x) => x.dir));
      b = [...new Set([...cls].filter(([f]) => dirs.has(asmFolderOf(src.repo, src.ref, f, cache))).flatMap(([, c]) => c))].sort();
      lines.push(hit.length ? `(b) ${b.length} test class(es) from ${hit.length} test assembly(ies) that reference ${own.name || own.dir}: ${hit.map((x) => x.name || x.dir).join(', ')}` : `(b) no Play Mode test assembly references ${own.name || own.dir}`);
    }
  }
  const trains = new Set(runs.filter((r) => r.paths.some((p) => p.startsWith(folder))).map((r) => r.train));
  const redIn = reds.filter((e) => trains.has(e.meta?.train) && /play/i.test(String(e.meta?.stage || '')));
  const c = [...new Set(redIn.flatMap((e) => (Array.isArray(e.meta.tests) ? e.meta.tests : []).map(classOf)))].sort();
  lines.push(c.length ? `(c) ${c.length} class(es) red in Play Mode in ${new Set(redIn.map((e) => e.meta.train)).size} recorded full run(s) that changed the folder: ${c.join(', ')}` : '(c) no Play Mode red is recorded for a full run that changed the folder');
  if (all) return { kind: 'all', filter: '', lines: [`no entry: ${all}: runs everything; to narrow it, split the folder or move tests beside the code`], a, b, c };
  const filter = a.length || b.length ? [...new Set([...a, ...b, ...c])].sort().join(join) : '';
  if (!filter) lines.push('no evidence (a) or (b) names a test for it: the filter is left for a person');
  return { kind: 'map', filter: PLAY_FILTER_SAFE.test(filter) ? filter : '', lines, a, b, c };
}

/** 3.41 (d): the kept map misses as changes to the entries that took their paths: map entries get the class, skip entries move to the map. */
function missGroups(root, engine, focus, { since }) {
  const out0 = new Map();
  for (const m of readUnmatched(root, engine, { since }).filter((r) => r.mode === 'miss' && r.class)) {
    const add = (from, match, filter) => {
      const g = out0.get(`${from}\n${match}`) || { folder: `map miss on ${match}`, count: 0, paths: [], kind: 'miss', from, entry: { match, filter }, classes: [], why: '', cost: '' };
      if (!g.entry.filter.split(focus.join).includes(m.class)) g.entry.filter = [g.entry.filter, m.class].filter(Boolean).join(focus.join);
      if (!g.classes.includes(m.class)) g.classes.push(m.class);
      g.count += 1;
      g.why = `${g.classes.join(', ')} red in a full run after ${(m.lanes || []).join(', ')} landed on a selection that did not run it`;
      out0.set(`${from}\n${match}`, g);
    };
    for (const p of m.paths) {
      for (const e of focus.map) if (focusFilters({ changed: [p], map: [e] }).ok) add('map', e.match, e.filter);
      for (const k of focus.skip) { try { if (new RegExp(k).test(p)) add('skip', k, ''); } catch { /* a bad pattern took nothing */ } }
    }
  }
  return [...out0.values()];
}

/**
 * Groups by folder with a proposed entry each: [{ folder, count, paths, kind: 'skip' | 'map', entry, why }]. skip: every path
 * is judged by the rules tests (a rules.focus map entry or auto folder).
 */
export function proposeGroups(paths, { rules = null, fixtures = null, fill = null } = {}) {
  const groups = new Map();
  for (const p of new Set((paths || []).map(slash).filter(Boolean))) groups.set(folderOf(p), [...(groups.get(folderOf(p)) || []), p]);
  const starts = autoStarts(rules?.focus?.auto);
  const judged = (p) => (rules?.focus?.map?.length && focusFilters({ changed: [p], map: rules.focus.map }).ok) || starts.some((s) => p.toLowerCase().startsWith(s));
  return [...groups].map(([folder, list]) => {
    const rule = list.every(judged);
    const match = folder === '(top folder)' ? `^[^/]+$` : `^${escapeRe(folder)}`;
    const kind = rule ? 'skip' : 'map';
    const why = rule ? 'the rules tests already judge these paths' : 'no rules test or Play Mode filter covers these paths yet';
    const g = { folder, count: list.length, paths: list.slice(0, 5), kind, entry: kind === 'skip' ? match : { match, filter: '<the Play Mode tests for this folder>' }, why, cost: costOf(kind, folder, fixtures) };
    // 3.41 (d): with STUDIO_PLAY_MAP_FILL (fill: folderEvidence's options) a map entry's filter comes from the evidence.
    if (!fill || kind !== 'map' || folder === '(top folder)') return g;
    const ev = folderEvidence(folder, fill);
    return { ...g, kind: ev.kind, entry: ev.kind === 'all' ? null : ev.filter ? { match, filter: ev.filter } : g.entry, evidence: { lines: ev.lines, a: ev.a, b: ev.b, c: ev.c } };
  }).sort((a, b) => b.count - a.count || a.folder.localeCompare(b.folder));
}

const entryLine = (engine, g) => {
  if (g.kind === 'skip') return `  add to engines.${engine}.play.focus.skip: ${JSON.stringify(g.entry)}`;
  if (g.kind === 'miss') return g.from === 'skip' ? `  move ${JSON.stringify(g.entry.match)} from engines.${engine}.play.focus.skip to play.focus.map with the filter ${JSON.stringify(g.entry.filter)}` : `  change engines.${engine}.play.focus.map entry ${JSON.stringify(g.entry.match)} to the filter ${JSON.stringify(g.entry.filter)}`;
  if (g.kind === 'all' || !g.entry) return '';
  return `  add to engines.${engine}.play.focus.map: ${JSON.stringify(g.entry)}${g.entry.filter.startsWith('<') ? '   (fill in the filter)' : ''}`;
};
export function proposeText(engine, groups, from, fill = false) {
  const gaps = groups.filter((g) => g.kind !== 'miss');
  if (!groups.length) return `No unmatched paths for ${engine} ${from}: every path is taken by a play.focus.map entry.`;
  const L = gaps.length ? [`Play Mode map gaps for ${engine} (${from}): ${gaps.reduce((n, g) => n + g.count, 0)} path(s) in ${gaps.length} folder(s).`] : [`No unmatched paths for ${engine} ${from}; the kept map misses:`];
  for (const g of groups.slice(0, 30)) {
    L.push(g.kind === 'miss' ? `${g.folder} (${g.why})` : `${g.folder} (${g.count} path${g.count === 1 ? '' : 's'}; ${g.why}; ${g.cost})`);
    if (entryLine(engine, g)) L.push(entryLine(engine, g));
    for (const l of g.evidence?.lines || []) L.push(`  ${l}`);
  }
  if (groups.length > 30) L.push(`and ${groups.length - 30} more folder(s)`);
  if (fill) L.push('Each filter is sound for compile-time links only: a scene or prefab can use code with no assembly reference, and a test that reaches a folder that way is not seen here.', `(c) joins the gap log's full runs to their task.train.${engine}.red events by train: a red cannot be put on one lane of a batch, so (c) may name more classes than needed, never fewer.`);
  return L.join('\n');
}

/**
 * `play-plan --propose`: { text, code, groups }. plan: playPlan's result for --branch or --paths, else the recorded paths of the
 * last 7 days. src ({ repo, ref }): the engine repo at the target, read for the evidence with STUDIO_PLAY_MAP_FILL.
 */
export function proposeGaps(root, { engine = 'unity', plan = null, json = false, src = null, env = process.env } = {}) {
  if (plan?.error) return { text: plan.message, code: 1, groups: [] };
  const rules = rulesConfig(engine, { root });
  const from = plan ? plan.source : 'the Play Mode stages of the last 7 days';
  const since = Date.now() - 7 * DAY;
  const kept = readUnmatched(root, engine, { since });
  const paths = plan ? (plan.selection?.unmatchedAll || []) : kept.filter((r) => r.mode !== 'miss').flatMap((r) => r.paths);
  const focus = playFocusConfig(gameEngine(root, engine));
  const fill = mapOn(env) ? { src, runs: kept.filter(isFull), reds: readRecentEvents(20000).filter((e) => e.type === `task.train.${engine}.red`), join: focus?.join || ';' } : null;
  const groups = [...proposeGroups(paths, { rules, fixtures: timesConfig(root, engine, 'play') ? playFixtures(root, engine) : null, fill }), ...(fill && focus ? missGroups(root, engine, focus, { since }) : [])];
  return { text: json ? JSON.stringify(groups) : proposeText(engine, groups, from, Boolean(fill)), code: 0, groups };
}

/** Lines for `play-plan` about Play Mode time: the plan's expected minutes, the 10 slowest fixtures and the total, the minutes of each map entry's filter ("?": not a plain name). */
export function playCostLines(root, { engine = 'unity', cfg = {}, plan = null } = {}) {
  if (!timesConfig(root, engine, 'play')) return [];
  const fx = playFixtures(root, engine);
  if (!fx.length) return [`  Play Mode time: none kept yet (engines.${engine}.play.times is set; a land run that runs the play stage keeps it).`];
  const total = Math.round(fx.reduce((n, f) => n + f.minutes, 0) * 10) / 10;
  const sel = plan?.selection;
  const exp = sel?.mode === 'focus' ? filterMinutes(sel.filter, fx) : null;
  const L = exp == null ? [] : [`  expected Play Mode time for this plan: about ${exp} min`];
  L.push(`  Play Mode time per fixture: ${fx.length} fixtures, ${total} min in all. Slowest:`, ...fx.slice(0, 10).map((f) => `    ${f.minutes} min  ${f.name}`));
  const map = playFocusConfig(cfg)?.map || [];
  if (map.length) L.push('  Minutes by play.focus.map entry:', ...map.map((m) => { const c = filterMinutes(m.filter, fx); return `    ${c == null ? '?' : `${c} min`}  ${m.match} -> ${m.filter}`; }));
  return L;
}

/**
 * `engine -- play-map [--apply]`: the gaps of the last 7 days with the full runs each cost (and the minutes, from play.times: the
 * whole stage's kept minutes per run). --apply writes studio-proposals/play-map-<engine>.json with the skip entries (a map entry
 * needs a filter only a person knows, so it is listed, not written); studio/game.json is never touched. { text, code, file? }.
 */
export function playMap(root, { engine = 'unity', apply = false, now = Date.now(), src = null, env = process.env } = {}) {
  const recs = readUnmatched(root, engine, { since: now - 7 * DAY }).filter(isFull);
  const pg = proposeGaps(root, { engine, src, env });
  if (!pg.groups.length) return { text: pg.text, code: 0 };
  const fx = timesConfig(root, engine, 'play') ? playFixtures(root, engine) : [];
  const stage = Math.round(fx.reduce((n, f) => n + f.minutes, 0) * 10) / 10;
  const L = [`Play Mode map gaps for ${engine}, last 7 days: ${recs.length} full run(s) came from ${pg.groups.length} folder(s).`];
  const fill = mapOn(env);
  const ready = (g) => fill && ((g.kind === 'map' && g.entry && !g.entry.filter.startsWith('<')) || g.kind === 'miss');
  for (const g of pg.groups.slice(0, 30)) {
    if (g.kind === 'miss') { L.push(`${g.folder}: ${g.why}`, entryLine(engine, g)); continue; }
    const runs = recs.filter((r) => r.paths.some((p) => folderOf(p) === g.folder)).length;
    L.push(`${g.folder}: ${g.count} path(s), ${runs} full run(s)${stage ? `, about ${Math.round(runs * stage)} min` : ' (minutes unknown: engines.<x>.play.times keeps none)'}`);
    L.push(g.kind === 'skip' ? `  skip entry: ${JSON.stringify(g.entry)}` : ready(g) ? `  map entry: ${JSON.stringify(g.entry)}` : g.kind === 'all' ? `  ${g.evidence.lines[0]}` : `  map entry needs a filter (not written by --apply): ${JSON.stringify(g.entry)}; or list the folder in play.focus.view if it is view-only`);
  }
  if (!apply) return { text: `${L.join('\n')}\nnpm run engine -- play-map --apply writes the ${fill ? 'skip entries and the map entries with a filter' : 'skip entries'} as a studio proposal.`, code: 0 };
  const add = pg.groups.filter((g) => g.kind === 'skip').map((g) => g.entry);
  const mapAdd = pg.groups.filter(ready);
  if (!add.length && !mapAdd.length) return { text: `${L.join('\n')}\nNothing to write: no folder is judged by the rules tests, so every entry needs a person's filter.`, code: 0 };
  const have = gameEngine(root, engine).play?.focus || {};
  const set = {};
  let skip = [...new Set([...(Array.isArray(have.skip) ? have.skip : []), ...add])];
  // 3.41 (d): new folders' entries after the existing ones (an entry of the same match is a person's and is kept); a miss changes the entry that took its paths.
  const map = (Array.isArray(have.map) ? have.map : []).map((m) => ({ ...m }));
  for (const g of mapAdd) {
    const i = map.findIndex((m) => m.match === g.entry.match);
    if (g.kind === 'map') { if (i < 0) map.push({ ...g.entry }); } else if (g.from === 'map') { if (i >= 0) map[i].filter = g.entry.filter; } else { skip = skip.filter((k) => k !== g.entry.match); map.push({ ...g.entry }); }
  }
  if (add.length || mapAdd.some((g) => g.from === 'skip')) set[`engines.${engine}.play.focus.skip`] = skip;
  if (mapAdd.length) set[`engines.${engine}.play.focus.map`] = map;
  const doc = { changes: [{ file: 'studio/game.json', set }], why: mapAdd.length ? `play-map: ${add.length} skip entr${add.length === 1 ? 'y' : 'ies'} and ${mapAdd.length} map entr${mapAdd.length === 1 ? 'y' : 'ies'} from the gaps and misses of the last 7 days and the evidence play-plan --propose prints` : `play-map: ${add.length} folder(s) whose full Play Mode runs the rules tests already judge (from the gaps of the last 7 days)` };
  const text = JSON.stringify(doc, null, 2);
  if (!parseProposal(text).ok) return { text: 'play-map: the proposal is not valid; nothing written.', code: 1 };
  const file = path.join(root, proposalRel(`play-map-${engine}`));
  fs.mkdirSync(path.join(root, PROPOSALS_DIR), { recursive: true });
  fs.writeFileSync(file, `${text}\n`);
  return { text: `${L.join('\n')}\nWrote ${proposalRel(`play-map-${engine}`)} with ${add.length} skip entr${add.length === 1 ? 'y' : 'ies'}${mapAdd.length ? ` and ${mapAdd.length} map entr${mapAdd.length === 1 ? 'y' : 'ies'}` : ''}. studio/game.json is not changed: commit the file in a lane and it is applied when the lane lands (a protected file waits for the owner).`, code: 0, file };
}

/**
 * 3.41 (d), STUDIO_PLAY_MAP_FILL: a run of the target alone or the owed full run is red in Play Mode (stage) on `tests`. A lane
 * landed since the last green full run on a focus or skip that did not run a red test is a map miss: one event and one gap-log
 * line (mode "miss") per class and set of lanes; play-plan --propose proposes the change. Changes no setting. Never throws.
 */
export function playMapMiss(root, engine, { tests = [], stage = '', train = '', env = process.env } = {}) {
  if (!mapOn(env) || !/play/i.test(String(stage || '')) || !tests?.length) return [];
  try {
    const evs = readRecentEvents(20000);
    const green = Math.max(0, ...evs.filter((e) => e.type === 'engine.land' && e.meta?.engine === engine && e.meta?.full && e.meta?.status === 'pass').map((e) => Date.parse(e.ts) || 0));
    const landed = evs.filter((e) => e.type === `task.train.${engine}.landed` && (Date.parse(e.ts) || 0) > green && ['focus', 'skip'].includes(e.meta?.playMode));
    const kept = readUnmatched(root, engine).filter((r) => r.mode === 'miss');
    const found = [];
    for (const t of [...new Set(tests.map(String))].slice(0, 40)) {
      const cls = classOf(t);
      const ran = (f) => String(f || '').split(/[;|]/).some((p) => p && (t === p || t.startsWith(`${p}.`) || t.startsWith(`${p}(`)));
      const by = landed.filter((e) => e.meta.playMode === 'skip' || !ran(e.meta.playFilter));
      const lanes = [...new Set(by.flatMap((e) => e.meta.lanes || []))];
      if (!by.length || found.some((f) => f.class === cls) || kept.some((r) => r.class === cls && (r.lanes || []).join() === lanes.join())) continue;
      const paths = [...new Set(by.flatMap((e) => e.meta.paths || []))].slice(0, 200);
      const selections = by.map((e) => ({ lanes: e.meta.lanes || [], mode: e.meta.playMode, filter: e.meta.playFilter || '' }));
      noteUnmatched(root, engine, { train, paths, mode: 'miss', more: { test: t, class: cls, lanes, selections } });
      emitEvent({ type: `task.train.${engine}.play_map_miss`, agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: `${cls} is red in Play Mode (train ${train}), and ${lanes.join(', ')} landed on a Play Mode ${[...new Set(selections.map((x) => x.mode))].join(' or ')} that did not run it: a play.focus map miss. npm run engine -- play-plan --propose proposes adding it to the entries that took those paths.`.slice(0, 600), meta: { engine, train, test: t, class: cls, lanes, paths: paths.slice(0, 50), selections } });
      found.push({ class: cls, lanes });
    }
    return found;
  } catch { return []; /* a miss that cannot be logged leaves the train as it was */ }
}
