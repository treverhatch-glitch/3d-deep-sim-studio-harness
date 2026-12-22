/**
 * harness/pipelines/train-verify/core.mjs — the one judge of a red run's failing tests. Engine-agnostic.
 *   judgeRed(o)   pure: puts each failing test on the first list that names it (the target's own reds, the quarantine,
 *                 the flaky list, the known reds) or on `blocking`, and says which listed name and which rule matched
 *                 (names.mjs) -> RedVerdict
 *   judgeRun(o)   judgeRed with the lists in force, for one stage of a run, with one record and event per run. pass:
 *                 only quarantined tests are red, and those names are known to be all of the run's failures
 *   wholeList     does the run's own count of failed tests equal the names it gave?
 * engine-quarantine.mjs judged, rules-red-verdict.mjs classifyRedRulesPart and unity-graphics.mjs judgeFailures ask
 * judgeRed, so a name is quarantined for all of them or for none. Other modules import harness/red-verdict.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { definePipeline, runPipelineSync } from '../run.mjs';
import { emitEvent } from '../../event.mjs';
import { readJson } from '../../fsafe.mjs';
import { activeQuarantine } from '../../engine-quarantine.mjs';
import { redListsOf } from '../../rules-red-verdict.mjs';
import { autoFlakyNames } from '../../engine-flakes.mjs';
import { testMatcher } from './names.mjs';
import { pruneRecords } from './records.mjs';

const list = (v) => (Array.isArray(v) ? v : []);
const nameOf = (x) => String((typeof x === 'string' ? x : x?.test ?? x?.name) ?? '').trim();
const some = (rows) => `${rows.slice(0, 3).map((x) => x.test).join(', ')}${rows.length > 3 ? ` and ${rows.length - 3} more` : ''}`;

/**
 * failures: names or { name }. targetRed, flaky, knownRed: names (a prefix ends in *); quarantine: names or entries
 * { test, task }. Returns { total, blocking: [{ test, rule: 'unlisted' }], quarantined: [{ test, rule, fixTask }],
 * flaky, knownRed: [{ test, rule }], matchedBy: { test: { list, name, rule } }, quarantinedOnly }. quarantinedOnly: red on
 * quarantined tests, and on nothing else but the target's own reds.
 */
export function judgeRed({ failures = [], targetRed = [], quarantine = [], flaky = [], knownRed = [] } = {}) {
  const tests = [...new Set(list(failures).map(nameOf).filter(Boolean))];
  const lists = [['target-red', targetRed], ['quarantine', quarantine], ['flaky', flaky], ['known-red', knownRed]]
    .map(([id, entries]) => ({ id, entries: list(entries), match: testMatcher(list(entries).map(nameOf)) }));
  const out = { total: tests.length, blocking: [], quarantined: [], flaky: [], knownRed: [], matchedBy: {} };
  for (const test of tests) {
    const on = lists.map((l) => ({ l, hit: l.match(test) })).find((x) => x.hit);
    if (!on) { out.blocking.push({ test, rule: 'unlisted' }); continue; }
    const { name, rule } = on.hit;
    out.matchedBy[test] = { list: on.l.id, name, rule };
    if (on.l.id === 'quarantine') {
      out.quarantined.push({ test, rule, fixTask: on.l.entries.find((e) => nameOf(e) === name && e.task)?.task || null });
    } else out[on.l.id === 'flaky' ? 'flaky' : 'knownRed'].push({ test, rule });
  }
  const own = Object.values(out.matchedBy).filter((m) => m.list === 'target-red').length;
  return { ...out, quarantinedOnly: out.quarantined.length > 0 && out.quarantined.length + own === tests.length };
}

const told = new Set();
/** Says once per process, on stderr, each test that is on a list under another name than its own. */
export function noteLooseMatches(verdict, say = (m) => process.stderr.write(`${m}\n`)) {
  for (const [test, m] of Object.entries(verdict.matchedBy)) {
    const key = `${m.list}|${test}|${m.name}`;
    if (m.rule === 'exact' || told.has(key)) continue;
    told.add(key);
    say(`[red-verdict] ${test} is on the ${m.list} list as ${m.name} (${m.rule} match)`);
  }
}

/** What test runners print of their failed count: dotnet test (one line per assembly), NUnit's console, NUnit's XML. */
const COUNTS = [/^[ \t]*(?:Failed|Passed)![ \t]+-[ \t]+Failed:[ \t]+(\d+)/gm, /^[ \t]*Test Count: \d+, Passed: \d+, Failed: (\d+)/gm,
  /^[ \t]*Failed:[ \t]+(\d+)[ \t]*$/gm, /<test-run\b[^>]*\bfailed="(\d+)"/g];
const CUT_SHORT = /\b(?:abort(?:ed|ing)?|crash(?:ed)?|out of memory|unhandled exception|(?:error|fatal error) [A-Z]{2,}\d+)\b/i;

/**
 * Are a run's n names all its failures? 'whole': every count of failed tests it printed is n. 'short': a count differs, or
 * it says it was cut short, so a failure is missing from the names. 'unknown': it printed no count.
 */
