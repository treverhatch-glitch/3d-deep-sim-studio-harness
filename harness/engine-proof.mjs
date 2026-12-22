/**
 * harness/engine-proof.mjs — an engine gate (Unity, Godot) passes only when it proves it ran.
 * A run counts only when all of these hold:
 *   fresh results   the results file was written by THIS run (its name carries the run's nonce, or it is a report
 *                   folder that didn't exist before) and its mtime is not older than the run's start;
 *   tests ran       more than 0 test cases, unless the manifest says "allowEmpty" (Unity: studio/game.json
 *                   engines.unity.allowEmpty: true or ["PlayMode"]; Godot: studio/godot-unit.json "allowEmpty": true);
 *   a clean log     no compile error, licence (none counts against a green run that exited 0) or "Aborting batchmode" line;
 *   one story       the exit code agrees with the results (a non-zero exit, a kill or a timeout is not a pass).
 * Each failure kind has a plain line ([engine-gate] FAIL <kind>: …) and a Fix line (gate-fix.mjs ENGINE_FIXES). Pure
 * helpers; harness/unity.mjs judgeRun and harness/godot-unit.mjs call them.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { signOf, firstSign, cutShort } from './infra-red.mjs';

/** The failure kinds, each with an entry in harness/gate-fix.mjs ENGINE_FIXES. */
export const PROOF_KINDS = ['stale-results', 'no-results', 'empty-run', 'compile-error', 'licence', 'aborted', 'exit-mismatch', 'test-failed'];
/**
 * 2.73.2 (e, B-73): the kinds of an infrastructure abort: the editor didn't get to test the work, so the run is "NOT RUN
 * <kind>", never a FAIL of the game's tests (each has an ENGINE_FIXES entry too). licence and aborted are both: a licence
 * problem is always not run; "Aborting batchmode" is not run only with no results file and no compile error (with
 * results it stays FAIL aborted, 2.72). A compile error or a failing test is always a FAIL, whatever else the log says.
 */
export const INFRA_KINDS = ['out-of-memory', 'editor-killed', 'launch-failed', 'licence', 'aborted', 'ram-floor', 'busy', 'testhost', 'host'];

