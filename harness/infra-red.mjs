/**
 * harness/infra-red.mjs — one classifier for a red run: was it the machine (infrastructure) or the tests? Pure.
 * classifyRed reads a run's log tail, exit code, signal and failed test names and gives { cat, infra, kind, why }:
 *   infra_vram      the graphics device ran out of memory or was removed;
 *   infra_testhost  the test host crashed or aborted, or the run ended non-zero with no failed test and a cut-short log;
 *   infra_native    a native crash of the program under test (access violation, segmentation fault);
 *   infra_host      the machine: sleep or resume, a reaper or the OOM killer, a Ctrl-C exit, out of memory, a build fault;
 *   lane_or_main    tests failed (whose red it is, the train decides: finalCategory); unknown otherwise;
 *   cancelled       the caller says a person cancelled the train (`cancelled: true`, never read from log text).
 * One table (RED_SIGNS) serves the rules shards, the land run (engine-proof.mjs, land-hang.mjs) and the post-land run
 * (two-phase-post.mjs). retryPlan: an infra red runs once more alone, then stops labelled infrastructure.
 */

/**
 * The signs, first match wins. kind: the engine-proof.mjs kind word a caller already reads. crash: the sign ends a run
 * where it stands, so tests named before it do not explain the red when no summary was written. Wording is generic:
 * the same text is printed by several engines, graphics APIs and test runners.
 */
const alt = (parts, flags = 'i') => new RegExp(parts.join('|'), flags);
export const RED_SIGNS = [
  { cat: 'infra_vram', kind: 'gpu', crash: true, re: alt([
    'Failed to evict enough memory',
    'D3D1[12]\\w*.*(?:out of (?:video )?memory|DEVICE_REMOVED)',
    'VK_ERROR_OUT_OF_DEVICE_MEMORY|VK_ERROR_DEVICE_LOST',
    'DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)|\\bdevice (?:removed|lost)\\b',
    'CUDA (?:error: )?out of memory',
  ]) },
  { cat: 'infra_native', kind: 'crash', crash: true, re: alt([
    '^\\s*Crash!!!|Native Crash Reporting|\\b0xC0000005\\b',
    'Received signal SIG(?:SEGV|BUS|ILL)\\b|Fatal signal \\d+|Segmentation fault',
    'Unhandled exception at 0x[0-9A-Fa-f]+|\\bAccess violation (?:reading|writing|executing)\\b',
  ]) },
  { cat: 'infra_testhost', kind: 'testhost', crash: true, re: alt([
    'Test host process crashed|The active test run was aborted',
    'testhost(?:\\.exe|\\.dll)?\\b.*exited with error|^\\s*Test Run Aborted\\b',
  ]) },
  { cat: 'infra_host', kind: 'host', crash: true, re: alt([
    '\\bsystem (?:was )?(?:slept|resumed|suspended)\\b|Kernel-Power|exit code 0xC000013A',
    'killed by (?:the )?(?:reaper|OOM(?: killer)?)\\b|Out of memory: Killed process|\\boom-kill\\b',
  ]) },
  { cat: 'infra_host', kind: 'out-of-memory', crash: false, re: alt([
    '\\bOut of memory\\b|Could not allocate memory|Failed to allocate memory',
    'System\\.OutOfMemoryException|0xC0000017|JavaScript heap out of memory',
  ]) },
];
/** Lookups by the engine-proof kind, for the callers that test one sign alone. */
export const signOf = (kind) => RED_SIGNS.find((s) => s.kind === kind)?.re || null;

// Exit codes and signals that are the machine's whatever the log says. Windows codes in both readings (unsigned, signed).
const EXIT_SIGNS = [
  { codes: [3221225477, -1073741819], cat: 'infra_native', kind: 'crash', why: 'exit 0xC0000005 (access violation)' },
  { codes: [3221225786, -1073741510], cat: 'infra_host', kind: 'editor-killed', why: 'exit 0xC000013A (closed from outside)' },
  { codes: [3221225495, -1073741801], cat: 'infra_host', kind: 'out-of-memory', why: 'exit 0xC0000017 (no memory)' },
];
const NATIVE = 'infra_native';
const SIGNAL_CAT = { SIGSEGV: NATIVE, SIGBUS: NATIVE, SIGILL: NATIVE, SIGABRT: NATIVE, SIGKILL: 'infra_host' };

