#!/usr/bin/env node
/**
 * harness/done-report.mjs — the done report of a finished build task, and the proof debt it leaves.
 * .studio/done-reports/<ID>.json: `harness` (changed files, the gates run and their results) is written by the harness at
 * every done; the agent gives three lists: notDone, unproven [{ what, needs, check? }], risks. An empty list is an answer.
 * No result is ever read from the report. harness/done-gates.mjs asks for it at task done and settles it at the close:
 * notDone goes to the proposed list, unproven to studio/proof-debt.json, with every check that ended SKIP or not run.
 *   node harness/done-report.mjs write <ID> [--not-done "…"] [--unproven "unity: …"] [--risk "…"]   each may repeat
 *   node harness/done-report.mjs debt [--json]                      what is not proven yet
 *   node harness/done-report.mjs close <PD-id> --by <name> --reason "<why it counts as proven>"      a person
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STUDIO_STATE_DIR, boardRoot, emitEvent, readRecentEvents } from './event.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { flagOf, git, isObj, mtimeMs } from './helpers.mjs';
import { gateRows, taskStart } from './handback-facts.mjs';
import { personOrOverseer } from './permission.mjs';
import { propose, readProposed } from './proposed.mjs';
import { oneLine } from './untrusted.mjs';
import { reportFromSize } from './config-schemas/done.mjs';

const NEEDS = ['unity', 'windows', 'dotnet', 'person'];
const NEED_WORDS = { unity: 'Unity', windows: 'Windows', dotnet: '.NET', person: 'a person' };
const LISTS = ['notDone', 'unproven', 'risks'];
const MOST = 40;
const FILES_PRINTED = 30;
const CLOSED_KEPT = 200;
const DAY = 86400000;
const ID = /^[A-Za-z]+-\d+$/;
const reportFile = (id) => path.join(STUDIO_STATE_DIR, 'done-reports', `${id}.json`);
const debtFile = (root) => path.join(root, 'studio', 'proof-debt.json');
const passFile = (root) => path.join(root, '.studio', 'proof-passes.json');
const norm = (s) => oneLine(s, 300).toLowerCase();

// ---- what a gate's own output says ----

const SAYS = /^\s*(?:\[([\w:-]+)\]\s+)?(SKIP(?:PED)?|NOT RUN|PASS)\b(:?)\s*(.*)$/;
// Lines of the gate runner itself: [game-gates] SKIP names a check this change does not need, which is no debt.
const RUNNER = new Set(['gates', 'verify', 'game-gates']);

/** { skips: [{ check, why }], passes: Set } of one gate's output; a check is "<gate>" or "<gate>/<its own id>". */
function readChecks(gate, text) {
  const skips = [];
  const passes = new Set();
  for (const l of String(text || '').split(/\r?\n/)) {
    const m = SAYS.exec(l);
    if (!m) continue;
    const [, tag, word, colon, rest] = m;
    const named = colon ? null : /^([\w.:/@-]+?):(?:\s+(.*))?$/.exec(rest);
    if (word === 'PASS') {
      const id = named?.[1] || (tag ? null : /^[\w.:/@-]+/.exec(rest)?.[0]);
      if (id) passes.add(`${gate}/${id}`);
      if (tag) passes.add(`${gate}/${tag}`);
      continue;
    }
    if (RUNNER.has(tag)) continue;
    const id = named?.[1] || tag;
    skips.push({ check: id && id !== gate ? `${gate}/${id}` : gate, why: oneLine(named ? named[2] : rest, 300) || 'it gave no reason' });
  }
  return { skips, passes };
}

/** What did not run in a row of a gate record: its own not-run marks, and the SKIP lines of its output. */
function rowSkips(row) {
  if (row.notRun) return [{ check: row.id, why: oneLine(row.notRun, 300) }];
  const perf = row.perfNotRun ? [{ check: `${row.id}/game:perf`, why: oneLine(row.perfNotRun, 300) }] : [];
  return [...perf, ...readChecks(row.id, row.text).skips];
}

