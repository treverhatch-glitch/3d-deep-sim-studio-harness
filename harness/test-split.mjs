#!/usr/bin/env node
/**
 * harness/test-split.mjs — the test layout a running game wrote itself (engines.<x>.rules.shards and focus), kept within the
 * minutes a part may take (tests.targetShardMaxMin). The split is lane-hardware's planShards, on the times of the last runs.
 *   proposeSplit({ ... })   the parts now and as they could be: a long part split by class with its own read set, small parts
 *                           that read the same joined, a class that two parts run taken out of one. Each test runs once
 *   afterRun(...)           after each rules run: proposes it to the overseer once; an accepted split follows the times
 *   laneConfig(cfg, o)      lifecycle.mjs laneConfig on the accepted split; studio/game.json itself is not touched
 *   partCommand(...)        a part's own times file, so parts that run at once do not write over each other's
 *   playPartsHint(...)      a Play Mode run over outputs.playPartMin (20 minutes) in parts, for the land script
 *   node harness/test-split.mjs [--engine <x>] [--json] | accept --engine <x> --by <name> | drop --engine <x> --by <name>
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf, escapeRe, flagOf, listCut, r1, sha1Hex } from './helpers.mjs';
import { testsOf } from './config-schemas/lanes.mjs';
import { outputsOfConfig } from './config-schemas/outputs.mjs';
import { autoSystems, partContext, partStats, playFocusConfig, rulesConfig, shardList } from './engine-rules.mjs';
import { engineRepo, engineTarget } from './engine-tracks.mjs';
import { laneConfig as systemLanes } from './pipelines/lane-hardware/lifecycle.mjs';
import { planShards, timingsOf } from './pipelines/lane-hardware/sharding.mjs';
import { mayAccept } from './pipelines/selector.mjs';

export const splitFile = engineFileOf('test-split.json');
const LONGEST = 6000; // a Windows command line holds 8191 characters
const OVER = 1.5;
const TINY = 0.1;
/** On an engine's settings: read them as the studio wrote them. */
const AS_WRITTEN = Symbol('as written');
const gameOf = (root) => readJson(path.join(root, 'studio', 'game.json'), {}) || {};
const sum = (xs) => xs.reduce((n, x) => n + x, 0);

// ---------- a dotnet test filter, read by class ----------

/** [[{ not, value, raw }]]: the filter's terms (|), each a list of conditions (&), or null when it is more than test names. */
function termsOf(filter) {
  if (!filter || /[()]/.test(filter)) return null;
  const terms = filter.split('|').map((t) => t.split('&').map((c) => {
    const m = /^\s*(?:FullyQualifiedName\s*(!?~))?\s*([\w.+]+)\s*$/.exec(c);
    return m ? { not: m[1] === '!~', value: m[2], raw: `FullyQualifiedName${m[1] || '~'}${m[2]}` } : null;
  }));
  return terms.flat().includes(null) ? null : terms;
}
const join = (terms) => terms.map((t) => t.map((c) => c.raw).join('&')).join('|');
const holds = (term, cls) => term.every((c) => `${cls}.`.includes(c.value) !== c.not);
const takes = (part, cls) => part.terms.some((t) => holds(t, cls));
const without = (values) => values.map((v) => ({ not: true, value: v, raw: `FullyQualifiedName!~${v}` }));
/** One class of a part: a condition that leaves tests out by a method's name is kept. */
const classFilter = (part, cls) => part.terms.filter((t) => holds(t, cls))
  .map((t) => [`FullyQualifiedName~${cls}.`, ...t.filter((c) => c.not && !c.value.endsWith('.')).map((c) => c.raw)].join('&')).join('|');
/** The part less these classes; each term says only those it would take. */
const less = (terms, values) => terms.map((t) => [...t, ...without(values.filter((v) => holds(t, v.replace(/\.$/, ''))))]);

// ---------- the proposal ----------

/** The parts of a full run at a commit as the studio wrote them, less the smoke part (it repeats tests on purpose). */
function partsOf(cfg, { repo, ref }) {
  const names = cfg.focus?.auto ? autoSystems({ repo, shas: [ref], auto: cfg.focus.auto, shared: cfg.focus.shared || [] }).names : [];
  const list = shardList(partContext({ repo, cfg, names }), ref);
  return (list || []).filter((p) => !p.smoke).map((p) => {
    const reads = cfg.shards.reads?.[p.filter] || (p.rest && cfg.shards.reads?.rest) || null;
    const kind = p.rest ? 'rest' : p.whole ? 'whole' : 'own';
    const lane = { rest: 'rest', whole: `whole:${JSON.stringify(reads)}`, own: `own:${p.filter}` }[kind];
    return { filter: p.filter, kind, names: p.names, lane, reads, terms: termsOf(p.filter), classes: [], changed: false };
  });
}

