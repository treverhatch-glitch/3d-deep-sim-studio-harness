/**
 * harness/engine-quarantine.mjs — 3.20: engine tests whose red judges no lane for a while (engines.<x>.quarantine in
 * studio/game.json: [{ test, by, why, at, until, task }]).
 *   quarantineEnv   STUDIO_QUARANTINE (names joined by ";") and STUDIO_QUARANTINE_FILE (one per line) for a run; Unity:
 *                   STUDIO_UNITY_QUARANTINE_FILTER, the names as a ready -testFilter value ("!A;!B")
 *   noteAck / quarantineAck   did the land script say "[quarantine] honoured" (or "quarantine": true) when told names?
 *   activeQuarantine  the entries in force; liftDue lifts those past `until` or whose task is done (event, notice)
 *   judged          a run's failing tests with the quarantined ones left out, and whether nothing else was red
 *   addQuarantine / liftQuarantine / quarantineLines   the commands and the `train status` lines
 *   quarantineFilterOf / withQuarantine / namesInForce / staleGreen   the rules check leaves quarantined tests out (rules.quarantineFilter)
 * Adding needs owner-level authority (a protected decision, harness/permission.mjs); a worker never adds one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitEvent } from './event.mjs';
import { readJson, writeJson, withFileLock } from './fsafe.mjs';
import { taskOpen } from './engine-target-red.mjs';
import { mainRoot } from './worktree.mjs';
import { BISECT_QUARANTINE_HOURS, BISECT_OVER_BUDGET_RULE, openBisectFixTask } from './bisect-budget.mjs';

const DAY = 86400000;
const ackFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-quarantine-ack.json`);
const liftFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-quarantine-lifted.json`);
const gameFile = (root) => path.join(root, 'studio', 'game.json');
const cfgOf = (root, engine) => readJson(gameFile(root), {})?.engines?.[engine] || {};
export const quarantineLimits = (cfg = {}) => ({ max: Number(cfg.quarantineMax) > 0 ? Math.floor(Number(cfg.quarantineMax)) : 10, days: Number(cfg.quarantineMaxDays) > 0 ? Number(cfg.quarantineMaxDays) : 7 });
const listOf = (cfg) => (Array.isArray(cfg.quarantine) ? cfg.quarantine.filter((e) => e && typeof e.test === 'string' && e.test.trim()) : []);
const ageOf = (iso, now) => { const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3600000)); return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`; };

const FILTER_UNSAFE = /[;"\r\n]/;
/** The Unity -testFilter value that leaves names out ("!A;!B"; '' for none). A name with ; " or a newline is never in it. */
export const unityQuarantineFilter = (names = []) => [...new Set([...names].map(String).filter((n) => n && !FILTER_UNSAFE.test(n)))].sort().map((n) => `!${n}`).join(';');
export const unsafeQuarantineNames = (names = []) => [...new Set([...names].map(String).filter((n) => FILTER_UNSAFE.test(n)))];

/** Positive -testFilter with exact matches removed and nested quarantined children negated ("P;!P.Flaky"). */
export function unityPositiveFilterArg(tests, q = []) {
  const l = tests.filter((n) => !q.includes(n));
  if (!l.length) return `-testFilter "${tests.join(';')}"`;
  const neg = [...new Set(q.map(String)
    .filter((x) => x && !FILTER_UNSAFE.test(x) && l.some((p) => x.startsWith(`${p}.`))))]
    .sort().map((x) => `!${x}`);
  return `-testFilter "${[...l, ...neg].join(';')}"`;
}

/** EditMode args with quarantine -testFilter added when PlayMode focus suppressed STUDIO_UNITY_QUARANTINE_FILTER. */
export function editModeQuarantineArgs(existing = '', names = []) {
  const base = String(existing || '').trim();
  if (base === 'SKIP' || /(?:^|\s)-testFilter(?:\s|=|$)/.test(base)) return base;
  const uf = unityQuarantineFilter(names);
  if (!uf) return base;
  return base ? `${base} -testFilter "${uf}"` : `-testFilter "${uf}"`;
}

