/**
 * harness/engines/threejs/source.mjs — reading TypeScript as a tree: what a file imports, the names it uses that are not its own, its
 * tests. A text search would take a comment for code; this reads what the compiler reads.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let loaded = null;
/** Loaded when a Three.js game is read: a studio with another engine never needs it. */
function compiler() {
  try {
    return (loaded ??= require('typescript'));
  } catch {
    throw new Error('the package "typescript" is not installed here: npm ci, in the studio');
  }
}
const ts = new Proxy({}, { get: (_, name) => compiler()[name] });

const kindOf = (file) => (/\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
export const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kindOf(file));
export const lineOf = (tree, node) => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;

/** What the compiler cannot read: [{ line, what }]. */
export const syntaxErrors = (tree) =>
  (tree.parseDiagnostics || []).map((d) => ({
    line: tree.getLineAndCharacterOfPosition(d.start || 0).line + 1,
    what: ts.flattenDiagnosticMessageText(d.messageText, ' '),
  }));

export function walk(node, see) {
  see(node);
  ts.forEachChild(node, (c) => walk(c, see));
}

/** Every import of a file: [{ from, line, types, late }]. types: only its types are used, so nothing of it is in the build. */
export function importsOf(tree) {
  const out = [];
  walk(tree, (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      const clause = ts.isImportDeclaration(n) ? n.importClause : n;
      const named = clause?.namedBindings?.elements;
      const all = Boolean(clause?.isTypeOnly || (named && !clause.name && named.length && named.every((e) => e.isTypeOnly)));
      out.push({ from: n.moduleSpecifier.text, line: lineOf(tree, n), types: all, late: false });
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [a] = n.arguments;
      out.push({ from: a && ts.isStringLiteralLike(a) ? a.text : '', line: lineOf(tree, n), types: false, late: true });
    }
  });
  return out;
}

/** Every node that is in the program that runs: no types, no interfaces. */
function walkValues(node, see) {
  if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeParameterDeclaration(node))
    return;
  see(node);
  ts.forEachChild(node, (c) => walkValues(c, see));
}
/** Is this word the name of a thing here, and not the b of a.b, a key or a label? */
function isUse(n) {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p)) return p.name !== n;
  if (ts.isBindingElement(p)) return p.propertyName !== n;
  return (
    !(
      (ts.isPropertyAssignment(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isPropertyDeclaration(p) ||
        ts.isGetAccessor(p) ||
        ts.isSetAccessor(p)) &&
      p.name === n
    ) &&
    !ts.isImportSpecifier(p) &&
    !ts.isExportSpecifier(p) &&
    !ts.isLabeledStatement(p)
  );
}
/** Names a file gives something itself: a variable, a parameter, a function, an import. */
function ownNames(tree) {
  const own = new Set();
  const add = (name) => {
    if (!name) return;
    if (ts.isIdentifier(name)) own.add(name.text);
    else for (const e of name.elements || []) if (e.name) add(e.name);
  };
  walk(tree, (n) => {
    if (
      ts.isVariableDeclaration(n) ||
      ts.isParameter(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isClassDeclaration(n) ||
      ts.isImportSpecifier(n) ||
      ts.isImportClause(n) ||
      ts.isNamespaceImport(n)
    )
      add(n.name);
  });
  return own;
}
/** Outside names a file uses: [{ name, line }], and `Math.x` as "Math.x". */
export function outsideNames(tree) {
  const own = ownNames(tree);
  const out = [];
  walkValues(tree, (n) => {
    if (!ts.isIdentifier(n) || own.has(n.text) || !isUse(n)) return;
    const p = n.parent;
    const of = n.text === 'Math' && ts.isPropertyAccessExpression(p) && p.expression === n ? `Math.${p.name.text}` : n.text;
    out.push({ name: of, line: lineOf(tree, n) });
  });
  return out;
}
/** Variables of the file itself that can change: state that no saved game holds. */
export const loose = (tree) =>
  tree.statements.filter((s) => ts.isVariableStatement(s) && !(s.declarationList.flags & ts.NodeFlags.Const)).map((s) => lineOf(tree, s));

/** Lines where a file waits for something. */
export function waits(tree) {
  const out = [];
  walk(tree, (n) => {
    const waiting = n.kind === ts.SyntaxKind.AwaitExpression || (n.modifiers || []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
    if (waiting) out.push(lineOf(tree, n));
  });
  return out;
}
/** Every word of the code of a file that `named` says yes to: [{ name, line }]. */
export function words(tree, named) {
  const out = [];
  walkValues(tree, (n) => {
    if (ts.isIdentifier(n) && named(n.text, n)) out.push({ name: n.text, line: lineOf(tree, n) });
  });
  return out;
}

// ---------- tests ----------

const CLAIM = /^(?:assert|expect)$/;
const LEAVES = new Set(['skip', 'todo', 'only']);
/** test('name', …), test.skip('name', …), it(…): the call and what is asked of it. */
function testCall(n) {
  if (!ts.isCallExpression(n)) return null;
  const f = n.expression;
  const [base, how] = ts.isPropertyAccessExpression(f) ? [f.expression, f.name.text] : [f, ''];
  if (!ts.isIdentifier(base) || !/^(?:test|it)$/.test(base.text) || (how && !LEAVES.has(how))) return null;
  const [name] = n.arguments;
  if (!name || !ts.isStringLiteralLike(name)) return null;
  const options = n.arguments.find((a) => ts.isObjectLiteralExpression(a));
  const asked = options?.properties.some(
    (p) => p.name && LEAVES.has(p.name.getText()) && p.initializer?.kind !== ts.SyntaxKind.FalseKeyword,
  );
  const body = n.arguments.findLast((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a))?.body;
  return { name: name.text, left: Boolean(how || asked), body };
}
/** Is there a way out of the test itself, not of a function in it, before its last claim? */
function leavesEarly(body, last) {
  let out = false;
  const see = (n) => {
    if (n.pos >= last || out) return;
    if (ts.isReturnStatement(n)) out = true;
    else if (!ts.isFunctionLike(n)) ts.forEachChild(n, see);
  };
  ts.forEachChild(body, see);
  return out;
}
/** The tests of a file: name → { claims, early, left }. */
export function testsIn(text, file = 'x.test.ts') {
  const out = new Map();
  walk(parse(file, text), (n) => {
    const t = testCall(n);
    if (!t) return;
    const claims = [];
    if (t.body)
      walk(t.body, (c) => {
        if (!ts.isCallExpression(c)) return;
        let base = c.expression;
        while (ts.isPropertyAccessExpression(base) || ts.isCallExpression(base)) base = base.expression;
        if (ts.isIdentifier(base) && CLAIM.test(base.text)) claims.push(c.pos);
      });
    out.set(t.name, { claims: claims.length, early: claims.length > 0 && leavesEarly(t.body, claims.at(-1)), left: t.left });
  });
  return out;
}
/** How many tests of a file are left out. */
export const leftOut = (text, file) => [...testsIn(text, file).values()].filter((t) => t.left).length;
