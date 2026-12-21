/**
 * harness/rules-finish.mjs — a rules check whose parts ran out of time is finished, not thrown away. Before, one part
 * past the limit made the whole check "timed out, judges no lane": every green part was dropped, the land run was not
 * told the rules are green and ran every rules test again itself, and nobody was told.
 *   partsJob      runs the parts runner (rules-parts.mjs) on one job and reads its result;
 *   finishRun     parts that ran out of time, with nothing else wrong: the green parts are kept and the unfinished ones
 *                 run once more by themselves with their own limit (rules-limits.mjs finishLimit). The merged result
 *                 is the check's verdict, so the land run gets the ordinary rules green. Signal rules_finish_run;
 *   timeoutAlert  a check that still ends without a verdict is an alert (signal rules_timeout, posted tagged by the
 *                 Communicator): which part, and what the land run now costs by this studio's own record.
 * rules.limits.finish false: none. finishMaxParts: the most parts it takes (a quarter of the check's, at least one).
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wholeMs } from './helpers.mjs';
import { signal as emitSignal } from './signals.mjs';
import { queueNotice } from './comm-notice.mjs';
import { cancelFactFromEnv } from './train-cancel-note.mjs';
import { foldRuns } from './run-cost.mjs';
import { limitSettings, finishLimit } from './rules-limits.mjs';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'rules-parts.mjs');
const r2 = (x) => Math.round(x * 100) / 100;
const mins = (sec) => r2(sec / 60);
const cut = (s, n = 90) => (String(s).length > n ? `${String(s).slice(0, n - 3)}...` : String(s));

/**
 * One job for the parts runner: the spawn result with `ran` (the runner's JSON result, or null when it gave none; the
 * caller says so and runs the parts in sequence). Each part's end line goes to stderr live.
 */
export function partsJob(job, { graceMs = 30000, spawn = spawnSync } = {}) {
  const w = spawn(process.execPath, [RUNNER], { input: JSON.stringify(job), encoding: 'utf8', windowsHide: true,
    maxBuffer: 256 * 1024 * 1024, timeout: wholeMs(job.timeoutMs + graceMs), stdio: ['pipe', 'pipe', 'inherit'] });
  let ran = null;
  try { ran = JSON.parse(String(w.stdout || '').trim().split('\n').pop()); } catch (err) { w.noResult = err.message; }
  return Object.assign(w, { ran: ran && Array.isArray(ran.results) ? ran : null });
}

/** What stands in the way of a second run: '' (go), or the reason in words. open: the unfinished parts. */
function refusal(results, open, { total, settings, env }) {
  if (!settings.finish) return 'rules.limits.finish is off';
  const red = results.find((r) => r && r.status === 'red');
  if (red) return `part ${cut(red.filter, 60)} is red: the check has its verdict`;
  const other = results.find((r) => r && r.status === 'error' && !r.timedOut);
  const said = other ? cut(other.notJudged || other.errorCode || other.why || 'an error', 80) : '';
  if (other) return `part ${cut(other.filter, 60)} was not judged (${said})`;
  if (cancelFactFromEnv(env).cancelled) return 'the train was cancelled';
  const most = settings.finishMaxParts || Math.max(1, Math.ceil(total / 4));
  if (open.length <= most) return '';
  return `${open.length} of ${total} parts did not finish, more than the ${most} a second run takes (rules.limits.finishMaxParts)`;
}

/** The lines of a second run: what starts it, and how it ended. */
const startLine = (engine, open, total, kept, lim) => {
  const one = open.length === 1;
  const first = open.map((p) => `${cut(p.filter)} after ${mins(p.seconds)} min${Number(p.usual) > 0 ? ` (usual ${mins(p.usual)})` : ''}`);
  return `[engine-rules] ${engine}: ${open.length} of ${total} part(s) ran out of time: ${first.join('; ')}. The ${kept} green part(s) `
    + `are kept; ${one ? 'it runs' : 'they run'} once more, ${one ? 'alone' : 'by themselves'}, up to ${lim.min} min (${lim.why})`;
};
const endLine = (engine, result, names, lim, seconds) => (result === 'timeout'
  ? `[engine-rules] ${engine}: the second run timed out too after ${lim.min} min (${names}): the check gives no verdict`
  : result === 'error'
    ? `[engine-rules] ${engine}: the second run ended with an error in ${mins(seconds)} min (${names}): the check gives no verdict`
    : `[engine-rules] ${engine}: the second run is ${result === 'pass' ? 'green' : 'red'} in ${mins(seconds)} min (${names}): `
      + 'the check has its verdict');