/** The variables a run is told; {} when no name is quarantined. `positive`: the run has a filter of its own (no Unity filter then). */
export function quarantineEnv(root, engine, names = [], positive = false) {
  const list = [...new Set([...names].map(String).filter(Boolean))].sort();
  if (!list.length) return {};
  const env = { STUDIO_QUARANTINE: list.join(';') };
  const uf = engine === 'unity' && !positive ? unityQuarantineFilter(list) : '';
  if (uf) env.STUDIO_UNITY_QUARANTINE_FILTER = uf;
  const f = path.join(root, '.studio', 'engine', `${engine}-quarantine.txt`);
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${list.join('\n')}\n`); env.STUDIO_QUARANTINE_FILE = f; } catch { /* the variable alone */ }
  return env;
}

export function noteAck(root, engine, r, told) {
  if (!told || !r || !['pass', 'red'].includes(r.status)) return;
  try { writeJson(ackFile(root, engine), { honoured: Boolean(r.quarantineAck), ...(r.quarantineWhy ? { why: r.quarantineWhy } : {}), at: new Date().toISOString() }); } catch { /* a record only */ }
}

export const quarantineAck = (root, engine) => { const j = readJson(ackFile(root, engine), {}); return typeof j.honoured === 'boolean' ? j.honoured : null; };

/** Why an entry is no longer in force, or '' (until passed, the age cap, its task done). */
const endOf = (root, e, days, now) => {
  const until = Math.min(Date.parse(e.until) || Infinity, (Date.parse(e.at) || now) + days * DAY);
  if (now >= until) return `its time is up (${new Date(until).toISOString().slice(0, 16)})`;
  if (e.task && !taskOpen(root, e.task)) return `its task ${e.task} is done`;
  return '';
};

export function activeQuarantine(root, engine, now = Date.now()) {
  const cfg = cfgOf(root, engine);
  const { days } = quarantineLimits(cfg);
  return listOf(cfg).filter((e) => !endOf(root, e, days, now));
}

const lockGame = (root, fn) => withFileLock('game-json', fn, { dir: path.join(root, '.studio', 'locks') });
const writeList = (root, engine, list) => lockGame(root, () => {
  const j = readJson(gameFile(root), {});
  j.engines = j.engines || {};
  j.engines[engine] = { ...(j.engines[engine] || {}), quarantine: list };
  writeJson(gameFile(root), j);
});
const updateList = (root, engine, mutate) => lockGame(root, () => {
  const j = readJson(gameFile(root), {});
  j.engines = j.engines || {};
  const cur = listOf(j.engines[engine] || {});
  const next = mutate(cur, j);
  if (next === null) return false;
  j.engines[engine] = { ...(j.engines[engine] || {}), quarantine: next };
  writeJson(gameFile(root), j);
  return true;
});

const lifted = (root, engine, e, why, by) => {
  const rec = { test: e.test, why, by, at: new Date().toISOString() };
  try { writeJson(liftFile(root, engine), [...readJson(liftFile(root, engine), []).slice(-19), rec]); } catch { /* the event has it */ }
  emitEvent({ type: 'engine.quarantine.lifted', agent: by, to: 'producer', status: 'ok', track: `engine:${engine}`, msg: `${e.test} is out of quarantine: ${why}. Its red judges lanes again.`.slice(0, 600), meta: { engine, test: e.test, why, entry: e } });
};

/** Lift every entry no longer in force (each: one event, one line in train status for a day). The entries lifted. */
export function liftDue(root, engine, now = Date.now(), by = `${engine}-train`) {
  try {
    let gone = [];
    lockGame(root, () => {
      const cfg = cfgOf(root, engine);
      const { days } = quarantineLimits(cfg);
      const all = listOf(cfg);
      gone = all.map((e) => ({ e, why: endOf(root, e, days, now) })).filter((x) => x.why);
      if (!gone.length) return;
      writeList(root, engine, all.filter((e) => !gone.some((x) => x.e === e)));
    });
    for (const { e, why } of gone) lifted(root, engine, e, why, by);
    return gone;
  } catch { return []; }
}

/** A run's failing tests less the quarantined; `only`: it was red on quarantined tests and nothing else. */
export function judged(failures = [], names = []) {
  const q = new Set(names);
  const left = failures.filter((n) => !q.has(n));
  return { failures: left, only: failures.length > 0 && !left.length };
}

const NAME_SAFE = /^[\w.+<>`,-]+$/;