/** engine-proof.mjs and rules-parts.mjs kinds, each on one of the four categories (callers keep reading `kind`). */
export const KIND_CAT = {
  gpu: 'infra_vram', crash: 'infra_native', testhost: 'infra_testhost', hung: 'infra_testhost', aborted: 'infra_testhost',
  host: 'infra_host', 'out-of-memory': 'infra_host', 'editor-killed': 'infra_host', 'launch-failed': 'infra_host',
  licence: 'infra_host', 'ram-floor': 'infra_host', busy: 'infra_host', 'build-fault': 'infra_host',
};
export const INFRA_CATS = ['infra_vram', 'infra_testhost', 'infra_native', 'infra_host'];
export const isInfraCat = (cat) => INFRA_CATS.includes(cat);
/** The category of a run a person cancelled: not infrastructure, not retried, charged to no lane. */
export const CANCELLED_CAT = 'cancelled';
/** The category of a rules part's result `r` ({ cat, status, notJudged, cancelled }): a cancelled run is never infra_*. */
export const partCategory = (r) => (r?.cancelled ? CANCELLED_CAT
  : r?.cat || (r?.status === 'infra' || r?.notJudged ? 'infra_testhost' : 'unknown'));

// A test runner's start banner, and the summary a finished run writes: a banner without a summary is a cut-short run.
const BANNER = /\bTest run for\b/;
const SUMMARY = alt([
  '\\b(?:Failed|Passed)!|\\bTotal tests:|Test Run (?:Failed|Successful)\\b|\\bTests run: \\d+',
  '^\\s*# (?:pass|fail)\\s+\\d+|^\\s*\\d+ (?:passing|failing)\\b|<test-run\\b',
], 'im');

const lines = (t) => String(t || '').replace(/\r\n?/g, '\n').split('\n');
/** The first line of `tail` a regex matches, trimmed to 200 characters, or ''. */
export const firstSign = (tail, re) => (lines(tail).find((l) => re.test(l)) || '').trim().slice(0, 200);

/** Did the run write its summary (or a results file: finished)? A crash sign without one cut the run short. */
export const wroteSummary = (tail, finished = false) => Boolean(finished) || SUMMARY.test(String(tail || ''));

/** The sign a log, exit code or signal shows: { cat, kind, crash, line } or null. extra: more regex sources (build faults). */
export function signIn({ tail = '', exit = null, signal = null, extra = [] } = {}) {
  for (const s of RED_SIGNS) {
    const line = firstSign(tail, s.re);
    if (line) return { cat: s.cat, kind: s.kind, crash: s.crash, line };
  }
  const x = EXIT_SIGNS.find((e) => e.codes.includes(Number(exit)));
  if (x && exit !== null) return { cat: x.cat, kind: x.kind, crash: true, line: x.why };
  const sc = SIGNAL_CAT[signal];
  if (sc) return { cat: sc, kind: sc === NATIVE ? 'crash' : 'host', crash: true, line: `ended by ${signal}` };
  for (const src of extra || []) {
    let re = null;
    try { re = new RegExp(src, 'i'); } catch { re = null; }
    const line = re ? firstSign(tail, re) : '';
    if (line) return { cat: 'infra_host', kind: 'build-fault', crash: false, line: line.slice(0, 300) };
  }
  return null;
}

/**
 * A non-zero exit with no failed test whose log shows a runner's banner but no summary. An empty log is not enough: a
 * command that fails before it prints anything is a red (selftest-351f f7b), not the test host's.
 */
export function cutShort({ tail = '', exit = null, failures = [], finished = false } = {}) {
  if (!Number.isInteger(Number(exit)) || exit === null || Number(exit) === 0 || failures.length || finished) return '';
  const t = String(tail || '').trim();
  if (!t) return '';
  if (BANNER.test(t) && !SUMMARY.test(t)) return `exit ${exit}, no failed test, and the log stops after "Test run for" with no summary`;
  return '';
}

