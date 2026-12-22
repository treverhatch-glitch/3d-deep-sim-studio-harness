/**
 * harness/rules-parts.mjs — the parts of a split rules check, run within the memory there is. rules.focus.split runs
 * one test command per filter group; each test process holds one system's data, so how many run at once depends on
 * free RAM: a part starts only while (free RAM - the floor) >= splitGb; always at least one runs; checked again
 * before every start.
 * rules.focus.splitMax caps the number (unset: 1, in sequence). rules.focus.splitGb is the GB one test process is
 * expected to take. 2.98: unset, each part takes its own recent sampled peak (run-cost.mjs partMemory, passed in).
 * runParts is async and takes everything it reads (RAM reader, clock, starter) as arguments, so a test can inject
 * them. 2.98: judged() reads every rules command's result; a build fault (rules.infra) runs once more, alone. The runner is synchronous (engine-rules.mjs runRulesAt), so it calls this file as a script: `node
 * harness/rules-parts.mjs` reads one JSON job on stdin and writes one JSON result on stdout.
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { limitedArgs, hungLine } from './run-limited.mjs';
import { autoSplitMax, poleReport } from './rules-size.mjs';

const CANCEL_MARK = '[run-limited] ended: the train was cancelled';
import { ramCheck } from './ram.mjs';
import { r1, num } from './helpers.mjs';
import { dotnetCap } from './hardware-profile.mjs';
import { failingTests } from './test-names.mjs';
import { classifyRed, partCategory } from './infra-red.mjs';
import { cancelFactFromEnv } from './train-cancel-note.mjs';
import { spoolRed } from './infra-red-log.mjs';


/** The floor the free RAM is held against: STUDIO_RAM_FLOOR_GB (3 when unset; 0 is none). */
export const floorGbOf = (env = process.env) => Math.max(0, num(env.STUDIO_RAM_FLOOR_GB, 3));

/** Free RAM in GB by the harness's reader (ram.mjs: os.freemem, commit headroom on Windows), or null when unknown. */
export function readFreeGb(env = process.env) {
  try {
    const r = ramCheck({}, { ...env, STUDIO_RAM_FLOOR_GB: '0.1' });
    return Number.isFinite(r.freeGb) ? r.freeGb : null;
  } catch { return null; }
}

/**
 * { max, gb, floorGb, parts, why } for a focus config (splitMax, splitGb). memory: run-cost.mjs partMemory, used when splitGb
 * is unset. 3.70 (f): splitMax unset or "auto": the number at once comes from the machine (rules-size.mjs autoSplitMax;
 * machine { threads, freeGb } is for tests, else read now). A set number wins.
 */
export function splitPlan(focus = {}, { env = process.env, memory = null, machine = undefined } = {}) {
  const floorGb = floorGbOf(env);
  const set = Number(focus.splitMax) >= 1;
  const hand = Number(focus.splitGb) > 0 ? Number(focus.splitGb) : 0;
  const gb = hand || memory?.gb || 4;
  const auto = set ? null : autoSplitMax({ env, gb, floorGb, machine });
  const cap = machine === undefined ? dotnetCap({ env }) : { max: null };
  const asked = set ? Math.floor(Number(focus.splitMax)) : auto.max;
  const max = cap.max === null ? asked : Math.min(asked, cap.max);
  const per = hand ? `${gb} GB per part (rules.focus.splitGb)` : memory ? `memory per part ${memory.line}` : `${gb} GB per part (the default)`;
  const by = max < asked ? `hardware.maxDotnetWorkers: ${cap.why}` : set ? 'rules.focus.splitMax' : auto.why;
  const why = `up to ${max} at once (${by}), ${per}, floor ${floorGb} GB`;
  return { max, gb, floorGb, parts: hand ? null : memory?.list || null, why };
}

/** 2.98: output lines that say a build fault, not a test result: a file another build holds (rules.infra adds to these for dotnet). */
export const INFRA_DOTNET = ['error CS2012', 'MSB3021', 'MSB3026', 'MSB3027', 'being used by another process', 'locked by'];
/**
 * engines.<x>.infraRetry false, carried in the rules.infra list (it reaches the part runner as JSON): a regex that never
 * matches, so any older reader of the list is unchanged. withInfraRetry adds it to a rulesConfig infra result.
 */
