/**
 * harness/test-hollow.mjs — a C# test that is still there and no longer tests: its [Test] taken off, the test gone from the
 * project, or a way out put before its last Assert. Read from the text of two commits, by the name of the test, so a test
 * that moved to another file is the same test. Only tests the target has are asked for: a new one cannot be weakened.
 */
import { stripCs } from './cs-strip.mjs';

const TEST = /\[\s*(?:[\w.]+\.)?(?:Test|UnityTest|TestCase|TestCaseSource|Theory)(?:Attribute)?\b/;
const METHOD = new RegExp(
  String.raw`((?:\[[^\]]*\]\s*)+)(?:(?:public|internal|private|protected|static|async|virtual|override)\s+)*` +
    String.raw`[\w.<>[\]]+\s+(\w+)\s*\(([^)]*)\)\s*(\{|=>)`,
  'g',
);
const CLAIM = /\b(?:Assert|CollectionAssert|StringAssert|FileAssert|LogAssert|Assume)\s*\.|\bShould\w*\s*\(/g;

/** The text of a method's body and nothing after it. */
function bodyFrom(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}' && (depth -= 1) === 0) return text.slice(at + 1, i);
  }
  return text.slice(at + 1);
}

/** Is there a way out of the body itself, not of a loop or a lambda in it, before its last claim? `if (x) return;` is one. */
function leavesEarly(body) {
  const last = [...body.matchAll(CLAIM)].at(-1)?.index ?? -1;
  let depth = 0;
  for (let i = 0; i < last; i += 1) {
    if (body[i] === '{') depth += 1;
    if (body[i] === '}') depth -= 1;
    const out = /^(?:return\s*;|yield\s+break\b)/.test(body.slice(i, i + 16)) && !/\w/.test(body[i - 1] || ' ');
    if (out && (depth === 0 || /\bif\s*\([^{}]*\)\s*\{\s*$/.test(body.slice(0, i)))) return true;
  }
  return false;
}

/** Map of a file's tests: name -> { claims, early }. */
export function testsIn(source) {
  const text = stripCs(source);
  const found = [...text.matchAll(METHOD)].filter((m) => TEST.test(m[1]));
  return new Map(
    found.map((m) => {
      const at = m.index + m[0].length - 1;
      const body = m[4] === '{' ? bodyFrom(text, at) : text.slice(at + 1, text.indexOf(';', at));
      return [m[2], { claims: (body.match(CLAIM) || []).length, early: leavesEarly(body) }];
    }),
  );
}

/** was, now: [{ file, text }] of the same changed test files at the two commits. One finding a test. */
export function hollowTests(was, now) {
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
      if (x.early && !t.early) return [found(x, 'test-emptied', 'it now returns before its last Assert')];
      return t.claims && !x.claims ? [found(x, 'test-emptied', 'it has no Assert any more')] : [];
    }),
  ];
}