/** Did this row really run the check, and did it pass? A cached row, a red gate and output nobody has count as no. */
function rowProves(row, check) {
  if (!row.ok || row.notRun || row.cached || row.reused || row.text === null) return false;
  const r = readChecks(row.id, row.text);
  if (r.skips.some((s) => s.check === check)) return false;
  return check === row.id || r.passes.has(check);
}

/** The engine's own land runs: a stage it left out, or no green run of this task on record. */
const landsOf = (engine, evs, since) => evs.filter((e) => e.type === 'engine.land' && e.meta?.engine === engine && !e.meta?.probe
  && (Date.parse(e.ts) || 0) >= since);
const isGreen = (e) => e.meta?.status === 'pass';
const LEFT_OUT = /^(skip|not-?run)/;
function engineSkips(engine, taskId, since) {
  const runs = landsOf(engine, readRecentEvents(20000), since).filter((e) => e.task === taskId || e.meta?.tasks?.includes(taskId));
  const green = runs.filter(isGreen).pop();
  if (!green) {
    const last = runs.pop();
    return [{ check: `engine:${engine}`, why: last ? oneLine(last.msg, 300) : `no ${engine} land run of this task is on record` }];
  }
  return (green.meta.stages || []).filter((s) => LEFT_OUT.test(s.status))
    .map((s) => ({ check: `engine:${engine}/${s.name}`, why: `the land run ended ${s.name} ${s.status}` }));
}
function engineProves(check, evs, since) {
  const [engine, stage] = check.slice('engine:'.length).split('/');
  return landsOf(engine, evs, since + 1).some((e) => isGreen(e)
    && (!stage || (e.meta.stages || []).some((s) => s.name === stage && /^(pass|ok|green)/.test(s.status))));
}

const NOT_RUN = /\bnot (?:run|tested)\b[^:]{0,40}:/;
/** The task's pipeline records (.studio/records/<domain>/<ID>.json): a stage held back, or one that says it did not run. */
function recordSkips(taskId, since) {
  const dir = path.join(STUDIO_STATE_DIR, 'records');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().flatMap((domain) => {
    const rec = readJson(path.join(dir, domain, `${taskId}.json`));
    if (!Array.isArray(rec?.stages) || !((Date.parse(rec.at) || 0) >= since)) return [];
    return rec.stages.flatMap((s) => {
      const said = s.status === 'not-run' ? s.why : [].concat(s.warn || []).find((w) => NOT_RUN.test(w));
      return said ? [{ check: `${domain}:${s.id}`, why: oneLine(said, 300) }] : [];
    });
  });
}

/** What a check that did not run is waiting for, from its reason first and its name after. */
function needOf({ check, why }) {
  for (const s of [why, check]) {
    if (/dotnet|\.NET\b/i.test(s)) return 'dotnet';
    if (/unity|\beditor\b/i.test(s)) return 'unity';
    if (/windows|win32/i.test(s)) return 'windows';
  }
  return 'person';
}

// ---- the report ----

/** Is this task held to a report? Its size, and a start commit that already has this file (null = not asked). */
function heldTo(taskId, root) {
  const from = reportFromSize(readJson(path.join(root, 'studio', 'game.json'), {}));
  const added = readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === taskId).pop();
  const size = Number(added?.meta?.size) || 0;
  const start = taskStart(taskId);
  if (size < from || !start?.head) return null;
  if (git(root, 'cat-file', '-e', `${start.head}:harness/done-report.mjs`).status !== 0) return null;
  return { from, size, start };
}

