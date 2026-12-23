#!/usr/bin/env node
/**
 * qa/verify-unity-csharp-syntax.mjs — the C# syntax check of the lane check: every rule with text that breaks it and text
 * that does not, valid C# that looks broken, the Unity template itself, one bracket cut from each of its files, the lane
 * rules (only what the lane changed blocks it) and the time 300 files take. --grammar <folder> also runs the texts through
 * the tree-sitter grammar installed in that folder; without one there and none in this repo those checks are skipped.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { csharpSyntax } from '../harness/engines/unity/checks/csharp-syntax.mjs';
import { checker, laneKit } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'engine', '_unity');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-cs-'));
const NONE = path.join(T, 'no-grammar');
const { ok, end } = checker();
const write = (f, text) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const asked = process.argv[process.argv.indexOf('--grammar') + 1];
const GRAMMAR = process.argv.includes('--grammar') ? asked : ROOT;
const hasGrammar = (() => {
  try {
    createRequire(path.join(path.resolve(GRAMMAR), 'x.js')).resolve('@vscode/tree-sitter-wasm');
    return true;
  } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND') return false;
    throw err;
  }
})();

let made = 0;
/** What the check says of these files, as a project of their own. The hand checks judge unless a grammar folder is given. */
function judge(files, o = {}) {
  made += 1;
  const dir = path.join(T, `p${made}`);
  for (const [f, text] of Object.entries(files)) write(path.join(dir, 'Assets', f), text);
  return csharpSyntax(dir, { grammar: NONE, ...o });
}
const lines = (r) => r.problems.map((x) => `${x.line} ${x.what}`);
const method = (body) => `class A\n{\n    void M(int x)\n    {\n${body}\n    }\n}\n`;

/** id: [the rule, the broken text, the line it must name, what it must say, the same text put right]. */
const RULES = [
  ['a closing bracket of another kind', method('        F(x;\n        G();'), 5, 'is still open', method('        F(x);\n        G();')],
  ['a closing brace too many', `${method('')}}\n`, 8, 'closes nothing', method('')],
  [
    'a brace never closed names its opener',
    method('        if (x > 1)\n        {\n            F();\n'),
    6,
    'is not closed',
    method('        if (x > 1)\n        {\n            F();\n        }'),
  ],
  ['a square bracket never closed', method('        F(a[1);'), 5, 'is still open', method('        F(a[1]);')],
  ['a string', method('        F("abc);'), 5, 'a string is not closed', method('        F("abc");')],
  ['a verbatim string', method('        F(@"abc\n);'), 5, 'a verbatim string', method('        F(@"abc\n");')],
  ['an interpolated string', method('        F($"a {x} b);'), 5, 'interpolated string is not closed', method('        F($"a {x} b");')],
  ['a hole of an interpolated string', method('        F($"a {x b");'), 5, 'not closed', method('        F($"a {x} b");')],
  ['a character', method("        F('a);"), 5, 'a character literal', method("        F('a');")],
  ['a block comment', method('        /* F();'), 5, 'comment is not closed', method('        /* F(); */')],
  ['a raw string', method('        F("""abc");'), 5, 'a raw string', method('        F("""abc""");')],
  ['#if with no #endif', `#if UNITY_EDITOR\n${method('')}`, 1, '#if has no #endif', `#if UNITY_EDITOR\n${method('')}#endif\n`],
  ['#endif with no #if', `${method('')}#endif\n`, 8, '#endif has no #if', method('')],
  [
    '#else after #else',
    `#if A\n#else\n#else\n#endif\n${method('')}`,
    3,
    'comes after the #else',
    `#if A\n#elif B\n#else\n#endif\n${method('')}`,
  ],
  [
    'an #if that is no condition',
    `#if A &&\n#endif\n${method('')}`,
    1,
    'is not a condition',
    `#if A && !(B || C == true) // why\n#endif\n${method('')}`,
  ],
  ['#region with no #endregion', `#region a\n${method('')}`, 1, '#region has no #endregion', `#region it's a\n${method('')}#endregion\n`],
  [
    '#endregion inside an #if',
    `#region a\n#if B\n#endregion\n#endif\n${method('')}`,
    3,
    'the #if of line 2 is still open',
    `#region a\n#if B\n#endif\n#endregion\n${method('')}`,
  ],
  [
    'a word that is no directive',
    `#endfi\n${method('')}`,
    1,
    'is not a directive',
    `#pragma warning disable 0649\n#nullable enable\n${method('')}`,
  ],
  ['a class with no body', `class B;\n${method('')}`, 1, 'class B has no body', `class B { }\n${method('')}`],
  ['a namespace with no body', 'namespace N\n', 1, 'namespace N has no body', 'namespace N\n{\n}\n'],
  [
    'return with no ; before }',
    'class A\n{\n    int M()\n    {\n        return 1\n    }\n}\n',
    5,
    'has no ;',
    'class A\n{\n    int M()\n    {\n        return 1;\n    }\n}\n',
  ],
  [
    'var with no ; before a statement',
    method('        var y = x + 1\n        if (y > 1) F();'),
    5,
    'has no ;',
    method('        var y = x + 1;\n        if (y > 1) F();'),
  ],
  [
    'a call with no ; before a statement',
    method('        Debug.Log("a")\n        return;'),
    5,
    'has no ;',
    method('        Debug.Log("a");\n        return;'),
  ],
  [
    'a field with no ; before a member',
    'class A\n{\n    [Range(0, 1)]\n    public float a = 1f\n    public int b;\n}\n',
    4,
    'has no ;',
    'class A\n{\n    [Range(0, 1)]\n    public float a = 1f;\n    public int b;\n}\n',
  ],
  ['a merge conflict marker', `<<<<<<< HEAD\n${method('')}`, 1, 'merge conflict', method('')],
  [
    'an error only one side of #if has',
    method('#if UNITY_EDITOR\n        F();\n#else\n        F(;\n#endif'),
    8,
    'is still open',
    method('#if UNITY_EDITOR\n        F();\n#else\n        G();\n#endif'),
  ],
];

