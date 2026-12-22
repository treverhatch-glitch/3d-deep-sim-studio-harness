/**
 * harness/pipelines/train-verify/own-quarantine.mjs — the quarantines a train adds by itself, each on evidence in its own
 * records, never on the caller's word, with one open fix task, for 48 hours at most.
 *   quarantineBisectOverBudget   a post-land bisect estimated over twoPhase.maxBlockingBisectMin
 *   quarantineOnRecord           a test red after another one and green alone (rule order_dependent), or a post-land red
 *                                whose revert conflicts (rule revert_conflict)
 * One train adds at most owner-acts.mjs STAND_IN_QUARANTINE.max tests, and engines.<x>.quarantineMax holds for all. A
 * refusal stores nothing and says why in one event. fileFixTask puts the fix task on the board.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from '../../event.mjs';
import { STAND_IN_QUARANTINE as CAP } from '../../owner-acts.mjs';
import { activeQuarantine, cfgOf, quarantineLimits, updateList } from '../../engine-quarantine.mjs';
import { BISECT_QUARANTINE_HOURS, BISECT_OVER_BUDGET_RULE, openBisectFixTask, taskOnBoard } from '../../bisect-budget.mjs';
import { autoFlaky } from '../../engine-flakes.mjs';
import { nameRule } from './names.mjs';

const HOUR = 3600000;
export const ORDER_RULE = 'order_dependent';
export const CONFLICT_RULE = 'revert_conflict';
const clean = (tests) => [...new Set((tests || []).map(String).filter(Boolean))].sort();
const no = (kind, why) => ({ kind, why });

/** The entry in force that covers a test and carries a fix task, by the judge's own name rule. */
const coverOf = (live, test) => live.find((e) => e.task && nameRule(test, e.test));

/** Why these many tests are too many for one train or for the studio, or null. */
function capRefusal({ root, engine, names, train, live }) {
  if (!names.length) return no('quarantine-refused', 'the red names no test');
  if (names.length > CAP.max) {
    return no('whole-suite-red', `${names.length} tests are red, more than the ${CAP.max} one train may quarantine: a whole-suite red`);
  }
  const mine = live.filter((e) => train && e.train === train && !names.includes(e.test));
  if (mine.length + names.length > CAP.max) {
    return no('quarantine-refused', `train ${train} quarantined ${mine.length} test(s) already (at most ${CAP.max} per train)`);
  }
  const { max } = quarantineLimits(cfgOf(root, engine));
  const others = live.filter((e) => !names.includes(e.test)).length;
  if (others + names.length > max) {
    return no('quarantine-refused', `${others} test(s) are quarantined already (engines.${engine}.quarantineMax ${max})`);
  }
  return null;
}

/** Why the post-land record of this tip does not prove these tests red, or null. */
async function recordRefusal({ root, engine, names, tip }) {
  const { readState } = await import('../../two-phase-state.mjs');
  const v = readState(root, engine).verify;
  const red = v?.tip === tip && v.results?.find((x) => x.status === 'red' && x.commit === tip);
  if (red && names.every((n) => red.failures?.includes(n))) return null;
  return no('quarantine-refused', `the post-land record of ${String(tip).slice(0, 8)} has no red that names these tests`);
}

/** Stores the entries for `hours` from now; until. */
function store({ root, engine, names, why, task, train, rule, now }) {
  const at = new Date(now).toISOString();
  const until = new Date(now + BISECT_QUARANTINE_HOURS * HOUR).toISOString();
  const added = names.map((test) => ({ test, by: `${engine}-train`, why, at, until, task, train, autoLiftOnTaskDone: true, rule }));
  updateList(root, engine, (cur) => [...cur.filter((e) => !names.includes(e.test)), ...added]);
  return until;
}

/**
 * The train's own step when a post-land bisect is estimated over twoPhase.maxBlockingBisectMin: the red tests are
 * quarantined for 48 h with one P0 fix task that is on the board. { ok, tests, until, task, rule } or { ok: false, kind,
 * why } with nothing stored; either way one event carries the counts. Tests a quarantine with a fix task covers already
 * are { ok, already }: no second task.
 */
export async function quarantineBisectOverBudget(a = {}) {
  const { root, engine = 'unity', tests = [], from = '', tip = '', failureMessages = [], logExcerpt = '' } = a;
  const { estimatedBisectMin = 0, maxMin = 90, train = '', now = Date.now(), createTask = null, emit = emitEvent } = a;
  const names = clean(tests);
  const by = `${engine}-train`;
  const rule = BISECT_OVER_BUDGET_RULE;
  const say = (type, msg, meta) => emit({
    type, agent: by, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: msg.slice(0, 600),
    meta: { engine, tests: names.slice(0, 20), failing: names.length, train, tip, estimatedBisectMin, maxMin, rule, ...meta },
  });
  const refuse = (x) => {
    say(`task.train.${engine}.bisect_over_budget`,
      `no bisect (estimated ${estimatedBisectMin} min, budget ${maxMin}) and nothing quarantined: ${x.why}`,
      { quarantined: 0, kind: x.kind });
    return { ok: false, ...x };
  };
  const live = activeQuarantine(root, engine, now);
  const covered = names.map((n) => coverOf(live, n));
  if (names.length && covered.every(Boolean)) {
    const { task, until, rule: was = null } = covered[0];
    return { ok: true, already: true, tests: names, task, until, rule: was };
  }
  const ran = train && Number(estimatedBisectMin) > Number(maxMin);
  const refused = capRefusal({ root, engine, names, train, live })
    || (ran ? await recordRefusal({ root, engine, names, tip }) : no('quarantine-refused', 'no train ran over its bisect budget'));
  if (refused) return refuse(refused);
  const opened = openBisectFixTask(root, {
    engine, tests: names, failureMessages, logExcerpt, from, tip, estimatedBisectMin, maxMin, train, createTask,
  });
  const { task } = opened;
  if (!task || !taskOnBoard(root, task)) {
    return refuse({ kind: 'quarantine-refused', why: opened.why || `the fix task ${task} is not open on the board` });
  }
  const span = `${String(from).slice(0, 8)}..${String(tip).slice(0, 8)}`;
  const why = `${rule}: estimated ${estimatedBisectMin}m > ${maxMin}m (${span})`;
  const until = store({ root, engine, names, why, task, train, rule, now });
  say('engine.quarantine.added',
    `${by} quarantined ${names.length} test(s) until ${until.slice(0, 16)} (fix task ${task}): bisect skipped, ${why}`,
    { quarantined: names.length, until, task, autoLiftOnTaskDone: true });
  return { ok: true, tests: names, until, task, rule, autoLiftOnTaskDone: true, handoffFile: opened.handoffFile };
}