/** The harness's part, and the checks that did not run as unproven entries. */
function harnessPart(taskId, start, { agent, files, engine, record }) {
  const rows = gateRows(agent, start.at, record);
  const once = new Map();
  const lands = engine ? engineSkips(engine, taskId, start.at) : [];
  for (const s of [...rows.flatMap(rowSkips), ...recordSkips(taskId, start.at), ...lands]) {
    if (!once.has(s.check)) once.set(s.check, { what: `${s.check} did not run`, needs: needOf(s), ...s, by: 'harness' });
  }
  const gates = rows.map((r) => ({ id: r.id, result: r.notRun ? 'not run' : r.ok ? 'pass' : 'fail', at: r.at,
    ...(r.required === false ? { required: false } : {}), ...(r.cached ? { cached: true } : {}),
    ...(r.notRun ? { why: r.notRun } : {}) }));
  return { harness: { at: new Date().toISOString(), base: start.head, files, gates }, skipped: [...once.values()] };
}

const entryOf = (u) => ({ what: oneLine(u.what, 300), needs: u.needs, ...(u.check ? { check: oneLine(u.check, 120) } : {}) });

/** What is wrong with the agent's three lists; [] = sound. */
function listProblems(r) {
  if (!isObj(r)) return ['it is not a JSON object'];
  const out = LISTS.filter((k) => !Array.isArray(r[k])).map((k) => `${k} is not a list (an empty one is [])`);
  if (out.length) return out;
  out.push(...LISTS.filter((k) => r[k].filter((x) => x?.by !== 'harness').length > MOST).map((k) => `${k} has more than ${MOST} entries`));
  const text = (x) => typeof x === 'string' && Boolean(oneLine(x));
  out.push(...['notDone', 'risks'].filter((k) => !r[k].every(text)).map((k) => `${k}: every entry is a line of text`));
  if (!r.unproven.every((u) => text(u?.what) && NEEDS.includes(u.needs))) {
    out.push(`unproven: every entry is { "what": "<text>", "needs": ${NEEDS.map((n) => `"${n}"`).join(' | ')} }`);
  }
  return out;
}

