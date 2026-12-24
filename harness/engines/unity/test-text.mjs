/**
 * harness/engines/unity/test-text.mjs — the tests of a C# file, read from its text: how much each one claims, and whether it
 * leaves before its last claim (harness/test-hollow.mjs asks).
 */
import { stripCs } from '../../cs-strip.mjs';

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
