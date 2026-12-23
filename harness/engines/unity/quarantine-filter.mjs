/** harness/engines/unity/quarantine-filter.mjs — Unity's side of the test quarantine: the names as one -testFilter that leaves them out ("!A;!B"). */
const UNSAFE = /[;"\r\n]/;
/** '' for no names. A name that would break the filter is never in it. */
export const unityQuarantineFilter = (names = []) =>
  [...new Set(names.map(String).filter((n) => n && !UNSAFE.test(n)))]
    .sort()
    .map((n) => `!${n}`)
    .join(';');
export const quarantineFilterEnv = (names) => {
  const filter = unityQuarantineFilter(names);
  return filter ? { STUDIO_UNITY_QUARANTINE_FILTER: filter } : {};
};
