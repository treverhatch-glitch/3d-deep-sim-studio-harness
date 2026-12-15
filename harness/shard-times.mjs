/**
 * harness/shard-times.mjs — how a rules check's classes split over N shards by their recorded minutes. Pure: no file and no
 * process access, so a caller feeds it the minutes it read (rules-times.mjs keeps them). lptShards: longest processing time
 * first, each class onto the shard that is lightest so far. shardPlan: the same, with the classes a configured map already
 * assigns (pinned) kept where they are and counted in their shard's load. overLimit: the recorded classes over 5 minutes that
 * are not split yet. splitTaskEntries: queued-task entries (never live tasks) that ask for those classes to be split.
 * A class with no recorded minutes counts as the median of the known ones (1 when none is known) and is listed as unknown.
 */

const LIMIT_MIN = 5;
const isMin = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const shardCount = (n) => (Number.isInteger(n) && n >= 1 ? n : 1);
const roundMin = (x) => Math.round(x * 1000) / 1000;
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** The median of a list of numbers; 1 when the list is empty. */
function medianOf(xs) {
  if (!xs.length) return 1;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Place names on n shards: `pinned[i]` (names already on shard i, only those in minutesOf count) first, then every other
 * name by longest processing time (most minutes first, ties by name) onto the lightest shard (ties: the lowest index).
 */
function pack(minutesOf, names, n, pinned = []) {
  const shards = Array.from({ length: n }, () => []);
  const loads = Array.from({ length: n }, () => 0);
  const placed = new Set();
  pinned.slice(0, n).forEach((list, i) => {
    for (const name of list) {
      if (!minutesOf.has(name) || placed.has(name)) continue;
      placed.add(name);
      shards[i].push(name);
      loads[i] += minutesOf.get(name);
    }
  });
  const rest = names.filter((x) => !placed.has(x)).sort((a, b) => minutesOf.get(b) - minutesOf.get(a) || byName(a, b));
  for (const name of rest) {
    let best = 0;
    for (let i = 1; i < n; i += 1) if (loads[i] < loads[best]) best = i;
    shards[best].push(name);
    loads[best] += minutesOf.get(name);
  }
  return { shards, loads };
}

/**
 * items [{ name, minutes }] (minutes may be missing) on n shards, longest first. { shards: [[names]...] (n lists, some may
 * be empty), loads: minutes per shard, unknown: names with no recorded minutes }. n < 1 or not an integer means 1.
 */
export function lptShards(items = [], n = 1) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && x.name !== undefined && x.name !== null);
  const fill = medianOf(list.filter((x) => isMin(x.minutes)).map((x) => x.minutes));
  const minutesOf = new Map(list.map((x) => [String(x.name), isMin(x.minutes) ? x.minutes : fill]));
  const unknown = [...new Set(list.filter((x) => !isMin(x.minutes)).map((x) => String(x.name)))].sort(byName);
  const { shards, loads } = pack(minutesOf, [...minutesOf.keys()], shardCount(n));
  return { shards, loads: loads.map(roundMin), unknown };
}

/**
 * The classes (names) on n shards by their recorded minutes (`recorded`: a plain object or a Map, class to minutes).
 * `pinned`: lists of classes a configured map already puts on shard i; a pinned class that is not in `classes` is not run,
 * and lists past n are ignored (their classes are placed by length). Without pinned it is lptShards.
 * { shards, loads, unknown, spread } with spread = max(loads) - min(loads).
 */
export function shardPlan({ classes = [], recorded = {}, n = 1, pinned = [] } = {}) {
  const names = [...new Set((Array.isArray(classes) ? classes : []).map(String))];
  const rec = (c) => (recorded instanceof Map ? recorded.get(c) : recorded && hasOwn(recorded, c) ? recorded[c] : undefined);
  const fill = medianOf(names.filter((c) => isMin(rec(c))).map((c) => rec(c)));
  const minutesOf = new Map(names.map((c) => [c, isMin(rec(c)) ? rec(c) : fill]));
  const lists = (Array.isArray(pinned) ? pinned : []).map((l) => (Array.isArray(l) ? l.map(String) : []));
  const { shards, loads } = pack(minutesOf, names, shardCount(n), lists);
  const rl = loads.map(roundMin);
  const unknown = names.filter((c) => !isMin(rec(c))).sort(byName);
  return { shards, loads: rl, unknown, spread: roundMin(Math.max(...rl) - Math.min(...rl)) };
}

/**
 * The classes recorded over limitMin minutes (5) that are not in `split` (already split), as [{ cls, minutes }], longest first.
 */
export function overLimit({ recorded = {}, limitMin = LIMIT_MIN, split = [] } = {}) {
  const lim = isMin(limitMin) ? limitMin : LIMIT_MIN;
  const done = new Set((Array.isArray(split) ? split : []).map(String));
  const entries = recorded instanceof Map ? [...recorded] : Object.entries(recorded || {});
  return entries
    .filter(([cls, minutes]) => !done.has(cls) && isMin(minutes) && minutes > lim)
    .map(([cls, minutes]) => ({ cls, minutes }))
    .sort((a, b) => b.minutes - a.minutes || byName(a.cls, b.cls));
}

/**
 * Entries for a queued-tasks file from overLimit's output: one per class, on the track of the engine given (the argument
 * only, nothing built in).
 */
export function splitTaskEntries(over = [], { engine } = {}) {
  const track = `engine:${String(engine ?? '')}`;
  return (Array.isArray(over) ? over : []).filter((x) => x && typeof x.cls === 'string').map(({ cls, minutes }) => {
    const m = Math.round(Number(minutes) * 100) / 100;
    const title = `Split the test class ${cls} (${m} min recorded, over the ${LIMIT_MIN} min limit)`;
    return { title, track, kind: 'test-split', evidence: { cls, minutes: m } };
  });
}