/** Takes each class out of every part but one: one with files of its own first, the rest last. The parts, changed in place. */
function runOnce(parts, classes) {
  const order = { own: 0, whole: 1, rest: 2 };
  const ranked = [...parts].sort((a, b) => order[a.kind] - order[b.kind]);
  const twice = classes.filter((cls) => ranked.filter((p) => takes(p, cls)).length > 1);
  for (const cls of classes) {
    const [home, ...more] = ranked.filter((p) => takes(p, cls));
    if (home) home.classes.push(cls);
    for (const p of more) {
      // A home that is only names is left out by those names, so a class it gets later is left out as well.
      const plain = home.terms.every((t) => t.length === 1 && !t[0].not);
      const values = plain ? home.terms.filter((t) => holds(t, cls)).map((t) => t[0].value) : [`${cls}.`];
      p.terms = p.terms.map((t) => (holds(t, cls) ? [...t, ...without(values)] : t));
      p.changed = true;
    }
  }
  return twice;
}

/** The filters one read set's parts become: the last takes what no other names, so a class nobody has timed still runs. */
function splitLane(parts, secOf, cfg, prev) {
  const classes = parts.flatMap((p) => p.classes.map((cls) => ({ cls, p })));
  const limit = cfg.targetShardMaxMin * 60;
  const loads = parts.map((p) => sum(p.classes.map(secOf)));
  const small = parts.length > 1 && loads.filter((s) => s < limit * TINY).length > 1;
  const whole = { filters: parts.map((p) => (p.changed ? join(p.terms) : p.filter)), warnings: [] };
  if (!loads.some((s) => s > limit) && !small) return whole;
  const fixture = ({ cls }) => ({ name: cls, lane: 'part', platform: 'EditMode', runner: 'headless', sec: secOf(cls) });
  const plan = planShards({ cfg, prev, fixtures: classes.map(fixture) });
  const warnings = plan.warnings.map((w) => w.line);
  if (plan.shards.length < 2 && parts.length === 1) return { ...whole, warnings };
  const by = [...plan.shards].sort((a, b) => a.fixtures.length - b.fixtures.length || b.predictedSec - a.predictedSec);
  const partOf = new Map(classes.map(({ cls, p }) => [cls, p]));
  const named = by.slice(0, -1);
  const rest = join(less(parts.flatMap((p) => p.terms), named.flatMap((s) => s.fixtures.map((f) => `${f}.`))));
  const filters = [...named.map((s) => s.fixtures.map((f) => classFilter(partOf.get(f), f)).join('|')), rest];
  if (filters.some((f) => f.length > LONGEST)) {
    return { ...whole, warnings: [`${parts[0].filter}: a split names too many classes for one command line: it stays whole`] };
  }
  return { filters, shards: plan.shards, warnings };
}

/** Parts with what they take now: [{ filter, minutes, share (% of the test time), over, third }]. */
function rowsOf(parts, classes, secOf, limit) {
  const list = parts.map((p) => ({ filter: p.filter, sec: sum(classes.filter((c) => takes(p, c)).map(secOf)) }));
  const total = sum(list.map((x) => x.sec));
  return list.map(({ filter, sec }) => ({ filter, minutes: r1(sec / 60), share: total ? r1((100 * sec) / total) : 0,
    over: sec > limit * OVER, third: list.length > 2 && sec > total / 3 }));
}

/** No class has a time yet: what the parts' own times say, and what is missing. */
function untimed(root, engine, parts, limit) {
  const slow = Object.entries(partStats(root, engine)).filter(([f, s]) => s.seconds > limit * OVER && parts.some((p) => p.filter === f));
  const said = slow.map(([f, s]) => `${f} takes ${r1(s.seconds / 60)} min`).join(', ');
  const why = `no test times are kept${said ? ` and ${said}` : ''}: `
    + `set engines.${engine}.rules.times to the result file the test command writes`;
  return { why, needed: Boolean(said) };
}

/**
 * { ok, why, needed, before, after, replace, twice, unread, stay, warnings }. replace: [{ from: [filter], kind, names, reads,
 * to: [filter] }], what laneConfig puts in the place of the studio's own filters. needed: a part is over one and a half times
 * the target, or a class runs twice. unread: parts whose filter is not test names, stay: parts the settings cannot hold under
 * more than one filter (a "$1" entry of the map); both run as they are.
 */
