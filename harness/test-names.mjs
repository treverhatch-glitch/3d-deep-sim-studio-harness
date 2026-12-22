/**
 * harness/test-names.mjs — the failed test names a test runner's output reports, as pure functions, so the
 * rules check's part runner (rules-parts.mjs, a script of its own) reads them as the land run does (unity-gate.mjs
 * re-exports failingTests). 3.5.1 (f5): a red is judged by these first, before any build-fault word.
 */

import { testCases, caseName } from './nunit.mjs';

/** One output line that names a failed test: the regexp match ([1] the name), or null. */
export const failedLine = (l) => /^\s*(?:\d+\)\s+)?Failed\s*:\s*(\S.*?)\s*$/.exec(l)
  || /^\s*Failed\s+([\w.<>,()+`-]+)(?:\s*\[.*)?\s*$/.exec(l)
  || /^\s*\[\s*FAILED\s*\]\s+(\S.*?)\s*$/.exec(l);

/**
 * The test names an output says failed, sorted and unique: NUnit result tags, "Failed : X", dotnet test's
 * "  Failed X [12 ms]", "[  FAILED  ] X". CRLF normalized first.
 */
export function failingTests(text) {
  const names = new Set();
  const t = String(text || '').replace(/\r\n?/g, '\n');
  for (const c of testCases(t)) if (c.result === 'Failed' && caseName(c)) names.add(caseName(c));
  for (const l of t.split('\n')) {
    const x = failedLine(l);
    if (x) names.add(x[1]);
  }
  return [...names].sort();
}