/** The agent's part of the report on disk: { lists } or { why }. One from before the task's start is an older close's. */
function readReport(taskId, start) {
  const file = reportFile(taskId);
  if (!fs.existsSync(file) || mtimeMs(file) < start.at) return { why: 'there is none' };
  let r;
  try { r = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (err) {
    return { why: `it is not valid JSON (${err.message})` };
  }
  const bad = listProblems(r);
  if (bad.length) return { why: bad.join('; ') };
  return { files: r.harness?.files, forced: r.forced, lists: { notDone: r.notDone.map((x) => oneLine(x, 300)),
    unproven: r.unproven.filter((u) => u.by !== 'harness').map(entryOf), risks: r.risks.map((x) => oneLine(x, 300)) } };
}

const compose = (taskId, part, lists, forced) => ({ task: taskId, ...(forced ? { forced } : {}), harness: part.harness,
  notDone: lists.notDone, unproven: [...lists.unproven, ...part.skipped], risks: lists.risks });
const NONE = { notDone: [], unproven: [], risks: [] };

function template(report) {
  const { files } = report.harness;
  const cut = files.length > FILES_PRINTED ? [...files.slice(0, FILES_PRINTED), `and ${files.length - FILES_PRINTED} more`] : files;
  return JSON.stringify({ ...report, harness: { ...report.harness, files: cut } }, null, 2);
}

function howTo(taskId, held, why, report) {
  return `${taskId} is not done: a build task of size ${held.from} or more closes with a done report, and ${why}.\n`
    + 'Say what is not done, not proven and at risk; an empty list is an answer. Results are read from the gate records, never from it.\n'
    + `  node harness/done-report.mjs write ${taskId} [--not-done "<what>"] [--unproven "<${NEEDS.join('|')}>: <what>"] [--risk "<what>"]\n`
    + `or save this as .studio/done-reports/${taskId}.json (the harness fills in its own part again):\n${template(report)}`;
}

/**
 * task done's report gate: null, or the refusal. files: () => the changed files; engine: the task's engine track, or null.
 * --check writes nothing and prints the report as it stands; a forced done is never refused here, its report says forced.
 */
export function reportAtDone(target, { agent = null, checkOnly = false, force = false, reason = '', files, engine = null } = {}) {
  const root = boardRoot();
  const held = heldTo(target.id, root);
  if (!held) return null;
  const got = readReport(target.id, held.start);
  const part = harnessPart(target.id, held.start, { agent, files: files(), engine, record: null });
  const forced = force ? { by: agent || target.role || 'unknown', reason: oneLine(reason, 300) } : null;
  const report = compose(target.id, part, got.lists || NONE, forced);
  if (got.why && !force) {
    const file = `.studio/done-reports/${target.id}.json`;
    if (!checkOnly) emitEvent({ type: 'task.not_done', agent: agent || target.role, task: target.id, status: 'blocked',
      msg: `${target.id} not done yet: its done report ${file}: ${got.why}`.slice(0, 400) });
    return { error: 'done-report', message: howTo(target.id, held, `${file}: ${got.why}`, report) };
  }
  if (checkOnly) console.log(template(report));
  else writeJson(reportFile(target.id), report);
  return null;
}

// ---- the ledger: studio/proof-debt.json ----

/** The ledger. A file that is there and cannot be read throws: a write would lose what it holds. */
function readDebt(root) {
  const file = debtFile(root);
  if (!fs.existsSync(file)) return { items: [], next: 1 };
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(d.items) || !Number.isInteger(d.next)) throw new Error('it has no items list or no next number');
    return d;
  } catch (err) { throw new Error(`studio/proof-debt.json can't be read: ${err.message}`); }
}
const inLedger = (root, fn) => withFileLock('proof-debt', () => {
  const d = readDebt(root);
  const before = JSON.stringify(d);
  const r = fn(d);
  const old = d.items.filter((i) => i.closed).slice(0, -CLOSED_KEPT);
  if (JSON.stringify(d) !== before) writeJson(debtFile(root), { items: d.items.filter((i) => !old.includes(i)), next: d.next });
  return r;
}, { dir: path.join(root, '.studio', 'locks'), what: 'The proof debt (studio/proof-debt.json)' });

/**
 * The items a run has proven, by id: kept in .studio/proof-passes.json until the next close writes the ledger, since a
 * later run writes over a gate's output. A run counts only when it started from a tree that holds the item's commit.
 */
function proven(root, open) {
  const known = readJson(passFile(root), {}) || {};
  const still = (i) => known[i.id]?.since === i.since && known[i.id]?.head === i.head;
  const mine = Object.fromEntries(open.filter(still).map((i) => [i.id, known[i.id]]));
  const left = open.filter((i) => i.check && !mine[i.id]);
  if (left.length) {
    const evs = left.some((i) => i.check.startsWith('engine:')) ? readRecentEvents(20000) : [];
    const rows = gateRows('*', Math.min(...left.map((i) => Date.parse(i.since) || 0)), null, root);
    const holds = (row, i) => Boolean(i.head && row.head) && git(root, 'merge-base', '--is-ancestor', i.head, row.head).status === 0;
    for (const i of left) {
      const since = Date.parse(i.since) || 0;
      const row = rows.find((r) => r.id === i.check.split('/')[0] && Date.parse(r.at) > since && rowProves(r, i.check) && holds(r, i));
      const by = row ? `gate ${row.id} on ${String(row.head).slice(0, 8)} at ${row.at}`
        : i.check.startsWith('engine:') && engineProves(i.check, evs, since) ? `a green ${i.check.split('/')[0]} land run` : null;
      if (by) mine[i.id] = { since: i.since, head: i.head, by };
    }
  }
  if (JSON.stringify(mine) !== JSON.stringify(known)) writeJson(passFile(root), mine);
  return mine;
}

/** The open items, without those a run has proven since. */
function openDebt(root) {
  const open = readDebt(root).items.filter((i) => !i.closed);
  const done = proven(root, open);
  return open.filter((i) => !done[i.id]);
}

