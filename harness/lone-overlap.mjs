/**
 * harness/lone-overlap.mjs: when the overseer's decision window runs out with no answer, and exactly one lane of the batch
 * changed a file a failing test is tied to, that lane is held at once instead of the train bisecting for itself.
 *   loneOverlap      pure: { lane, tests, files, why } for exactly one overlapping lane, else null
 *   loneOverlapHold  the same plus the `lone_overlap_held` signal; null leaves today's narrowing or search to run
 * A test overlaps a lane by its owners (the lanes that changed its own file or class file), by a file its failure names
 * (paths), or by harness/culprit.mjs's own verdict. Zero or several overlapping lanes: null. The caller reads
 * engines.<x>.loneOverlapHold (false gives null) and passes the facts harness/culprit-facts.mjs reads.
 */
import { instantCulprit } from './culprit.mjs';
import { signal as emitSignal } from './signals.mjs';

const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);

/**
 * tests: failing test names; lanes: the batch's lane ids; owners: { test: [lane] }; paths: { test: [file the failure names] };
 * files: { lane: [changed path] } (culprit-facts); namespaces: as instantCulprit takes them; flaky: its matcher; on false: null.
 */
export function loneOverlap(input = {}) {
  const { tests = [], lanes = [], owners = {}, paths = {}, files = {}, namespaces = null, flaky = null, on = true } = input;
  if (!on) return null;
  const T = [...new Set(list(tests))];
  const L = new Set(list(lanes));
  if (!T.length || !L.size || owners?.capped?.length) return null;
  const sure = instantCulprit({ tests: T, lanes: [...L], owners, namespaces, files: null, flaky });
  const tied = new Map();
  const tie = (lane, test) => { if (L.has(lane)) tied.set(lane, [...new Set([...(tied.get(lane) || []), test])]); };
  for (const t of T) {
    for (const lane of list(owners?.[t])) tie(lane, t);
    const named = new Set(list(paths?.[t]));
    for (const lane of L) if (list(files?.[lane]).some((p) => named.has(p))) tie(lane, t);
  }
  if (sure) tie(sure.lane, T[0]);
  if (tied.size !== 1) return null;
  const [[lane, hit]] = [...tied];
  const named = new Set(T.flatMap((t) => list(paths?.[t])));
  const mine = list(files?.[lane]);
  const touched = mine.filter((p) => named.has(p));
  const shown = (touched.length ? touched : mine).slice(0, 10);
  const why = `${lane} is the only lane of the batch tied to ${hit.length} of the ${T.length} failing test(s) by the files it changed`;
  return { lane, tests: hit.slice(0, 40), files: shown, why };
}

/** loneOverlap plus its signal. deps.signal records `lone_overlap_held` {engine, train, task, tests, files}. */
export function loneOverlapHold(input = {}, { engine = null, train = null } = {}, deps = {}) {
  const r = loneOverlap(input);
  if (!r) return null;
  (deps.signal || emitSignal)('lone_overlap_held', { engine, train, task: r.lane, tests: r.tests, files: r.files }, { task: r.lane });
  return r;
}