export const NO_INFRA_RETRY = '(?!)engines.infraRetry=false';
export const withInfraRetry = (inf, on) => (on === false ? { ...inf, infra: [...(inf?.infra || []), NO_INFRA_RETRY] } : inf);
/**
 * A rules command's result, the one reading for every run: { status: 'pass' | 'red', cat } or { status: 'infra', line,
 * cat, kind }. The classifier (infra-red.mjs) decides: a failed test the runner names is a red, whatever words its
 * output holds, unless a crash cut the run short; else a machine sign, a build-fault line (`infra`, regex sources) or a
 * cut-short run is infra, run once more alone. With NO_INFRA_RETRY only a build-fault line is.
 */
export function judged(code, text, infra = [], cancelled = false) {
  if (cancelled) return { status: 'error', notJudged: 'the train was cancelled', cancelled: true };
  if (code === 0) return { status: 'pass' };
  const list = (infra || []).filter((x) => x !== NO_INFRA_RETRY);
  // A failed test the runner names is a red, whatever follows it in the output: a crash after it is that test's.
  const fails = failingTests(text);
  if (fails.length) return { status: 'red', cat: 'lane_or_main' };
  const c = classifyRed({ tail: text, exit: code, failures: fails, extra: list });
  const retry = c.kind === 'build-fault' || !(infra || []).includes(NO_INFRA_RETRY);
  if (c.infra && retry) return { status: 'infra', line: c.line, cat: c.cat, kind: c.kind };
  return { status: 'red', cat: c.cat, ...(c.infra ? { infraWhy: c.why } : {}) };
}

/** 3.51 (f7): the line a rules part writes as it ends, so a long rules check shows progress part by part (and a hang). */
export const partEndLine = (engine, { filter, status, seconds }, n, total) =>
  `[engine-rules] ${engine}: part ${filter} ended ${status} in ${seconds} s (${n} of ${total} ended)`;

/**
 * Run parts[i] through start(part, i) -> Promise<{ status: 'pass' | 'red' | 'error', ... }>, at most `max` at once and only
 * while free RAM - floor >= gb, or the part's own measured gb (at least one always). After a part is not 'pass' no new part starts; the ones running finish.
 * 2.96 (a): admitPart(part) -> a run-cost.mjs decision. 2.98: 'infra' (judged) runs once more alone; again, 'error' + notJudged. 3.40: max > 1 starts the longest usual time first (none on record: first).
 * { results (in part order; a part never started is null), atOnce (the most that ran together), decisions: [line] }.
 */
export async function runParts({ parts, start, max = 1, gb = 4, floorGb = 3, freeGb = () => null, log = () => {}, pollMs = 1000, admitPart = null } = {}) {
  const results = parts.map(() => null);
  const decisions = [];
  const say = (m) => { decisions.push(m); log(m); };
  const running = new Map();
  let next = 0;
  const order = parts.map((_, i) => i);
  const long = (i) => (Number(parts[i].usual) > 0 ? Number(parts[i].usual) : Infinity);
  const name = (i) => String(parts[i].filter ?? '');
  // 3.70 (f): ties (no record, or the same usual time) by name.
  if (max > 1) order.sort((a, b) => long(b) - long(a) || (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : a - b));
  let atOnce = 0;
  let stop = false;
  let lastWait = '';
  const again = [];
  const tried = new Set();
  let solo = -1;
  const launch = (i, why) => {
    say(`part ${i + 1} of ${parts.length} starts (${running.size + 1} at once): ${why}`);
    const p = Promise.resolve().then(() => start(parts[i], i)).catch((e) => ({ status: 'error', why: String(e?.message || e) })).then((r) => {
      running.delete(i);
      if (solo === i) solo = -1;
      // 3.20 (g): a hung part runs again at once, by itself; its siblings go on. A build fault runs again alone, after them.
      if (r.status === 'infra' && !tried.has(i)) {
        tried.add(i);
        if (r.hung) { say(`part ${i + 1} of ${parts.length} hung, and was ended (${r.line}): it runs once more, at once; the others go on`); launch(i, 'again, after a hang'); return; }
        const what = !r.cat || r.kind === 'build-fault' ? 'a build fault' : `an infrastructure red (${r.cat})`;
        again.push(i); say(`part ${i + 1} of ${parts.length} met ${what}, not a test result (${r.line}): it runs once more, alone`); return;
      }
      // A build fault twice is not judged. A crash that repeats alone is the red it always was: the narrowing that
      // asks for proof (green without a lane) decides who, if anyone, caused it.
      const fault = !r.cat || r.kind === 'build-fault';
      const twice = fault ? { ...r, status: 'error', notJudged: r.line, label: 'infrastructure' } : { ...r, status: 'red', repeated: true };
      results[i] = r.status === 'infra' ? twice : r;
      if (results[i].status !== 'pass') stop = true;
    });
    running.set(i, p);
    atOnce = Math.max(atOnce, running.size);
  };
  while (true) {
    if (again.length && !running.size && !stop) { solo = again.shift(); launch(solo, 'alone, after a build fault'); }
    while (!stop && !again.length && solo < 0 && next < parts.length) {
      let why;
      let md = null;
      // A part with its own number needs that, not the plan's.
      const need = Number(parts[order[next]]?.gb) > 0 ? Number(parts[order[next]].gb) : gb;
      if (!running.size) why = 'none is running: the first part always starts';
      else if (running.size >= max) { if (lastWait !== 'max') say(`part ${order[next] + 1} of ${parts.length} waits: ${running.size} running is the most at once (rules.focus.splitMax ${max})`); lastWait = 'max'; break; }
      else if ((md = admitPart ? admitPart(parts[order[next]]) : null)?.decided) {
        if (md.ok) why = md.line;
        else { if (lastWait !== md.line) say(`part ${order[next] + 1} of ${parts.length} ${md.line}; ${running.size} running`); lastWait = md.line; break; }
      } else {
        const f = freeGb();
        if (Number.isFinite(f) && f - floorGb >= need) why = `${r1(f)} GB free - ${floorGb} GB floor >= ${need} GB ${need === gb ? 'per part' : 'measured for this part'}`;
        else {
          const w = Number.isFinite(f) ? `free ${r1(f)} GB` : 'unknown';
          if (lastWait !== w) say(`part ${order[next] + 1} of ${parts.length} waits: ${Number.isFinite(f) ? `${r1(f)} GB free - ${floorGb} GB floor < ${need} GB ${need === gb ? 'per part' : 'measured for this part'}` : 'free RAM is unknown'}; ${running.size} running`);
          lastWait = w;
          break;
        }
      }
      lastWait = '';
      launch(order[next++], why);
    }
    if (!running.size) break;
    await Promise.race([...running.values(), new Promise((res) => setTimeout(res, pollMs))]);
  }
  return { results, atOnce, decisions };
}