/** Adds one entry. A check that is open already stays one item: its age is kept, and a pass must hold the newest commit. */
function addDebt(d, taskId, u, { head, now }) {
  const same = d.items.find((i) => !i.closed && (u.check ? i.check === u.check : i.task === taskId && norm(i.what) === norm(u.what)));
  if (same) {
    if (same.task !== taskId) same.also = [...new Set([...(same.also || []), taskId])];
    same.head = head;
    return;
  }
  const { what, needs, check, why } = u;
  d.items.push({ id: `PD-${d.next}`, task: taskId, what, needs, since: now, ...(check ? { check } : {}), ...(why ? { why } : {}), head });
  d.next += 1;
}

/** Each notDone line as one proposal linked to the task (never the live queue); a line proposed already is left alone. */
function proposeOpen(target, lines, agent) {
  let n = 0;
  for (const line of lines) {
    const title = oneLine(line, 200);
    const waits = (i) => (!i.promoted && !i.dropped) || i.meta?.followUp === target.id;
    if (readProposed().items.some((i) => norm(i.title) === norm(title) && waits(i))) continue;
    propose({ title, role: target.role || 'builder', priority: 'P2', agent: agent || target.role || 'harness',
      meta: { followUp: target.id, from: 'done-report' }, why: `not done in ${target.id}, says its done report` });
    n += 1;
  }
  return n;
}

/**
 * A close: items a run has proven are closed for every task, then a held task's report gets its final harness part (record:
 * the merge train's verify), and what it leaves open is filed. held: false = only the first. { filed, open } or null.
 */
export function settleReport(target, { agent = null, engine = null, record = null, held = true } = {}) {
  const root = boardRoot();
  const h = held ? heldTo(target.id, root) : null;
  if (!h && !fs.existsSync(debtFile(root))) return null;
  const now = new Date().toISOString();
  const got = h ? readReport(target.id, h.start) : null;
  const part = h ? harnessPart(target.id, h.start, { agent, files: got.files || [], engine, record }) : null;
  const report = h ? compose(target.id, part, got.lists || NONE, got.forced) : null;
  if (h) writeJson(reportFile(target.id), report);
  if (got?.why) console.error(`[done-report] ${target.id} closed with no report of its agent (${got.why}): only the harness's part stays`);
  const head = git(root, 'rev-parse', 'HEAD').stdout?.trim() || null;
  const r = inLedger(root, (d) => {
    const done = proven(root, d.items.filter((i) => !i.closed));
    for (const i of d.items) if (done[i.id]) i.closed = { at: now, by: 'harness', reason: `it ran and passed: ${done[i.id].by}` };
    for (const u of report?.unproven || []) addDebt(d, target.id, u, { head, now });
    return { filed: report ? proposeOpen(target, report.notDone, agent) : 0, open: d.items.filter((i) => !i.closed).length };
  });
  if (h) emitEvent({ type: 'done.report', agent: agent || target.role || 'harness', task: target.id, to: 'producer',
    msg: `${target.id}: ${report.unproven.length} not proven, ${r.filed} not done (now proposed); ${r.open} not proven in all`,
    meta: { unproven: report.unproven.length, proposed: r.filed, open: r.open, risks: report.risks.length } });
  return r;
}

// ---- what people read ----

const ageOf = (items, now) => {
  const days = Math.floor((now - Math.min(...items.map((i) => Date.parse(i.since) || now))) / DAY);
  return days < 1 ? 'today' : `${days} day${days === 1 ? '' : 's'}`;
};

