/**
 * harness/infra-red.mjs — the signs in a run's log that say the machine failed, not the tests: the graphics device, the test host, a native
 * crash, sleep, the OOM killer, no memory. One table for whoever judges a red run (engine-proof.mjs). Pure.
 */

/**
 * The signs, first match wins. kind: the engine-proof.mjs kind word a caller already reads. crash: the sign ends a run
 * where it stands, so tests named before it do not explain the red when no summary was written. Wording is generic:
 * the same text is printed by several engines, graphics APIs and test runners.
 */
const alt = (parts, flags = 'i') => new RegExp(parts.join('|'), flags);
export const RED_SIGNS = [
  {
    cat: 'infra_vram',
    kind: 'gpu',
    crash: true,
    re: alt([
      'Failed to evict enough memory',
      'D3D1[12]\\w*.*(?:out of (?:video )?memory|DEVICE_REMOVED)',
      'VK_ERROR_OUT_OF_DEVICE_MEMORY|VK_ERROR_DEVICE_LOST',
      'DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)|\\bdevice (?:removed|lost)\\b',
      'CUDA (?:error: )?out of memory',
    ]),
  },
  {
    cat: 'infra_native',
    kind: 'crash',
    crash: true,
    re: alt([
      '^\\s*Crash!!!|Native Crash Reporting|\\b0xC0000005\\b',
      'Received signal SIG(?:SEGV|BUS|ILL)\\b|Fatal signal \\d+|Segmentation fault',
      'Unhandled exception at 0x[0-9A-Fa-f]+|\\bAccess violation (?:reading|writing|executing)\\b',
    ]),
  },
  {
    cat: 'infra_testhost',
    kind: 'testhost',
    crash: true,
    re: alt([
      'Test host process crashed|The active test run was aborted',
      'testhost(?:\\.exe|\\.dll)?\\b.*exited with error|^\\s*Test Run Aborted\\b',
    ]),
  },
  {
    cat: 'infra_host',
    kind: 'host',
    crash: true,
    re: alt([
      '\\bsystem (?:was )?(?:slept|resumed|suspended)\\b|Kernel-Power|exit code 0xC000013A',
      'killed by (?:the )?(?:reaper|OOM(?: killer)?)\\b|Out of memory: Killed process|\\boom-kill\\b',
    ]),
  },
  {
    cat: 'infra_host',
    kind: 'out-of-memory',
    crash: false,
    re: alt([
      '\\bOut of memory\\b|Could not allocate memory|Failed to allocate memory',
      'System\\.OutOfMemoryException|0xC0000017|JavaScript heap out of memory',
    ]),
  },
];
/** Lookups by the engine-proof kind, for the callers that test one sign alone. */
export const signOf = (kind) => RED_SIGNS.find((s) => s.kind === kind)?.re || null;

// A test runner's start banner, and the summary a finished run writes: a banner without a summary is a cut-short run.
const BANNER = /\bTest run for\b/;
const SUMMARY = alt(
  [
    '\\b(?:Failed|Passed)!|\\bTotal tests:|Test Run (?:Failed|Successful)\\b|\\bTests run: \\d+',
    '^\\s*# (?:pass|fail)\\s+\\d+|^\\s*\\d+ (?:passing|failing)\\b|<test-run\\b',
  ],
  'im',
);

const lines = (t) =>
  String(t || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
/** The first line of `tail` a regex matches, trimmed to 200 characters, or ''. */
export const firstSign = (tail, re) => (lines(tail).find((l) => re.test(l)) || '').trim().slice(0, 200);

/**
 * A non-zero exit with no failed test whose log shows a runner's banner but no summary. An empty log is not enough: a
 * command that fails before it prints anything is a red, not the test host's.
 */
export function cutShort({ tail = '', exit = null, failures = [], finished = false } = {}) {
  if (!Number.isInteger(Number(exit)) || exit === null || Number(exit) === 0 || failures.length || finished) return '';
  const t = String(tail || '').trim();
  if (!t) return '';
  if (BANNER.test(t) && !SUMMARY.test(t)) return `exit ${exit}, no failed test, and the log stops after "Test run for" with no summary`;
  return '';
}