export function listState(text, n) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  if (!n || CUT_SHORT.test(t)) return 'short';
  const sums = COUNTS.map((re) => [...t.matchAll(re)].reduce((sum, m) => sum + Number(m[1]), 0)).filter(Boolean);
  return !sums.length ? 'unknown' : sums.every((x) => x === n) ? 'whole' : 'short';
}
export const wholeList = (text, n) => listState(text, n) === 'whole';

const LOG_MAX = 8 * 1024 * 1024;
/** Was the run ended before its end? Then failures it never reached are missing from its names. */
const endedEarly = (run) => Boolean(run && (run.early || run.storm || run.hung || run.timedOut));
/** What a run printed: its text, else its log (a path under root), else its last lines. */
function textOf({ root, text, run }) {
  if (text || !run) return text;
  if (typeof run.text === 'string') return run.text;
  const f = run.log ? path.resolve(root, run.log) : '';
  return f && fs.existsSync(f) && fs.statSync(f).size < LOG_MAX ? fs.readFileSync(f, 'utf8') : String(run.tail || '');
}

// ---------- the pipeline: the lists in force, the verdict, and whether the list of failures is whole ----------

const pipeline = definePipeline({ domain: 'train-verify', stages: [
  { id: 'names', run: (c) => ({ ok: c.failures.some((x) => nameOf(x)), why: 'the red names no failing test' }) },
  { id: 'quarantine', run: (c) => {
    const live = activeQuarantine(c.root, c.engine);
    c.quarantine = c.names ? [...new Set(c.names)].map((test) => live.find((e) => e.test === test) || { test }) : live;
    return { ok: true, why: `${c.quarantine.length} quarantined name(s)` };
  } },
  { id: 'lists', run: (c) => {
    const lists = redListsOf(c.root, c.engine);
    c.flaky = [...list(c.cfg.flakyTests), ...lists.flaky, ...autoFlakyNames(c.root, c.engine)];
    c.knownRed = lists.knownRed;
    return { ok: true, why: `${c.flaky.length} flaky and ${c.knownRed.length} known red name(s)` };
  } },
  { id: 'judge', run: (c) => {
    c.verdict = judgeRed(c);
    const { matchedBy, blocking, quarantined, flaky, knownRed, quarantinedOnly } = c.verdict;
    const rest = blocking.length ? `${blocking.length} failing test(s) on no list: ${some(blocking)}`
      : `red on listed tests that are not quarantined: ${some([...flaky, ...knownRed])}`;
    return { ok: quarantinedOnly, why: quarantinedOnly ? `red only on quarantined test(s): ${some(quarantined)}` : rest,
      data: { matchedBy, blocking: blocking.slice(0, 50) } };
  } },
  { id: 'whole-list', run: (c) => {
    c.list = endedEarly(c.run) ? 'short' : listState(textOf(c), c.verdict.total);
    const how = c.cfg.quarantineTrustNames === true ? 'quarantineTrustNames is on' : c.list === 'whole'
      ? 'the run counted as many failures as it named' : c.whole && c.list === 'unknown' ? 'the run listed its failures itself' : '';
    const no = c.list === 'short' ? 'the run was cut short or counted failures it did not name'
      : 'the run does not say these are all its failures';
    return { ok: Boolean(how), why: how || `red only on quarantined test(s), but ${no}` };
  } },
] });

const engineCfg = (root, engine) => readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.[engine] || {};

/**
 * One red stage of a run, judged and recorded under <train>-<stage>. names: the quarantined names that count for it
 * (default: the studio's list in force); targetRed: the target's own reds; text: its output, or run: a land run's result
 * (text, log or tail); whole: it handed over its failures as a list; cfg: engines.<x> (default: studio/game.json's);
 * quiet: no record and no event (the same stage judged again). Returns the RedVerdict with { pass, why, record, list }.
 */
export function judgeRun({ root, engine, train = '', stage = 'run', failures = [], names = null, targetRed = [], text = '',
  run = null, whole = false, cfg = null, task = null, quiet = false, emit = emitEvent } = {}) {
  const ctx = { root, engine, failures: list(failures), names, targetRed, text, run, whole,
    cfg: cfg || engineCfg(root, engine), task };
  const r = runPipelineSync(pipeline, ctx, { key: `${train || engine}-${stage}`, root, emit, checkOnly: quiet });
  const v = ctx.verdict || judgeRed({});
  if (r.file) pruneRecords(path.dirname(r.file), `${train || engine}-`);
  if (v.quarantined.length && !quiet) {
    const how = v.quarantined.map((q) => `${q.test} (${q.rule} match with ${v.matchedBy[q.test].name})`);
    emit({ type: 'quarantine.subtracted', agent: 'harness', to: 'overseer', status: r.ok ? 'ok' : 'warn', track: `engine:${engine}`,
      msg: `${stage}${train ? ` of ${train}` : ''}: left out of the red as quarantined: ${how.slice(0, 3).join(', ')}`.slice(0, 400),
      meta: { engine, train, stage, quarantined: v.quarantined.slice(0, 50), blocking: v.blocking.map((b) => b.test).slice(0, 50) } });
  }
  return { ...v, pass: r.ok, why: r.ok ? r.stages.at(-1).why : r.failures[0].why, record: r.file, list: ctx.list || null };
}