const VALID = {
  'verbatim strings': method('        F(@"a ""b"" { \\", @"\n#region x\n#endif\n", @"");'),
  'raw strings': method('        F("""a "b" {""", $"""{x} "q" """, $$"""{ {{x}} }""", """\n    #if A\n    }\n    """);'),
  'interpolation with nested braces': method(
    '        F($"{{{x}}} {{ {(x > 1 ? "a}" : "b{")} {new[] { 1, 2 }.Length}", $@"{x}\\ ""{{""\n");',
  ),
  'format specifiers': method('        F($"{x:0.00} {x,-8:X2} {x:hh\\\\:mm} {global::N.C.X}");'),
  'character literals': method("        F('{', '\"', '\\'', '\\\\', '\\u0041', '(');"),
  comments: `// it's " { ( /*\n/* " ' { // */\n/// <summary>don't {</summary>\n${method('        F(); // } "')}`,
  'directives in text': method('        F(@"\n#if A\n", "#endif"); /*\n#endregion\n*/'),
  '#if inside a method': method(
    '#if UNITY_EDITOR\n        if (x > 1)\n        {\n#else\n        if (x > 2)\n        {\n#endif\n            F();\n        }',
  ),
  'text no symbol compiles': `#if false\n  don't " { /* read\n#elif NEVER && !NEVER\n  )\n#endif\n${method('')}`,
  attributes:
    'using System;\n[assembly: Foo("a")]\n[Serializable, Bar(X = 1)]\npublic class A\n{\n    [Hide] [Range(0, 1)]\n    public int a = 5;\n    [Hide]\n    public int B { get; private set; } = 2;\n}\n',
  generics:
    'class A<T, U> where T : class, new() where U : struct\n{\n    Dictionary<int, List<List<int>>> d = new Dictionary<int, List<List<int>>>();\n    bool M(int a, int b) => a >> 2 > b;\n    void N<V>()\n        where V : class\n    {\n    }\n}\n',
  lambdas: method(
    '        Func<int, int> f = a =>\n        {\n            return a;\n        };\n        list.Where(a => a > 1)\n            .Select(a => new { a, b = 1 })\n            .ToList();\n        Action g = static () => { };',
  ),
  'switch expressions': method(
    '        var y = x switch\n        {\n            1 => "a",\n            > 2 and < 5 => "b",\n            _ => throw new Exception()\n        };\n        switch (x)\n        {\n            case 1:\n                return;\n            default:\n                break;\n        }',
  ),
  records: 'public record A(int X, string Y);\nrecord B(int X) : A(X, "a")\n{\n    public int Z { get; init; }\n}\n',
  patterns: method(
    '        if (o is A { X: > 1, Y: { } y } && o is not null)\n            return;\n        var z = o as\n            string;\n        var w = o ??\n            throw new Exception();',
  ),
  'long statements': method(
    '        var a = x > 1\n            ? 1\n            : 2;\n        a = a\n            + 1;\n        foreach (var b in c)\n            F(b);\n        for (int i = 0, j = 1; i < 2; i++, j--)\n            if (i > 1)\n                break;\n            else\n                continue;\n        do F(); while (x > 1);\n        var q = from e in c\n            where e > 1\n            orderby e descending\n            select e;',
  ),
  'initialisers and enums':
    'enum E : byte { A = 1, B = A << 1 }\nclass A\n{\n    int[] a = { 1, 2 };\n    B b = new B { X = 1, Y = { 1, 2 }, ["k"] = 3 };\n    int this[int i] { get => a[i]; set => a[i] = value; }\n    ~A() => F();\n    public static A operator +(A l, A r) => l;\n    unsafe ref int M(int* p) { return ref *(p + 1); }\n}\n',
  'names that are keywords': method(
    '        int @class = 1;\n        F(@class, nameof(@class));\n        var record = 1;\n        record = 2;',
  ),
  'a byte order mark and Windows line ends': `\uFEFF#if A\n#endif\n${method('        F();')}`.replace(/\n/g, '\r\n'),
};