/**
 * The category of one red. failures: failed test names the run reported. finished: the run reached its end (a results
 * file or summary). Tests that explain a red make it never infrastructure, unless a crash sign cut the run short with no
 * summary: then the machine's. cancelled: the caller knows a person cancelled the run: `cancelled`, whatever the log
 * shows. { cat, infra, kind, why, line }.
 */
export function classifyRed({ tail = '', exit, failures = [], seconds = null, signal = null, finished = false, extra = [],
  cancelled = false } = {}) {
  if (cancelled === true) {
    return { cat: CANCELLED_CAT, infra: false, kind: 'cancelled', why: 'the train was cancelled by a person', line: '' };
  }
  const fails = Array.isArray(failures) ? failures.filter(Boolean) : [];
  const sign = signIn({ tail, exit, signal, extra });
  const took = Number(seconds) >= 0 && seconds !== null ? ` after ${Math.round(Number(seconds))} s` : '';
  if (fails.length) {
    if (sign?.crash && !wroteSummary(tail, finished)) {
      const why = `${sign.line}${took}: the run was cut short before its summary, so the ${fails.length} failed test(s) do not explain it`;
      return { cat: sign.cat, infra: true, kind: sign.kind, why, line: sign.line };
    }
    const also = sign ? `; the log also shows "${sign.line}", but the tests explain the red` : '';
    const why = `${fails.length} test(s) failed (${fails.slice(0, 3).join(', ')})${also}`;
    return { cat: 'lane_or_main', infra: false, kind: 'test-failed', why, line: '' };
  }
  if (sign) return { cat: sign.cat, infra: true, kind: sign.kind, why: `${sign.line}${took}`, line: sign.line };
  const short = cutShort({ tail, exit, failures: fails, finished });
  if (short) return { cat: 'infra_testhost', infra: true, kind: 'testhost', why: `${short}${took}`, line: short };
  const why = `exit ${exit ?? signal ?? '?'} with no failed test and no sign of the machine`;
  return { cat: 'unknown', infra: false, kind: null, why, line: '' };
}

/**
 * What is done with a red of category `cat`: an infra red runs once more, alone ({ retry: true, concurrency: 1 }); a
 * second one, or any with retries off (engines.<x>.infraRetry false), stops labelled infrastructure. Others: no retry.
 */
export function retryPlan({ cat, retried = false, enabled = true } = {}) {
  if (!isInfraCat(cat)) return { retry: false };
  if (!retried && enabled) return { retry: true, concurrency: 1 };
  return { retry: false, label: 'infrastructure' };
}

/**
 * The telemetry category of a red the train has judged. An infra category stays as it is. Otherwise, from what the
 * train knows: harnessError (harness code threw) -> program_bug; flaky (every failed test is on the flaky list) ->
 * flaky; targetRed (the target alone is red) -> main_red; a cancelled run stays cancelled; else (owner proof, or the batch
 * red on a green target) lane_own.
 */
export function finalCategory({ cat = null, harnessError = false, flaky = false, targetRed = false } = {}) {
  if (cat === CANCELLED_CAT) return CANCELLED_CAT;
  if (harnessError) return 'program_bug';
  if (isInfraCat(cat)) return cat;
  if (flaky) return 'flaky';
  if (targetRed) return 'main_red';
  return 'lane_own';
}

/**
 * After a train stopped on a harness exception: which stages the next train of the same batch on the same tree skips.
 * note: { batch, tree, done: [stage names finished green], last }. { resume, skip, why }.
 */
export function resumePlan(note, { batch = '', tree = '' } = {}) {
  if (!note || !Array.isArray(note.done) || !note.done.length) return { resume: false, skip: [], why: '' };
  if (String(note.batch) !== String(batch) || !tree || String(note.tree) !== String(tree)) {
    return { resume: false, skip: [], why: 'the batch or its tree changed since the harness error: every stage runs' };
  }
  const skip = [...new Set(note.done.map(String))];
  const why = `the last train stopped on a harness error after ${note.last || skip.at(-1)}: ${skip.join(', ')} stay green`;
  return { resume: true, skip, why };
}

/** engines.<x>.infraRetry: false turns the retries of an infra red off. */
export const infraRetryOn = (cfg) => cfg?.infraRetry !== false;