/** The open task of this title on the board, or null. */
function openTask(root, title) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'studio', 'NEXT.md'), 'utf8'); } catch { return null; }
  const line = text.split(/\r?\n/).find((l) => /^[-*]\s+\[[^xX]\]\s/.test(l) && l.includes(title));
  return /\*\*([A-Z]+-\d+)\*\*/.exec(line || '')?.[1] || null;
}

/** The board command's new task: { task } or { why }. */
function addTask(root, engine, title) {
  if (path.resolve(root) !== path.resolve(REPO_ROOT)) {
    return { why: `${root} is not this harness's studio: no board command to file the fix task` };
  }
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'task.mjs');
  const args = [cli, 'add', title, '--role', 'engine-porter', '--priority', 'P1', '--track', `engine:${engine}`];
  const by = process.env.STUDIO_PRODUCER_NAME || 'producer';
  const r = spawnSync(process.execPath, [...args, '--agent', by], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const task = /"id":\s*"([A-Z]+-\d+)"/.exec(String(r.stdout || ''))?.[1];
  const said = String(r.error?.message || r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0];
  return task ? { task } : { why: `the fix task was not filed: ${said.slice(0, 200)}` };
}

/**
 * One fix task (P1, the engine's porter) with its note in the handoff file; the open one of the same title when there is
 * one. { task } or { task: null, why }.
 */
export function fileFixTask(root, { engine, title, note = '', createTask = null }) {
  const had = openTask(root, title);
  const file1 = () => (createTask ? { task: createTask({ root, engine, title, note }) } : addTask(root, engine, title));
  const { task = null, why = '' } = had ? { task: had } : file1();
  if (!task) return { task: null, why: why || 'the fix task was not filed' };
  if (note && !had) {
    const file = path.join(root, 'studio', 'handoffs', `${task}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `\n## ${new Date().toISOString()} (${engine} train)\n${note}\n`);
  }
  return { task };
}

/** The train's own record behind a rule: '' or why it does not hold these tests. */
async function evidenceRefusal(a) {
  if (a.rule === CONFLICT_RULE) return recordRefusal(a);
  const auto = autoFlaky(a.root, a.engine, a.now);
  const bad = a.names.find((t) => !(auto[t]?.kind === 'order' && auto[t].train === a.train && auto[t].after));
  return bad ? no('quarantine-refused', `train ${a.train} has no record of ${bad} red after another test and green alone`) : null;
}

/**
 * Quarantines the tests of an order-dependent red or of a post-land red that cannot be reverted. task: the task that fixes
 * it (else title and note file one). { ok, tests, task, until } | { ok: false, kind, why }: nothing stored.
 */
export async function quarantineOnRecord(a = {}) {
  const { root, engine = 'unity', tests = [], rule, train = '', tip = '', why = '', title = '', note = '', emit = emitEvent } = a;
  const now = a.now || Date.now();
  const names = clean(tests);
  const live = activeQuarantine(root, engine, now);
  const say = (type, msg, meta) => emit({ type, agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`,
    msg: msg.slice(0, 600), meta: { engine, tests: names.slice(0, 20), train, rule, ...meta } });
  const covered = names.map((n) => coverOf(live, n));
  if (names.length && covered.every(Boolean)) {
    return { ok: true, already: true, tests: names, task: covered[0].task, until: covered[0].until };
  }
  const refused = capRefusal({ root, engine, names, train, live })
    || await evidenceRefusal({ root, engine, names, rule, train, tip, now });
  const filed = refused ? {} : a.task ? { task: a.task } : fileFixTask(root, { engine, title, note, createTask: a.createTask });
  const off = refused || (filed.task && taskOnBoard(root, filed.task) ? null
    : no('quarantine-refused', filed.why || `the fix task ${filed.task} is not open on the board`));
  if (off) {
    say('test.quarantine_proposed', `${names.slice(0, 3).join(', ')}: ${why}; not quarantined: ${off.why}`, { kind: off.kind });
    return { ok: false, ...off };
  }
  const until = store({ root, engine, names, why, task: filed.task, train, rule, now });
  say('engine.quarantine.added',
    `${engine}-train quarantined ${names.join(', ')} until ${until.slice(0, 16)} (fix task ${filed.task}): ${why}`,
    { until, task: filed.task, autoLiftOnTaskDone: true });
  return { ok: true, tests: names, task: filed.task, until };
}