function rules() {
  for (const [what, bad, line, says, good] of RULES) {
    const [b, g] = [judge({ 'A.cs': bad }), judge({ 'A.cs': good })];
    ok(
      `CS-01 ${what}: found on its line, and quiet when it is right`,
      !b.ok &&
        b.problems.some((x) => x.line === line && x.what.includes(says) && x.file === 'Assets/A.cs') &&
        g.ok &&
        b.judgedBy === 'hand checks',
      { line, bad: lines(b), good: lines(g) },
    );
  }
  for (const [what, text] of Object.entries(VALID)) {
    const r = judge({ 'A.cs': text });
    ok(`CS-02 valid C# is not flagged: ${what}`, r.ok, lines(r));
  }
}

function lane() {
  const bad = 'class A {\n';
  const files = { 'Mine.cs': bad, 'Theirs.cs': bad };
  const r = judge(files, { files: ['Assets/Mine.cs', 'Assets/Gone.cs'] });
  ok(
    'CS-03 only a file the lane changed blocks it, another file is a warning',
    r.problems.length === 1 &&
      r.problems[0].file === 'Assets/Mine.cs' &&
      r.warnings.some((w) => w.file === 'Assets/Theirs.cs' && w.what.startsWith('in a file this lane does not change')),
    r,
  );
  const was = path.join(T, 'was');
  write(path.join(was, 'Assets/Mine.cs'), 'class A\n{\n    class Old;\n}\n');
  const both = judge(
    { 'Mine.cs': '\nclass A\n{\n    class Old;\n    class New;\n    class Old;\n}\n' },
    { files: ['Assets/Mine.cs'], before: () => was },
  );
  ok(
    'CS-04 what the file had before the lane is a warning, one more of the same is not',
    both.problems.length === 2 && both.warnings.filter((w) => w.what.startsWith('older than this lane')).length === 1,
    both,
  );
  const names = judge({
    'Game.cs': 'public class Other { }\n',
    'Part.Two.cs': 'public partial class Part { }\n',
    'Inner.cs': 'class Hidden { }\n',
    'Flat.cs': 'namespace N;\npublic record struct Flat(int X);\n',
  });
  ok(
    "CS-05 a public type not named like its file, and text Unity's C# 9 does not have, are warnings",
    names.ok &&
      names.warnings
        .filter((w) => /not named like/.test(w.what))
        .map((w) => w.file)
        .join() === 'Assets/Game.cs' &&
      names.warnings.filter((w) => /needs C# 10/.test(w.what)).length === 2,
    names,
  );
}

function template() {
  const r = csharpSyntax(TPL, { grammar: NONE });
  ok(
    'CS-06 every C# file of the Unity template is well-formed',
    r.ok,
    r.problems.map((x) => `${x.file}:${x.line} ${x.what}`),
  );
  const cut = {};
  const walk = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (f.endsWith('.cs')) cut[path.relative(TPL, f).replace(/[\\/]/g, '-')] = fs.readFileSync(f, 'utf8');
    });
  walk(path.join(TPL, 'Assets'));
  const names = Object.keys(cut);
  const broken = judge(Object.fromEntries(names.map((n) => [n, cut[n].replace(/\}(\s*)$/, '$1')])));
  const missed = names.filter((n) => !broken.problems.some((x) => x.file === `Assets/${n}`) && /\}\s*$/.test(cut[n]));
  ok(`CS-07 the last } cut from each of its ${names.length} files is found in every one`, names.length > 50 && !missed.length, missed);
  const many = path.join(T, 'many');
  for (let i = 0; i < 300; i += 1) write(path.join(many, 'Assets', `F${i}.cs`), cut[names[i % names.length]]);
  let best = Infinity;
  let wall = Infinity;
  for (let i = 0; i < 3; i += 1) {
    const from = process.cpuUsage();
    wall = Math.min(wall, csharpSyntax(many, { grammar: NONE }).ms);
    const used = process.cpuUsage(from);
    best = Math.min(best, (used.user + used.system) / 1000);
  }
  ok(
    `CS-08 300 files take under a second of processor time (${Math.round(best)} ms; ${wall} ms on the clock of this machine)`,
    best < 1000,
    best,
  );
}