export function proposeSplit({ root = REPO_ROOT, engine = 'unity', repo = engineRepo(engine, { root }), ref = null, prev = {} } = {}) {
  const none = (why, needed = false) => ({ ok: false, why, needed, before: [], after: [], replace: [], twice: [], unread: [], stay: [],
    warnings: [] });
  const target = engineTarget(engine, { root })?.cfg;
  if (!repo) return none(`the ${engine} repo is not found`);
  if (!target?.rules?.shards) return none(`engines.${engine}.rules.shards is not set: there is no layout of the studio's own`);
  const at = ref || target.target || 'HEAD';
  const layout = (rules) => {
    const cfg = rulesConfig(engine, { root, repo, ref: at, engineCfg: { ...target, rules, [AS_WRITTEN]: true } });
    return cfg?.shards ? partsOf(cfg, { repo, ref: at }) : [];
  };
  const parts = layout(target.rules);
  if (!parts.length) return none(`the parts of engines.${engine}.rules.shards cannot be read at ${at}`);
  const tests = testsOf(gameOf(root));
  const limit = tests.targetShardMaxMin * 60;
  const timed = timingsOf(root, engine, 'headless');
  if (!timed.size) { const u = untimed(root, engine, parts, limit); return none(u.why, u.needed); }
  const secOf = (cls) => timed.get(cls)?.emaSec ?? tests.defaultEditModeSec;
  const classes = [...timed.keys()].sort();
  const read = parts.filter((p) => p.terms);
  const before = rowsOf(read, classes, secOf, limit);
  const covered = classes.filter((c) => read.some((p) => takes(p, c)));
  const twice = runOnce(read, classes);
  const lanes = [...new Set(read.map((p) => p.lane))].map((lane) => ({ lane, own: read.filter((p) => p.lane === lane) }));
  const done = lanes.map(({ lane, own }) => ({ lane, own, ...splitLane(own, secOf, tests, prev[lane] || []) }));
  const all = done.map(({ own, filters }) => ({ from: own.map((p) => p.filter), kind: own[0].kind, names: own[0].names,
    match: own[0].names.length ? own[0].names.map((n) => systemMatch(target.rules.focus.auto, n)) : [], reads: own[0].reads, to: filters }))
    .filter((x) => x.from.join('\n') !== x.to.join('\n'));
  // The settings are asked what they would run: a filter that is still there after its split was not taken out by it.
  const still = layout(withSplit(target.rules, all)).map((p) => p.filter);
  const stay = all.filter((x) => x.from.some((f) => still.includes(f) && !x.to.includes(f)));
  const replace = all.filter((x) => !stay.includes(x));
  const next = layout(withSplit(target.rules, replace)).filter((p) => p.terms);
  const wrong = covered.filter((c) => next.filter((p) => takes(p, c)).length !== 1);
  if (wrong.length) return none(`the split would lose or repeat ${listCut(wrong, 3)}`);
  return { ok: true, why: '', before, after: rowsOf(next, classes, secOf, limit), replace, twice, stay: stay.flatMap((x) => x.from),
    unread: parts.filter((p) => !p.terms).map((p) => p.filter), warnings: done.flatMap((d) => d.warnings),
    shards: Object.fromEntries(done.filter((d) => d.shards).map((d) => [d.lane, d.shards])),
    needed: replace.length > 0 && (twice.length > 0 || before.some((p) => p.over)) };
}

// ---------- the accepted split, in the settings ----------

/** What a split was made for: another layout in studio/game.json, or another target, takes the acceptance back. */
const baseOf = (cfg, root) => sha1Hex(JSON.stringify([cfg.rules?.shards, cfg.rules?.focus?.map, cfg.rules?.focus?.auto,
  testsOf(gameOf(root)).targetShardMaxMin]), 16);

/** The files of one auto system as a regex. A folder whose name goes on ("MapNav" beside "Map") is another system's. */
function systemMatch(auto, id) {
  const [name, i] = id.split('@');
  const paths = ([].concat(auto)[Number(i) || 0]?.paths || []).map((t) => String(t).replace(/\\/g, '/').split('{name}').join(name));
  return `^(?:${paths.map((p) => `${escapeRe(p)}${/\w$/.test(p) ? '(?![A-Za-z0-9_-])' : ''}`).join('|')})`;
}