/** The `reds` row of a part that did not pass (harness/stats/spool.mjs), with its infra-red.mjs category. */
function redRow(job, part, r, text) {
  const tests = failingTests(text);
  const cat = partCategory(r);
  const why = r.notJudged || r.line || r.infraWhy || (r.timedOut ? 'timed out' : r.errorCode || `exit ${r.code ?? '?'}`);
  const stage = `rules ${part.filter}`;
  return { train_id: job.train || '', stage, tests_n: tests.length, first_test: tests[0] || '', fail_category: cat, why };
}

/** The script: one JSON job on stdin ({ parts: [{ filter, command }], cwd, env, timeoutMs, max, gb, floorGb, freeGb?, infra? }), one result on stdout. */
async function cli() {
  let text = '';
  for await (const c of process.stdin) text += c;
  const job = JSON.parse(text);
  // 2.96 (a): loaded here, not at the top: run-cost.mjs imports this file.
  const cost = job.root ? await import('./run-cost.mjs').catch(() => null) : null;
  const slow = job.root ? await import('./rules-slow.mjs').catch(() => null) : null;
  const hang = job.root ? await import('./hang.mjs').catch(() => null) : null;
  const hangs = new Map();
  // 3.10 (k): a hung part is noted and runs once more alone (as a build fault does); hung on its last try: not judged.
  const hungOf = (part, smp) => {
    const h = hang && smp?.file ? hungLine(smp.file) : null;
    if (!h) return null;
    const a = (hangs.get(part.filter) || 0) + 1; hangs.set(part.filter, a);
    const last = a > hang.hangCfg(job.root, job.engine).retry;
    hang.noteHang({ root: job.root, engine: job.engine, step: `rules ${part.filter}`, shard: part.filter, train: job.train || '', hung: h, attempt: a, last });
    const line = `rules ${part.filter} hung${a > 1 ? ' twice' : ''} (${h.why})`;
    return last ? { status: 'error', notJudged: line, hung: true } : { status: 'infra', line, hung: true };
  };
  const t0 = Date.now();
  const cancelOf = String((job.env || process.env).STUDIO_TRAIN_CANCEL || '');
  const logs = [];
  const spools = []; // the reds rows (stats logbook), waited for before the result is written
  const prog = { total: job.parts.length, done: 0, names: [] };
  let ended = 0; // 3.51 (f7): one line on stderr per part as it ends (engine-rules.mjs passes stderr through, live)
  const note = (rec = prog) => { try { slow?.runNote(job.root, job.engine, rec && { ...rec, names: [...rec.names] }); } catch { /* display only */ } };
  const freeGb = Number.isFinite(job.freeGb) ? () => job.freeGb : () => readFreeGb(job.env || process.env);
  const start = (part) => new Promise((resolve) => {
    const g0 = Date.now();
    const left = job.timeoutMs - (g0 - t0);
    if (left <= 0) { resolve({ status: 'error', timedOut: true, filter: part.filter, seconds: 0, text: '' }); return; }
    prog.names.push(part.filter); note();
    let buf = '';
    const keep = (d) => { buf += d.toString('utf8'); if (buf.length > 4e6) buf = buf.slice(-2e6); };
    let done = false;
    // 3.00: past twice its usual time it raises one alarm (rules-slow.mjs); nothing is ended.
    const sw = slow ? slow.slowStart(job.root, job.engine, { filter: part.filter, usualSec: part.usual, train: job.train || '' }) : null;
    const seconds = () => Math.round((Date.now() - g0) / 1000);
    const said = (r) => partEndLine(job.engine || 'engine', { filter: part.filter, status: r?.status || 'error', seconds: seconds() },
      ++ended, prog.total);
    const tell = (r) => { if (r?.status && r.status !== 'pass' && job.root) spools.push(spoolRed(job.root, redRow(job, part, r, buf))); };
    const fin = (r) => { if (done) return; done = true; tell(r); process.stderr.write(`${said(r)}\n`); clearTimeout(timer); sw?.stop(); prog.names.splice(prog.names.indexOf(part.filter), 1); if (r?.status === 'pass') prog.done += 1; note(); const mz = smp ? cost.runNumbers(smp) : null; resolve({ filter: part.filter, seconds: Math.round((Date.now() - g0) / 1000), text: buf, ...(mz ? { measured: mz } : {}), ...r }); };
    const smp = cost && job.root ? cost.runSample(job.root, job.engine, cost.rulesKind(part.filter), { label: `${job.engine} rules ${part.filter}` }) : null;
    // 3.70 (f): inside a train each part watches the cancel file and records its pids (run-limited.mjs), as a land run does.
    const child = spawn(process.execPath, limitedArgs(left, part.command, smp, cancelOf),
      { cwd: job.cwd, env: job.env, windowsHide: true });
    // The wrapper ends the tree at `left`; this timer is only the safety net.
    const timer = setTimeout(() => { try { child.kill(); } catch { /* it ended */ } fin({ status: 'error', timedOut: true }); }, left + 15000);
    child.stdout.on('data', keep); child.stderr.on('data', keep);
    child.on('error', (e) => fin({ status: 'error', errorCode: e.code || e.message }));
    const cancelled = (code) => code === 122 && cancelOf && buf.includes(CANCEL_MARK);
    child.on('close', (code, signal) => fin(cancelled(code) ? { status: 'error', notJudged: 'the train was cancelled', cancelled: true } : code === 124 && buf.includes('[run-limited] ended after') ? { status: 'error', timedOut: true } : (code === 125 && hungOf(part, smp)) || { ...judged(code, buf, job.infra, cancelFactFromEnv(job.env || process.env).cancelled), code, signal }));
  });
  const heavy = job.root ? await import('./heavy.mjs').catch(() => null) : null;
  const admitPart = cost && heavy && job.root ? (part) => cost.measuredAdmit({ root: job.root, engine: job.engine, kind: cost.rulesKind(part.filter), handGb: job.handGb || null, holders: heavy.heavyHolders(job.root, { env: job.env }), env: job.env }) : null;
  const r = await runParts({ parts: job.parts, start, max: job.max, gb: job.gb, floorGb: job.floorGb, freeGb, log: (m) => logs.push(m), pollMs: job.pollMs || 1000, admitPart });
  note(null);
  // 3.70 (f): a part that held the check up is named, with a proposed split (rules-size.mjs; one event, one line).
  const all = r.results.every(Boolean) && job.root;
  const wallSec = (Date.now() - t0) / 1000;
  const lp = all ? poleReport({ root: job.root, engine: job.engine, parts: r.results, wallSec, atOnce: r.atOnce, train: job.train }) : null;
  if (lp?.line) { r.decisions.push(lp.line); r.longPoles = lp.poles; }
  await Promise.all(spools);
  process.stdout.write(`${JSON.stringify({ ...r, logs })}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  cli().then(() => process.exit(0), (e) => { console.error(`[rules-parts] ${e?.stack || e}`); process.exit(1); });
}
