/** qa/units/hollow-tests.mjs — a C# test that is there and no longer tests (harness/test-hollow.mjs), read from its text. */
import { rebuildsJudge } from '../../harness/land-kept.mjs';
import { hollowTests } from '../../harness/test-hollow.mjs';

const file = (body, more = '') => [
  { file: 'Assets/Tests/A.cs', text: `class A {\n  [Test, Timeout(9)]\n  public void One() {\n    ${body}\n  }\n${more}\n}` },
];
const FULL = 'var s = Make(); Assert.AreEqual(1, s.A); foreach (var x in s.All) { if (x == null) return; } Assert.IsTrue(s.B);';
const TWO = '  [TestCase(1)] public void Two(int n) => Assert.Less(n, 2);';
const kinds = (now, was = file(FULL, TWO)) =>
  hollowTests(was, now)
    .map((f) => `${f.kind} ${f.text}`)
    .join();

export default function hollow({ report }) {
  report('the same test, moved and with another value, is no finding', kinds(file(FULL.replace('1,', '2,'), TWO)) === '');
  report('a return before the last Assert', kinds(file(`if (1 > 0) return; ${FULL}`, TWO)) === 'test-emptied One');
  report(
    'the same in braces',
    kinds(file(FULL.replace('Assert.IsTrue', 'if (s.C) { return; } Assert.IsTrue'), TWO)) === 'test-emptied One',
  );
  report('every Assert taken out', kinds(file('var s = Make();', TWO)) === 'test-emptied One');
  report(
    'a word in a comment or a string is no Assert',
    kinds(file('// Assert.IsTrue(x);\n var s = "Assert.Fail(";', TWO)) === 'test-emptied One',
  );
  report('a test that is gone', kinds(file(FULL)) === 'test-gone Two');
  report('a test with another name is not gone', kinds(file(FULL, TWO.replace('Two', 'Pair'))) === '');
  report('a new test may do as it likes', kinds(file(FULL, `${TWO}\n [Test] public void New() { return; }`)) === '');
  const judge = (f, had = true) => rebuildsJudge(f, had);
  report(
    'what builds or plays the checks is a judge; a new test beside them is not',
    ['tools/SimCli/Play.cs', 'game/tools/SimTests/SimTests.csproj', 'Directory.Build.props', 'x/a.runsettings'].every((f) => judge(f)) &&
      judge('tools/SimCli/New.cs', false) &&
      !judge('tools/SimTests/NewTests.cs', false) &&
      !judge('Assets/Sim/Rules.cs') &&
      !judge('tools/SimTests/obj/x.cs'),
  );
}
