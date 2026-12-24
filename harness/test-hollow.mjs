/**
 * harness/test-hollow.mjs — a test that is still there and no longer tests: its mark taken off, the test gone from the project, or a way
 * out put before its last claim. Read from the text of two commits, by the name of the test, so a test that moved to another file is the
 * same test. How a test is read is the engine's (judges.testsIn). Only tests the target has are asked for: a new one cannot be weakened.
 */
import { projectOf } from './engines/project.mjs';

/** was, now: [{ file, text }] of the same changed test files at the two commits. One finding a test. */
export function hollowTests(was, now, engine = undefined) {
  const { testsIn } = projectOf(engine).judges;
  const all = (list) => list.flatMap(({ file, text }) => [...testsIn(text)].map(([name, t]) => ({ name, file, ...t })));
  const [before, after] = [all(was), all(now)];
  const found = (t, kind, detail) => ({ kind, file: t.file, line: 1, text: t.name, detail: `${t.name}: ${detail}` });
  const left = new Map(after.map((t) => [t.name, t]));
  const gone = before.filter((t) => !left.has(t.name));
  const fewer = before.length - after.length;
  return [
    // A renamed test is one gone and one new: only a smaller number says that something is no longer tested.
    ...(fewer > 0 ? gone.map((t) => found(t, 'test-gone', 'main runs this test and the lane does not')) : []),
    ...before.flatMap((t) => {
      const x = left.get(t.name);
      if (!x) return [];
      if (x.early && !t.early) return [found(x, 'test-emptied', 'it now returns before its last claim')];
      return t.claims && !x.claims ? [found(x, 'test-emptied', 'it claims nothing any more')] : [];
    }),
  ];
}