/** A run's nonce: in the results file name, so no file from another run can be mistaken for this run's. */
export const runNonce = () => `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

// A filesystem with coarse times (FAT: 2 s) and a clock a little ahead of the disk's: this much older still counts.
const SLACK_MS = 2000;

/** Was `file` written at or after startedAt? { ok, mtimeMs, why }. */
export function freshFile(file, startedAt, { slackMs = SLACK_MS } = {}) {
  let st = null;
  try { st = fs.statSync(file); } catch { return { ok: false, mtimeMs: 0, why: 'not written' }; }
  if (!Number.isFinite(Number(startedAt))) return { ok: true, mtimeMs: st.mtimeMs, why: '' };
  if (st.mtimeMs + slackMs < startedAt) return { ok: false, mtimeMs: st.mtimeMs, why: `last written ${Math.round((startedAt - st.mtimeMs) / 1000)} s before this run started` };
  return { ok: true, mtimeMs: st.mtimeMs, why: '' };
}

const COMPILE = { unity: /error CS\d+|Scripts have compiler errors|compilation errors? (?:found|occurred)/i, godot: /Parse Error|Failed to load script|Compile Error|Script compilation failed/i };
const LICENCE = /No valid Unity Editor license|License is not active|Failed to activate|com\.unity\.editor\.headless|licen[cs]e (?:check|activation) failed|no valid licen[cs]e/i;
const ABORTED = /Aborting batchmode/i;
// com.unity.editor.headless is an entitlement's NAME: a licensed editor prints it too. A line that says it was granted is
// no failure; a line that only names it counts only when the run left no results.
const ENTITLEMENT = /com\.unity\.editor\.headless/gi;
const DENIED = new RegExp('\\b(?:no|not|none|without|missing|denied|fail\\w*|unable|cannot|could ?n[o\']t|unavailable'
  + '|invalid|expired|revoked|unresolved)\\b', 'i');
const GRANTED = /\b(?:grant(?:ed)?|resolved|found|success\w*|succeeded)\b/i;

/** The log's lines that say the editor had no licence. bare: also a line that only names the headless entitlement. */
function licenceLines(log, { bare = false } = {}) {
  return firstLines(log, LICENCE, Infinity).filter((l) => {
    const rest = l.replace(ENTITLEMENT, '');
    if (LICENCE.test(rest)) return true;
    return DENIED.test(rest) || (bare && !GRANTED.test(rest));
  });
}

/** A complete results file with tests that all passed, from a run that exited 0: the editor was licensed enough. */
function greenRun(results, status) {
  if (!results || status !== 0 || !(Number(results.total) > 0) || Number(results.failed) > 0) return false;
  if (/^Failed/.test(results.result || '')) return false;
  return results.passed === undefined || Number(results.passed) + Number(results.skipped || 0) >= Number(results.total);
}

/** The first matching lines of a log for a pattern (at most n, deduplicated, each at most 200 characters). */
const firstLines = (log, re, n = 3) => [...new Set(String(log || '').replace(/\r/g, '').split('\n').filter((l) => re.test(l)).map((l) => l.trim().slice(0, 200)))].slice(0, n);

/** The log's signatures: [{ kind, text }] for compile errors, licence and aborted batch mode. run: { results, status }. */
export function logSignatures(log, engine = 'unity', run = {}) {
  const out = [];
  const c = firstLines(log, COMPILE[engine] || COMPILE.unity);
  if (c.length) out.push({ kind: 'compile-error', text: `the ${engine === 'godot' ? 'Godot' : 'editor'} log shows compile errors: ${c.join(' | ')}` });
  if (engine === 'unity' && !greenRun(run.results, run.status)) {
    const l = licenceLines(log);
    if (l.length) out.push({ kind: 'licence', text: `the editor log shows a licence problem: ${l[0]}` });
  }
  const a = firstLines(log, ABORTED, 1);
  if (a.length) out.push({ kind: 'aborted', text: `the editor aborted batch mode: ${a[0]}` });
  return out;
}

// Out of memory, the graphics device, a native crash, the test host and the machine: the one table in infra-red.mjs.
const OOM = signOf('out-of-memory');
const OOM_CODES = new Set([3221225495, -1073741801]);
const CRASH = signOf('crash');
const GPU = signOf('gpu');
// Windows STATUS_CONTROL_C_EXIT (the console closed or Ctrl+C: the editor was ended from outside).
const KILL_CODES = new Set([3221225786, -1073741510]);

/**
 * Was this run an infrastructure abort rather than a result? { kind, text } or null. log: the editor's output; status:
 * its exit code (null: killed); signal; spawnError (e.g. ENOENT); results: the parsed results (null: none); timedOut (our
 * own timeout: never infra here). Never infra on a compile error or a failing test in the results. runner: a test
 * runner's log (the land run), where a non-zero exit with an empty or cut-short log is the test host's.
 */
export function infraAbort({ log = '', status = null, signal = null, spawnError = null, results = null, timedOut = false, engine = 'unity', runner = false } = {}) {
  if (spawnError && spawnError.code !== 'ETIMEDOUT') return { kind: 'launch-failed', text: `the editor could not be started (${spawnError.code || spawnError.message || 'spawn failed'}): check STUDIO_${engine === 'godot' ? 'GODOT' : 'UNITY'} points at the editor and that it opens on this machine` };
  if (COMPILE[engine] && COMPILE[engine].test(String(log || ''))) return null;
  if (results && Number(results.failed) > 0) return null;
  const l = engine === 'unity' && !greenRun(results, status) ? licenceLines(log, { bare: !results }) : [];
  if (l.length) return { kind: 'licence', text: `the editor has no usable licence on this machine: ${l[0]}` };
  const m = firstLines(log, OOM, 1);
  if (OOM_CODES.has(Number(status)) || m.length) return { kind: 'out-of-memory', text: `the editor ran out of memory${m.length ? `: ${m[0]}` : ` (exit ${status}, 0xC0000017)`}` };
  // The graphics device: out of video memory or removed under the editor. The machine's, never the work's.
  const g = firstLines(log, GPU, 1);
  if (g.length) return { kind: 'gpu', text: `the graphics device failed under the editor: ${g[0]}` };
  // A native crash of the editor itself, with no result written: the machine's, started once more by the train.
  const cr = results ? [] : firstLines(log, CRASH, 1);
  if (cr.length) return { kind: 'crash', text: `the editor crashed: ${cr[0]}` };
  if (!results && !timedOut && ((status === null && signal && signal !== 'timeout') || KILL_CODES.has(Number(status)))) return { kind: 'editor-killed', text: `the editor was ended from outside (${signal || `exit ${status}`}) before it wrote any results` };
  const a = firstLines(log, ABORTED, 1);
  if (!results && a.length) return { kind: 'aborted', text: `the editor aborted batch mode before it wrote any results: ${a[0]}` };
  return results || timedOut ? null : runnerAbort(log, status, runner);
}

/** The test host crashed, the machine slept or a reaper struck, or (runner: a test runner's log) the run was cut short. */
function runnerAbort(log, status, runner) {
  const th = firstSign(log, signOf('testhost'));
  if (th) return { kind: 'testhost', text: `the test host crashed or aborted the run: ${th}` };
  const h = firstSign(log, signOf('host'));
  if (h) return { kind: 'host', text: `the machine ended the run (sleep, a reaper or the OOM killer): ${h}` };
  const cut = runner ? cutShort({ tail: log, exit: status }) : '';
  return cut ? { kind: 'testhost', text: `the run was cut short: ${cut}` } : null;
}

/** 2.73.2 (e): the line printed for a run that did not run: "[engine-gate] NOT RUN <kind> (<engine>): <text>". */
export const notRunLine = (p, engine = '') => `[engine-gate] NOT RUN ${p.kind}${engine ? ` (${engine})` : ''}: ${p.text}`;

/**
 * Does the exit code agree with the results? results: { total, failed } (or null). status: the exit code (null:
 * killed). signal: the signal that killed it. { ok, why }.
 */
export function exitAgrees(status, results, { signal = null, failCodes = [] } = {}) {
  if (!results) return { ok: true, why: '' };
  if (status === null || status === undefined) return { ok: false, why: `the run was killed${signal ? ` (${signal})` : ''} or timed out, yet a results file says ${results.failed ? `${results.failed} failed` : 'every test passed'}: a run that didn't finish proves nothing` };
  if (!results.failed && status !== 0) return { ok: false, why: `the run exited ${status} but its results say every test passed: something after the tests failed (a crash on exit, a script error, a batch-mode abort), so the results don't stand for the run` };
  if (results.failed && status === 0 && failCodes.length) return { ok: false, why: `the results say ${results.failed} test(s) failed but the run exited 0 (a runner that reports failures with exit ${failCodes.join(' or ')})` };
  return { ok: true, why: '' };
}

/** One failure, as the gate records it: { kind, text }; and the plain-words line printed for it. */
export const proofLine = (p, engine = '') => `[engine-gate] FAIL ${p.kind}${engine ? ` (${engine})` : ''}: ${p.text}`;

/** The distinct kinds of a list of { kind } (first seen first). */
export const kindsOf = (list) => [...new Set((list || []).map((p) => p.kind).filter(Boolean))];