/** One line for the Communicator when the second run settled the check. A queue that fails is said, never thrown. */
function tellSettled({ job, engine, names, wholeMin, result, seconds, kept, log, notice }) {
  const text = `Rules check${job.train ? ` of train ${job.train}` : ''} (${engine}): ${names} ran past the ${r2(wholeMin)} min limit. `
    + `Run again alone: ${result === 'pass' ? 'green' : 'red'} in ${mins(seconds)} min. The other ${kept} part(s) were kept, so the `
    + 'check has its verdict and the land run does not repeat the rules tests.';
  try {
    notice({ key: `rules-finish:${engine}:${job.train || Date.now()}`, kind: 'rules', text, root: job.root });
  } catch (err) {
    log(`[engine-rules] ${engine}: the notice was not queued (${err.message})`);
  }
}

/**
 * ran: the runner's result for `job` ({ results (in part order, null: never started), atOnce, decisions }). When parts
 * ran out of time and nothing else is wrong, they run once more by themselves and their results replace the timeouts.
 * o: { cfg, wholeMin, engine, log, keep(groups) (keeps the green parts first), deps }. Returns ran; after a second run
 * with results merged, `finish` ({ parts, limitMin, result, seconds }) and `finishNote` (for a timeout's message).
 */
export function finishRun(ran, job, { cfg = {}, wholeMin, engine = job?.engine, log = () => {}, keep = null, deps = {} } = {}) {
  if (!ran || !Array.isArray(ran.results) || !Array.isArray(job?.parts)) return ran;
  const settings = limitSettings(cfg.limits);
  const unfinished = (r) => !r || (r.status === 'error' && r.timedOut);
  const idx = job.parts.map((_, i) => i).filter((i) => unfinished(ran.results[i]));
  if (!idx.length || !ran.results.some((r) => r?.timedOut)) return ran;
  const open = idx.map((i) => ({ filter: job.parts[i].filter, usual: job.parts[i].usual ?? null, seconds: ran.results[i]?.seconds || 0 }));
  const names = open.map((p) => cut(p.filter)).join(', ');
  const no = refusal(ran.results, open, { total: job.parts.length, settings, env: job.env || process.env });
  if (no) { log(`[engine-rules] ${engine}: ${open.length} part(s) ran out of time (${names}); no second run: ${no}`); return ran; }
  const greens = ran.results.filter((r) => r?.status === 'pass');
  if (keep) keep(greens.map((r) => ({ filter: r.filter, seconds: r.seconds, status: 'pass' })));
  const lim = finishLimit(open, { wholeMin, atOnce: job.max || 1, settings });
  log(startLine(engine, open, job.parts.length, greens.length, lim));
  const t0 = Date.now();
  const again2 = { parts: idx.map((i) => job.parts[i]), timeoutMs: wholeMs(lim.min * 60000), max: Math.min(job.max || 1, idx.length) };
  const w = (deps.run || partsJob)({ ...job, ...again2 });
  if (!w?.ran) {
    log(`[engine-rules] ${engine}: the second run gave no result (${w?.noResult || `exit ${w?.status}`}): the timeout stands`);
    return ran;
  }
  const results = ran.results.slice();
  idx.forEach((i, k) => { const r = w.ran.results[k]; if (r) results[i] = { ...r, firstSeconds: open[k].seconds, again: true }; });
  const got = idx.map((i) => results[i]);
  const result = got.every((r) => r?.status === 'pass') ? 'pass' : got.some((r) => r?.status === 'red') ? 'red'
    : got.some((r) => r?.timedOut) ? 'timeout' : 'error';
  const seconds = Math.round((Date.now() - t0) / 1000);
  const meta = { engine, train: job.train || '', parts: open.map((p) => p.filter), firstSeconds: open.map((p) => p.seconds),
    usual: open.map((p) => p.usual), limitMin: lim.min, wholeMin: r2(wholeMin), result, seconds, kept: greens.length };
  const line = endLine(engine, result, names, lim, seconds);
  log(line);
  (deps.signal || emitSignal)('rules_finish_run', meta, { msg: line });
  if ((result === 'pass' || result === 'red') && job.root) {
    tellSettled({ job, engine, names, wholeMin, result, seconds, kept: greens.length, log, notice: deps.notice || queueNotice });
  }
  const again = `; run again by ${open.length === 1 ? 'itself' : 'themselves'} for up to ${lim.min} min, timed out again`;
  return { ...ran, results, decisions: [...(ran.decisions || []), ...(w.ran.decisions || [])], finish: meta,
    finishNote: result === 'timeout' ? again : '' };
}

