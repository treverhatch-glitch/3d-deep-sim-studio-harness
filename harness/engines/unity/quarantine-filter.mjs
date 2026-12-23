/**
 * harness/engines/unity/quarantine-filter.mjs — Unity's side of the test quarantine (harness/engine-quarantine.mjs): the names
 * as a ready -testFilter value ("!A;!B"), and a run's own positive or Edit Mode filter with quarantined tests left out.
 */

const FILTER_UNSAFE = /[;"\r\n]/;
const safe = (n) => n && !FILTER_UNSAFE.test(n);
const negated = (names) => [...new Set(names)].sort().map((n) => `!${n}`);

/** The -testFilter value that leaves names out ('' for none). A name with ; " or a newline is never in it. */
export const unityQuarantineFilter = (names = []) => negated([...names].map(String).filter(safe)).join(';');
export const unsafeQuarantineNames = (names = []) => [...new Set([...names].map(String).filter((n) => FILTER_UNSAFE.test(n)))];

/** Positive -testFilter with exact matches removed and nested quarantined children negated ("P;!P.Flaky"). */
export function unityPositiveFilterArg(tests, q = []) {
  const left = tests.filter((n) => !q.includes(n));
  if (!left.length) return `-testFilter "${tests.join(';')}"`;
  const nested = q.map(String).filter((x) => safe(x) && left.some((p) => x.startsWith(`${p}.`)));
  return `-testFilter "${[...left, ...negated(nested)].join(';')}"`;
}

/** EditMode args with quarantine -testFilter added when PlayMode focus suppressed STUDIO_UNITY_QUARANTINE_FILTER. */
export function editModeQuarantineArgs(existing = '', names = []) {
  const base = String(existing || '').trim();
  if (base === 'SKIP' || /(?:^|\s)-testFilter(?:\s|=|$)/.test(base)) return base;
  const uf = unityQuarantineFilter(names);
  if (!uf) return base;
  return base ? `${base} -testFilter "${uf}"` : `-testFilter "${uf}"`;
}

/** The engine hook engine-quarantine.mjs calls: the extra variables a run is told for these names. */
export function quarantineFilterEnv(engine, names) {
  const filter = engine === 'unity' ? unityQuarantineFilter(names) : '';
  return filter ? { STUDIO_UNITY_QUARANTINE_FILTER: filter } : {};
}