/** The studio's rules settings with each `from` filter's place taken by its `to` filters, read sets included. */
function withSplit(rules, replace) {
  const s0 = rules.shards;
  const shards = { ...(Array.isArray(s0) ? { filters: s0 } : s0 === true ? {} : s0) };
  const focus = { ...rules.focus, map: [...(rules.focus?.map || [])] };
  const reads = { ...shards.reads };
  let filters = [...(shards.filters || [])];
  for (const x of replace) {
    if (x.kind === 'own') {
      focus.map = focus.map.flatMap((m) => (m.filter === x.from[0] ? x.to.map((filter) => ({ ...m, filter })) : [m]));
      focus.map.push(...x.match.flatMap((match) => x.to.map((filter) => ({ match, filter }))));
      continue;
    }
    if (x.kind === 'rest') shards.rest = x.to.at(-1);
    filters = [...filters.filter((f) => !x.from.includes(f)), ...(x.kind === 'rest' ? x.to.slice(0, -1) : x.to)];
    if (x.reads) for (const f of x.to) reads[f] = x.reads;
  }
  return { ...rules, focus, shards: { ...shards, filters, ...(Object.keys(reads).length ? { reads } : {}) } };
}

let told = '';
/** An engine's settings: the system lanes' (lifecycle.mjs), and the studio's own layout as its accepted split has it. */
export function laneConfig(cfg, o = {}) {
  if (cfg?.[AS_WRITTEN]) return cfg;
  const { root = REPO_ROOT, engine } = o;
  const rec = cfg?.rules?.shards && cfg.rules.focus ? readJson(splitFile(root, engine), null) : null;
  if (!rec?.accepted) return systemLanes(cfg, o);
  if (rec.base !== baseOf(cfg, root)) {
    const line = `[test-split] ${engine}: the accepted split was made for another layout or target: the studio's own parts run`;
    if (told !== line) process.stderr.write(`${line}\n`);
    told = line;
    return systemLanes(cfg, o);
  }
  return systemLanes({ ...cfg, rules: withSplit(cfg.rules, rec.replace) }, o);
}

/**
 * After a rules run (harness/engine-rules.mjs runRulesAt): a layout that needs a split is proposed to the overseer, once; an
 * accepted one is made again for the new times, its classes staying where they are while they fit. result: the run's, given
 * back as it is.
 */
export function afterRun(root, engine, result, { emit = emitEvent } = {}) {
  if (['pass', 'red'].includes(result?.status) && result.mode !== 'names') propose(root, engine, emit);
  return result;
}

function propose(root, engine, emit) {
  try {
    const cfg = engineTarget(engine, { root })?.cfg;
    if (!cfg?.rules?.shards) return;
    const rec = readJson(splitFile(root, engine), null) || {};
    const base = baseOf(cfg, root);
    const accepted = rec.accepted && rec.base === base ? rec.accepted : null;
    const p = proposeSplit({ root, engine, prev: rec.base === base ? rec.shards : {} });
    if (accepted && p.ok) { save(root, engine, { base, accepted, p }); return; }
    const what = p.ok ? sha1Hex(p.before.map((x) => `${x.filter}|${x.over}`).join('\n'), 12) : sha1Hex(p.why.replace(/[\d.]+/g, ''), 12);
    if (!p.needed || rec.told === what) return;
    save(root, engine, { base, accepted: null, p, told: what });
    emit({ type: 'engine.test_split', agent: 'gates', to: 'overseer', track: `engine:${engine}`, status: 'warn',
      msg: sayOf(engine, p).slice(0, 400),
      meta: { engine, needed: true, parts: p.before.length, after: p.after.length, twice: p.twice.length } });
  } catch (err) {
    process.stderr.write(`[test-split] ${engine}: no split was proposed: ${err.message}\n`);
  }
}
const save = (root, engine, { base, accepted, p, told: t = null }) => writeJson(splitFile(root, engine), { base, accepted, told: t,
  replace: p.replace,  shards: p.shards || {}, before: p.before, after: p.after, at: new Date().toISOString() });

function sayOf(engine, p) {
  if (!p.ok) return `The ${engine} test parts cannot be split: ${p.why}`;
  const long = p.before.filter((x) => x.over).map((x) => `${x.filter} ${x.minutes} min`);
  const why = [long.length ? `over the target: ${listCut(long, 3)}` : '', p.twice.length ? `${p.twice.length} class(es) run twice` : '']
    .filter(Boolean).join('; ');
  const most = Math.max(...p.after.map((x) => x.minutes));
  return `The ${engine} test parts want a new split (${why}): ${p.before.length} parts become ${p.after.length}, the longest `
    + `${most} min, each test once. See it: node harness/test-split.mjs --engine ${engine}. Take it: the same with accept --by <name>`;
}

// ---------- the times of parts that run at once ----------

/**
 * A part's command with its own times file: "{part}" in it, or the one file rules.times names, gets the part's mark. A command
 * that names neither comes back as it is.
 */