/**
 * What a land run that runs its own rules tests costs more than one that is told they are green, in minutes, from
 * this studio's sampled land runs (run-cost.mjs kinds "land with-rules ..." against "land no-rules ..." of the same
 * Play Mode kind): the medians of whole runs that ended by themselves. The largest such gap; null: not on record.
 */
export function landExtraMin(root, engine, { fold = foldRuns } = {}) {
  const kinds = fold(root, engine)?.kinds || {};
  const median = (k) => {
    const ended = (kinds[k] || []).filter((r) => (r.scope || 'whole') === 'whole' && Number.isInteger(r.code) && Number(r.minutes) > 0);
    const xs = ended.map((r) => Number(r.minutes)).sort((a, b) => a - b);
    return xs.length ? xs[xs.length >> 1] : null;
  };
  let best = null;
  for (const k of Object.keys(kinds).filter((x) => x.startsWith('land with-rules'))) {
    const a = median(k);
    const b = median(k.replace('land with-rules', 'land no-rules'));
    if (a !== null && b !== null && a > b && (best === null || a - b > best)) best = a - b;
  }
  return best === null ? null : Math.round(best);
}

/**
 * The alert of a rules check that timed out and judged no lane. no: the run's result ({ why, timedOut, notRun,
 * timeoutMin, groups, finish }). Writes the signal rules_timeout (the Communicator posts it, tagged) and returns its
 * text; null when there is nothing to say (no timeout, or a check ahead, which no land run waits for).
 */
export function timeoutAlert({ root, engine, train = '', no, ahead = false, log = () => {}, deps = {} } = {}) {
  if (!no?.timedOut || ahead || String(train).endsWith('-ahead')) return null;
  const groups = Array.isArray(no.groups) ? no.groups : [];
  const open = groups.filter((g) => g.status === 'error').map((g) => g.filter);
  const kept = groups.filter((g) => g.status === 'pass').length;
  let extra = null;
  try {
    extra = (deps.extraMin || landExtraMin)(root, engine);
  } catch (err) {
    log(`[engine-rules] ${engine}: the land runs' record could not be read (${err.message})`);
  }
  const how = no.notRun ? 'was not run again: this tree timed out before' : `timed out after ${no.timeoutMin ?? '?'} min`;
  const where = open.length ? ` on ${open.slice(0, 3).map((f) => cut(f, 70)).join(', ')}` : '';
  const text = `Rules check of train ${train || '?'} (${engine}) ${how}${where}${no.finish ? ', and again when run alone' : ''}. `
    + `It gives no verdict, so the land run runs every rules test itself${extra ? ` (about +${extra} min by this studio's record)` : ''}.`
    + `${groups.length ? ` ${kept} of ${groups.length} part(s) were green.` : ''}`;
  const meta = { engine, train, parts: open.slice(0, 10), timeoutMin: no.timeoutMin ?? null, extraMin: extra, kept,
    total: groups.length, notRun: Boolean(no.notRun), again: Boolean(no.finish) };
  (deps.signal || emitSignal)('rules_timeout', meta, { msg: text });
  log(`[engine-rules] ${engine}: ALERT: ${text}`);
  return text;
}

export { runLimit, timedOutActive } from './rules-limits.mjs';