/** rules.quarantineFilter: { term: "...{test}...", join, whole: "...{terms}..." } or null; errors for the config's list. */
export function quarantineFilterOf(v) {
  if (v === undefined || v === null || v === false) return { qf: null, errors: [] };
  const ok = v && typeof v === 'object' && typeof v.term === 'string' && v.term.includes('{test}') && typeof v.whole === 'string' && v.whole.includes('{terms}');
  return ok ? { qf: { term: v.term, join: typeof v.join === 'string' ? v.join : '&', whole: v.whole }, errors: [] } : { qf: null, errors: ['rules.quarantineFilter is left out: it needs "term" with {test} and "whole" with {terms} (and "join", default "&")'] };
}

/** The quarantined names a rules run leaves out: the list in force and the run's STUDIO_QUARANTINE (a train's own), safe names only. */
export function namesInForce(root, engine, env = process.env) {
  let act = [];
  try { act = activeQuarantine(root, engine).map((e) => e.test); } catch { /* none */ }
  return [...new Set([...act, ...String(env?.STUDIO_QUARANTINE || '').split(';')].map((x) => x.trim()).filter((x) => x && NAME_SAFE.test(x)))].sort();
}

function filterIndex(command, filter) {
  if (!filter) return -1;
  const esc = filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:--filter|-testFilter)(?:\\s+|=)(["']?)(${esc})\\1(?=\\s|$)`, 'g');
  let hit = -1;
  for (const m of command.matchAll(re)) hit = m.index + m[0].length - m[1].length - filter.length;
  return hit >= 0 ? hit : command.lastIndexOf(filter);
}

/**
 * A rules command with the quarantined tests left out: a command built with `filter` gets "(filter)<join><terms>" in its
 * place; one with no filter (a whole run, a shard without one) gets "whole" appended. Unchanged with no names or no qf.
 */
export function withQuarantine(command, filter, qf, names = []) {
  if (!qf || !names.length || !command) return command;
  const terms = names.map((n) => qf.term.split('{test}').join(n)).join(qf.join);
  const i = filterIndex(command, filter);
  return i >= 0 ? `${command.slice(0, i)}(${filter})${qf.join}${terms}${command.slice(i + filter.length)}` : `${command} ${qf.whole.split('{terms}').join(terms)}`;
}

/** A kept rules green earned with tests left out is stale once one of them is lifted: why, or ''. */
export function staleGreen(root, engine, hit) {
  const ex = Array.isArray(hit?.excluded) ? hit.excluded : [];
  if (!ex.length) return '';
  const now = new Set(namesInForce(root, engine, {}));
  const gone = ex.filter((n) => !now.has(n));
  return gone.length ? `its kept green was earned with ${gone.slice(0, 3).join(', ')} left out by the quarantine, now lifted: it runs again` : '';
}

const parseUntil = (v, now) => {
  if (!v) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([hd])$/i.exec(String(v).trim());
  if (m) return new Date(now + Number(m[1]) * (m[2].toLowerCase() === 'h' ? 3600000 : DAY)).toISOString();
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};

/**
 * Who may add: an owner-level (protected) decision; never a worker, never without --by. { ok, why, standIn }. 3.40 (g):
 * standIn: a launched Producer/Director session, a beta agent or outside signer, or the owner proxy (owner-acts.mjs limits).
 */
async function mayAdd({ by, env, root }) {
  const pm = await import('./permission.mjs');
  if (!by) return { ok: false, why: 'say who adds it: --by <name>' };
  if (pm.WORKER_NAME.test(by) || pm.WORKER_NAME.test(String(env.STUDIO_LOCK_OWNER || ''))) return { ok: false, why: `a worker (${pm.WORKER_NAME.test(by) ? by : env.STUDIO_LOCK_OWNER}) never quarantines a test: hand the task back with a note naming the test, and ask the owner` };
  const actor = pm.actorOf({ env, root });
  const d = pm.mayDecide('protected', actor, { root });
  if (!d.ok) return { ok: false, why: `quarantine is an owner-level engine setting: ${d.why}` };
  const standIn = actor.tier !== 'outside' || pm.standInMay('protected', { by, env, root }).ok || Boolean(pm.ownerStandInRole({ by, env }));
  return { ok: true, standIn };
}

/** The longest a test red on the target alone is quarantined by the train itself (hours). */
export const TARGET_RED_HOURS = 48;
/**
 * Tests red on the target alone, owned by no lane of the train: quarantined for TARGET_RED_HOURS with one fix task, so the
 * green lanes land in the same train. The permission is the owner's engines.<x>.targetRed "past" in studio/game.json; without
 * it nothing is stored and one test.quarantine_proposed event asks. { ok, until, task } or { ok: false, proposed, why }.
 */
export async function quarantineTargetRed({ root, engine, tests = [], train = '', now = Date.now(), target = 'the target' } = {}) {
  const names = [...new Set((tests || []).map(String).filter(Boolean))].sort();
  const cfg = cfgOf(root, engine);
  const by = `${engine}-train`;
  if (!names.length) return { ok: false, why: 'no test named' };
  if (cfg.targetRed !== 'past') {
    const why = `engines.${engine}.targetRed is not "past": the owner has not allowed the train to quarantine tests red on ${target} alone`;
    emitEvent({
      type: 'test.quarantine_proposed', agent: by, to: 'producer', status: 'warn', track: `engine:${engine}`,
      msg: (`${names.length} test(s) are red on ${target} alone (${names.slice(0, 3).join(', ')}): ${why}. `
        + `To allow it: set engines.${engine}.targetRed to "past", or quarantine them by hand.`).slice(0, 600),
      meta: { engine, tests: names.slice(0, 20), train },
    });
    return { ok: false, proposed: true, why };
  }
  const { max } = quarantineLimits(cfg);
  const keep = activeQuarantine(root, engine, now).filter((e) => !names.includes(e.test));
  if (keep.length + names.length > max) {
    return { ok: false, why: `${keep.length} test(s) are quarantined already (engines.${engine}.quarantineMax ${max})` };
  }
  const { targetRedTask } = await import('./engine-target-red.mjs');
  const task = targetRedTask(root, { engine, target, source: 'the target alone', tests: names, train })?.task || null;
  const until = new Date(now + TARGET_RED_HOURS * 3600000).toISOString();
  const why = `red on ${target} alone${train ? ` (train ${train})` : ''}; no lane owns it`;
  const added = names.map((test) => ({ test, by, why, at: new Date(now).toISOString(), until, ...(task ? { task } : {}) }));
  updateList(root, engine, (cur) => [...cur.filter((e) => !names.includes(e.test)), ...added]);
  emitEvent({
    type: 'engine.quarantine.added', agent: by, to: 'producer', status: 'warn', track: `engine:${engine}`,
    msg: (`${by} quarantined ${names.length} test(s) red on ${target} alone until ${until.slice(0, 16)}`
      + `${task ? ` (fix task ${task})` : ''}: ${names.slice(0, 3).join(', ')}. Their red judges no lane meanwhile.`).slice(0, 600),
    meta: { engine, tests: names.slice(0, 20), until, task, train, hours: TARGET_RED_HOURS },
  });
  return { ok: true, until, task };
}

/**
 * U-1219a (Owner Decision D8): auto-quarantine failing tests when estimated bisect exceeds maxBlockingBisectMin
 * (48 h TTL, autoLiftOnTaskDone: true, rule: "bisect_over_budget") and open a P0 fix task with full failure details.
 */
export async function quarantineBisectOverBudget({
  root, engine = 'unity', tests = [], from = '', tip = '', failureMessages = [], logExcerpt = '',
  estimatedBisectMin = 0, maxMin = 90, train = '', by = null, now = Date.now(), createTask = null,
} = {}) {
  const names = [...new Set((tests || []).map(String).filter(Boolean))].sort();
  const actor = String(by || `${engine}-train`).trim().slice(0, 60);
  const until = new Date(now + BISECT_QUARANTINE_HOURS * 3600000).toISOString();
  const opened = openBisectFixTask(root, {
    engine, tests: names, failureMessages, logExcerpt, from, tip, estimatedBisectMin, maxMin, train, createTask,
  });
  const task = opened.task;
  const span = `${String(from).slice(0, 8)}..${String(tip).slice(0, 8)}`;
  const why = `${BISECT_OVER_BUDGET_RULE}: estimated ${estimatedBisectMin}m > ${maxMin}m (${span})`;
  if (names.length) {
    const added = names.map((test) => ({
      test, by: actor, why: why.slice(0, 300), at: new Date(now).toISOString(), until,
      task, autoLiftOnTaskDone: true, rule: BISECT_OVER_BUDGET_RULE,
    }));
    updateList(root, engine, (cur) => [...cur.filter((e) => !names.includes(e.test)), ...added]);
    const note = `${actor} auto-quarantined ${names.length} test(s) (${BISECT_OVER_BUDGET_RULE})`;
    emitEvent({
      type: 'engine.quarantine.added', agent: actor, to: 'producer', status: 'warn', track: `engine:${engine}`,
      msg: `${note} until ${until.slice(0, 16)} (${task})`.slice(0, 600),
      meta: { engine, tests: names.slice(0, 20), until, task, train, rule: BISECT_OVER_BUDGET_RULE, autoLiftOnTaskDone: true },
    });
  }
  return { ok: true, tests: names, until, task, rule: BISECT_OVER_BUDGET_RULE, autoLiftOnTaskDone: true, handoffFile: opened.handoffFile };
}

export async function addQuarantine(root, engine, opts = {}) {
  const { test, why, until, task, by, rule = null, autoLiftOnTaskDone = false, env = process.env, now = Date.now() } = opts;
  if (!test || !why) return { ok: false, message: 'quarantine add needs --test <name> and --why <text>' };
  const isOverBudget = rule === BISECT_OVER_BUDGET_RULE && Boolean(task);
  const may = isOverBudget ? { ok: true, standIn: true } : await mayAdd({ by, env, root });
  if (!may.ok) return { ok: false, message: `Refused: ${may.why}` };
  const cfg = cfgOf(root, engine);
  const { max, days } = quarantineLimits(cfg);
  const u = parseUntil(until, now);
  if (u === undefined) return { ok: false, message: `--until ${until}: an ISO time or a span such as 12h or 3d` };
  const live = activeQuarantine(root, engine, now).filter((e) => e.test !== test);
  if (live.length >= max) return { ok: false, message: `Refused: ${live.length} test(s) are quarantined already (engines.${engine}.quarantineMax ${max}): lift one first` };
  // 3.40 (g): a stand-in's quarantine: at most 3 in force and 72 h ahead (no --until: 72 h); D8 over-budget: <= 48 h.
  const { standInNeverQuarantine, standInNeverWhy, STAND_IN_QUARANTINE } = await import('./owner-acts.mjs');
  const maxH = isOverBudget ? BISECT_QUARANTINE_HOURS : (may.standIn && !u ? Math.min(days * 24, STAND_IN_QUARANTINE.hours) : days * 24);
  const cap = new Date(now + maxH * 3600000).toISOString();
  const finalUntil = u && u < cap ? u : cap;
  const over = !isOverBudget && may.standIn ? standInNeverQuarantine({ count: live.length + 1, until: finalUntil, now }) : null;
  if (over) return { ok: false, message: `Refused: ${standInNeverWhy(over)}` };
  const e = {
    test, by, why: String(why).slice(0, 300), at: new Date(now).toISOString(), until: finalUntil,
    ...(task ? { task } : {}), ...(rule ? { rule } : {}), ...(autoLiftOnTaskDone || isOverBudget ? { autoLiftOnTaskDone: true } : {}),
  };
  updateList(root, engine, (cur) => [...cur.filter((x) => x.test !== test), e]);
  emitEvent({ type: 'engine.quarantine.added', agent: by, to: 'producer', status: 'warn', track: `engine:${engine}`, msg: `${by} quarantined ${test} until ${e.until.slice(0, 16)}${task ? ` (until ${task} lands)` : ''}: ${e.why}. Its red judges no lane meanwhile.`.slice(0, 600), meta: { engine, entry: e } });
  return { ok: true, message: `Quarantined ${test} until ${e.until.slice(0, 16)} UTC${task ? ` or until ${task} is done` : ''}: the engine runs are told (STUDIO_QUARANTINE) and its red judges no lane.` };
}

export function liftQuarantine(root, engine, { test, by } = {}) {
  if (!test || !by) return { ok: false, message: 'quarantine lift needs --test <name> and --by <who>' };
  let found = null;
  updateList(root, engine, (all) => {
    found = all.find((x) => x.test === test) || null;
    return found ? all.filter((x) => x !== found) : null;
  });
  if (!found) return { ok: false, message: `${test} is not quarantined for ${engine}` };
  lifted(root, engine, found, `lifted by ${by}`, by);
  return { ok: true, message: `Lifted ${test}: its red judges lanes again.` };
}

export function quarantineLines(root, engine, now = Date.now()) {
  const L = activeQuarantine(root, engine, now).map((e) => `Quarantined: ${e.test} (${ageOf(e.at, now)} ago by ${e.by}: ${e.why}; until ${String(e.until).slice(0, 16)}${e.task ? ` or ${e.task} done` : ''})`);
  const ack = readJson(ackFile(root, engine), {});
  if (L.length && ack.honoured === false && ack.why) L.push(`The land script did not honour the quarantine: ${ack.why}`);
  for (const x of readJson(liftFile(root, engine), [])) if (now - Date.parse(x.at) < DAY) L.push(`Out of quarantine ${ageOf(x.at, now)} ago: ${x.test} (${x.why})`);
  return L;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const a = process.argv.slice(2);
  const fl = (k) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : null);
  const root = mainRoot();
  const engine = fl('engine') || 'unity';
  const r = a[0] === 'add' ? addQuarantine(root, engine, { test: fl('test'), why: fl('why'), until: fl('until'), task: fl('task'), by: fl('by') })
    : a[0] === 'lift' ? liftQuarantine(root, engine, { test: fl('test'), by: fl('by') })
      : a[0] === 'list' || !a[0] ? { ok: true, message: quarantineLines(root, engine).join('\n') || `No ${engine} test is quarantined.` }
        : { ok: false, message: 'Usage: npm run engine -- quarantine list | add --test <name> --why <text> [--until <ISO or 12h>] [--task <ID>] --by <who> | lift --test <name> --by <who> [--engine x]' };
  Promise.resolve(r).then((x) => { console[x.ok ? 'log' : 'error'](x.message); process.exit(x.ok ? 0 : 1); });
}