/** `npm run status`: "7 things not proven: 5 need Unity, 2 need a person (oldest 3 days)", or ''. */
export function debtLine({ root = boardRoot(), now = Date.now() } = {}) {
  let open;
  try { open = openDebt(root); } catch (err) { return `proof debt unknown: ${err.message}`; }
  if (!open.length) return '';
  const by = NEEDS.map((k) => [k, open.filter((i) => i.needs === k).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  const groups = by.map(([k, n]) => `${n} ${n === 1 ? 'needs' : 'need'} ${NEED_WORDS[k]}`).join(', ');
  return `${open.length} thing${open.length === 1 ? '' : 's'} not proven: ${groups} (oldest ${ageOf(open, now)})`;
}

/** One line for each open item, oldest first; `npm run release` prints them and never fails on them. */
export function debtLines({ root = boardRoot(), now = Date.now() } = {}) {
  let open;
  try { open = openDebt(root); } catch (err) { return [`proof debt unknown: ${err.message}`]; }
  const why = (i) => (i.why ? `: ${oneLine(i.why, 160)}` : '');
  const needs = (i) => NEED_WORDS[i.needs] || 'a person';
  return open.map((i) => `not proven: ${i.id} ${i.task}: ${oneLine(i.what, 160)} (needs ${needs(i)}, ${ageOf([i], now)})${why(i)}`);
}

/** A person says an item counts as proven, and why. */
function closeDebt(id, { by, reason, root = boardRoot() }) {
  const overseer = String(readJson(path.join(root, 'studio', 'overseer.json'), {})?.agent || '').trim();
  const no = personOrOverseer({ by, overseer, what: 'close proof debt' });
  if (no) return { ok: false, why: no };
  if (!oneLine(by) || oneLine(reason, 300).length < 10) return { ok: false, why: 'say --by <name> --reason "<why, 10+ characters>"' };
  return inLedger(root, (d) => {
    const i = d.items.find((x) => x.id === id && !x.closed);
    if (!i) return { ok: false, why: `${oneLine(id)} is not an open item (node harness/done-report.mjs debt lists them)` };
    i.closed = { at: new Date().toISOString(), by: oneLine(by), reason: oneLine(reason, 300) };
    return { ok: true, why: `${i.id} is closed by ${i.closed.by}: ${i.closed.reason}` };
  });
}

/** The agent's three lists from repeated flags; an old report of this task is replaced. */
function writeLists(id, argv) {
  const all = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1] ?? ''] : []));
  const unproven = all('--unproven').map((s) => /^\s*(\w+)\s*:\s*(.+)$/s.exec(s) || [s, '', s])
    .map(([, needs, what]) => ({ what, needs: needs.toLowerCase() }));
  const lists = { notDone: all('--not-done'), unproven, risks: all('--risk') };
  if (!ID.test(id || '')) return { ok: false, why: USAGE };
  const bad = listProblems(lists);
  if (bad.length) return { ok: false, why: `nothing written: ${bad.join('; ')}` };
  writeJson(reportFile(id), { task: id, ...lists });
  return { ok: true, why: `wrote .studio/done-reports/${id}.json: ${LISTS.map((k) => `${lists[k].length} ${k}`).join(', ')}` };
}

const USAGE = `usage: node harness/done-report.mjs write <TASK-ID> [--not-done "…"] [--unproven "unity: …"] [--risk "…"]
       node harness/done-report.mjs debt [--json] | close <PD-id> --by <name> --reason "…"`;

function main() {
  const [cmd, id, ...rest] = process.argv.slice(2);
  const flag = flagOf(rest);
  if (cmd === 'write' || cmd === 'close') {
    const r = cmd === 'write' ? writeLists(id, rest) : closeDebt(id, { by: flag('by'), reason: flag('reason') });
    (r.ok ? console.log : console.error)(r.why);
    process.exitCode = r.ok ? 0 : 1;
  } else if (cmd === 'debt') {
    if (process.argv.includes('--json')) console.log(JSON.stringify(openDebt(boardRoot()), null, 2));
    else console.log([debtLine() || 'nothing is on record as not proven', ...debtLines().map((l) => `  ${l}`)].join('\n'));
  } else { console.error(USAGE); process.exitCode = 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