function grammar() {
  if (!hasGrammar) {
    console.log('SKIP CS-09: @vscode/tree-sitter-wasm is not installed here: the grammar was not run (--grammar <folder>)');
    return;
  }
  const o = { grammar: GRAMMAR };
  const bad = judge(Object.fromEntries(RULES.map((x, i) => [`A${i}.cs`, x[1]])), o);
  const quiet = RULES.filter((x, i) => !bad.problems.some((p) => p.file === `Assets/A${i}.cs`)).map((x) => x[0]);
  ok(
    'CS-09 with the grammar installed it is the judge, and every broken text is still found',
    bad.judgedBy === 'tree-sitter' && !quiet.length,
    { by: bad.judgedBy, quiet },
  );
  const good = judge(Object.fromEntries([...RULES.map((x) => x[4]), ...Object.values(VALID)].map((x, i) => [`A${i}.cs`, x])), o);
  ok('CS-10 the grammar flags none of the valid texts', good.ok && good.judgedBy === 'tree-sitter', good.problems);
  const only = method('        int = 5;');
  ok(
    'CS-11 the grammar finds what the hand checks leave alone',
    judge({ 'A.cs': only }).ok && judge({ 'A.cs': only }, o).problems[0]?.line === 5,
    judge({ 'A.cs': only }, o),
  );
  const r = csharpSyntax(TPL, o);
  ok('CS-12 every C# file of the template parses', r.ok && r.judgedBy === 'tree-sitter', r.problems);
}

function fallback() {
  const dir = path.join(T, 'broken');
  write(path.join(dir, 'node_modules/@vscode/tree-sitter-wasm/package.json'), '{"main":"x.cjs"}');
  write(path.join(dir, 'node_modules/@vscode/tree-sitter-wasm/x.cjs'), 'throw new Error("no wasm here");');
  const r = judge({ 'A.cs': 'class A {\n' }, { grammar: dir });
  ok(
    'CS-13 a grammar that cannot run is said, and the hand checks judge',
    !r.ok && r.judgedBy === 'hand checks' && /could not run.*no wasm here/.test(r.warnings[0]?.what),
    r,
  );
}

/** The lane check itself, once the stage is in it.  */
function wired() {
  const runs = fs.readFileSync(path.join(ROOT, 'harness/pipelines/unity-validation/core.mjs'), 'utf8').includes("'csharpText'");
  const check = laneKit(path.join(T, 'kit'), { base: { 'Assets/Old.cs': 'public class Old {\n' } });
  const F = 'Assets/Game/CsCheck.cs';
  const [bad, good] = [check({ [F]: 'public class CsCheck {\n' }), check({ [F]: 'public class CsCheck { }\n' })];
  ok(
    'CS-14 a lane with broken C# is handed back with the file and line, the same lane put right is not',
    runs &&
      !bad.ok &&
      bad.why.includes(`${F}:1 `) &&
      !`${good.why}${good.error || ''}`.includes('CsCheck') &&
      good.warnings?.some((w) => w.includes('Assets/Old.cs:1')),
    { bad, good },
  );
}

try {
  rules();
  lane();
  template();
  fallback();
  grammar();
  wired();
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
end('CS-SYNTAX');