export function partCommand(command, part, times = '') {
  if (!part) return command.split('{part}').join('all');
  const mark = `part-${sha1Hex(part, 8)}`;
  if (command.includes('{part}')) return command.split('{part}').join(mark);
  const file = times && !/[*?]/.test(times) ? path.posix.basename(times) : '';
  return file && command.includes(file) ? command.split(file).join(marked(file, mark)) : command;
}
/** "times.trx" -> "times.part-1a2b3c4d.trx"; harness/rules-times.mjs reads it beside the file rules.times names. */
const marked = (file, mark) => { const e = path.posix.extname(file); return `${file.slice(0, file.length - e.length)}.${mark}${e}`; };

// ---------- Play Mode ----------

/**
 * { playParts: [{ run: [class] } | { without: [class] }] } when the selection's classes take longer together than one Play Mode
 * run may, else {}. The last part names what the others run, so a class with no time still runs. play: a playSelection result.
 */
export function playPartsHint({ root = REPO_ROOT, engine, play, cfg = {} }) {
  if (!['focus', 'full'].includes(play?.mode)) return {};
  const timed = timingsOf(root, engine, 'PlayMode');
  const wanted = play.mode === 'full' ? null : String(play.filter).split(playFocusConfig(cfg)?.join || ';');
  if (wanted?.some((f) => !/^[\w.]+$/.test(f))) return {};
  const mine = [...timed].filter(([c]) => !wanted || wanted.some((f) => c === f || c.startsWith(`${f}.`)));
  const game = gameOf(root);
  const plan = planShards({ cfg: { ...testsOf(game), playModeIncluded: true, targetShardMaxMin: outputsOfConfig(game).playPartMin },
    fixtures: mine.map(([name, t]) => ({ name, lane: 'play', platform: 'PlayMode', runner: 'engine', sec: t.emaSec })) });
  if (plan.shards.length < 2) return {};
  const parts = plan.shards.map((s) => s.fixtures);
  return { playParts: [...parts.slice(0, -1).map((run) => ({ run })), { without: parts.slice(0, -1).flat() }] };
}

// ---------- the overseer's command ----------

export function decide(root, engine, sub, by) {
  const no = mayAccept({ by, root });
  if (no) return { code: 3, text: `Refused: ${no}` };
  const cfg = engineTarget(engine, { root })?.cfg || {};
  const p = sub === 'accept' ? proposeSplit({ root, engine }) : { ok: true, replace: [], before: [], after: [], stay: [] };
  if (!p.ok || (sub === 'accept' && !p.replace.length)) {
    return { code: 1, text: p.why || 'The parts are within the target and no class runs twice: nothing to take.' };
  }
  save(root, engine, { base: baseOf(cfg, root), accepted: sub === 'accept' ? { by, at: new Date().toISOString() } : null, p });
  emitEvent({ type: 'engine.test_split', agent: by, track: `engine:${engine}`, status: 'ok',
    msg: `${by}: ${sub} of the ${engine} test split`, meta: { engine, decision: sub } });
  const note = p.stay.length ? ` These stay whole, give each its own entry in rules.focus.map: ${listCut(p.stay, 5)}.` : '';
  if (sub === 'drop') return { code: 0, text: 'Dropped: the studio\'s own parts run.' };
  return { code: 0, text: `Taken: ${p.before.length} parts become ${p.after.length} from the next run on.${note}` };
}

function main(argv) {
  const engine = flagOf(argv)('engine') || Object.keys(gameOf(REPO_ROOT).engines || {})[0] || 'unity';
  if (['accept', 'drop'].includes(argv[0])) {
    const r = decide(REPO_ROOT, engine, argv[0], flagOf(argv)('by'));
    console.log(r.text);
    return r.code;
  }
  const p = proposeSplit({ engine });
  if (argv.includes('--json')) { console.log(JSON.stringify(p, null, 1)); return p.ok ? 0 : 1; }
  if (!p.ok) { console.log(`No proposal: ${p.why}.`); return 1; }
  const flags = (x) => `${x.over ? ' over the target' : ''}${x.third ? ' over a third of the test time' : ''}`;
  const row = (x) => `  ${x.minutes} min (${x.share}%)${flags(x)}  ${x.filter.slice(0, 160)}`;
  const line = (what, list) => (list.length ? [`${what}: ${listCut(list, 10)}`] : []);
  console.log(['Now:', ...p.before.map(row), 'Proposed:', ...p.after.map(row), ...p.warnings.map((w) => `  ${w}`),
    ...line('Run twice now', p.twice), ...line('Not a list of test names, left as it is', p.unread),
    ...line('From a "$1" entry of rules.focus.map, left as it is', p.stay)].join('\n'));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
