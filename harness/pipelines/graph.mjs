/**
 * harness/pipelines/graph.mjs — who calls what in the harness, read from the source text (no code is run).
 *   moduleGraph(root)              file -> the files its text points at: an inventory only. Most of the harness is one
 *                                  import cycle, so "A reaches B" says nothing about a gate running B.
 *   codeReader(root, overrides)    the files of a root, parsed once; overrides (rel -> text) replaces a file in memory
 *   callSites(code, from, to)      where the body of one symbol calls another: { sites: [{ kind, line, guards }], error }
 * A symbol is 'harness/x.mjs#name' ('#outer.inner' for a nested one; '#cli' for the file run as a program). kind: call,
 * script (its path given to a child process), stage (`run: x` in a stage list) or passed (given to a function that may call it).
 * guards: every condition on the way to the call, in the source's words. An early return counts ('return if <cond>')
 * unless it returns a refusal ({ error }, { ok: false }, { allow: false }): a refusal does not get past the gate.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const slash = (p) => p.split(path.sep).join('/');
let tsMod = null;
/** The TypeScript compiler (a dev dependency), loaded on first use. Throws MODULE_NOT_FOUND where it is not installed. */
export function compiler() {
  if (!tsMod) tsMod = createRequire(import.meta.url)('typescript');
  return tsMod;
}

// ---------- the inventory ----------

const SKIP = new Set(['node_modules', '.git', '.studio', '.lanes', 'fixtures']);
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])(\.{1,2}\/[^'"`]+?)\1/g;
const NAMED = /(['"`])((?:harness|scripts|qa)\/[A-Za-z0-9_./-]+\.mjs)\1/g;
const JOINED = /(['"`])(harness|scripts|qa)\1\s*,\s*((?:(['"`])[A-Za-z0-9_.-]+\4\s*,\s*)*)(['"`])([A-Za-z0-9_.-]+\.mjs)\5/g;

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(f, out);
    else if (/\.(mjs|js)$/.test(e.name)) out.push(f);
  }
  return out;
}

/** The files one file's text points at (imports, quoted repo paths, path.join of them), as repo-relative paths that exist. */
export function edgesOf(root, rel, text) {
  const out = new Set();
  const add = (abs) => { if (fs.existsSync(abs) && fs.statSync(abs).isFile()) out.add(slash(path.relative(root, abs))); };
  for (const m of text.matchAll(IMPORT)) add(path.resolve(path.dirname(path.join(root, rel)), m[2]));
  for (const m of text.matchAll(NAMED)) add(path.join(root, m[2]));
  for (const m of text.matchAll(JOINED)) {
    const mid = [...m[3].matchAll(/(['"`])([A-Za-z0-9_.-]+)\1/g)].map((x) => x[2]);
    add(path.join(root, m[2], ...mid, m[6]));
  }
  out.delete(rel);
  return out;
}

/** Map(file -> Set(files it points at)) for every .mjs/.js file under dirs. */
export function moduleGraph(root, dirs = ['harness', 'scripts', '.claude/hooks']) {
  const files = dirs.flatMap((d) => walkFiles(path.join(root, d))).map((f) => slash(path.relative(root, f)));
  return new Map(files.map((rel) => [rel, edgesOf(root, rel, fs.readFileSync(path.join(root, rel), 'utf8'))]));
}

// ---------- parsed files ----------

export function codeReader(root, overrides = {}) {
  const parsed = new Map();
  const has = (rel) => rel in overrides || fs.existsSync(path.join(root, rel));
  const text = (rel) => (rel in overrides ? overrides[rel] : fs.readFileSync(path.join(root, rel), 'utf8'));
  const file = (rel) => {
    if (!parsed.has(rel)) {
      const ts = compiler();
      const sf = ts.createSourceFile(rel, text(rel), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
      parsed.set(rel, { sf, ...namesIn(sf, rel) });
    }
    return parsed.get(rel);
  };
  return { root, has, text, file, patched: (more) => codeReader(root, { ...overrides, ...more }) };
}

export const splitRef = (ref) => { const i = String(ref).indexOf('#'); return { module: ref.slice(0, i), symbol: ref.slice(i + 1) }; };

/** Every node under n, n included. */
export function nodesIn(n, out = []) {
  out.push(n);
  compiler().forEachChild(n, (c) => { nodesIn(c, out); });
  return out;
}

/** An expression without its brackets, await and the like. */
function bare(n) {
  const ts = compiler();
  let e = n;
  while (e && (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e))) e = e.expression;
  return e;
}

/** The module an import(...) in this expression loads, also as one side of `deps.x || await import(...)`; or null. */
function importedBy(expr, rel) {
  const ts = compiler();
  const e = bare(expr);
  if (!e) return null;
  if (ts.isBinaryExpression(e)) return importedBy(e.right, rel) || importedBy(e.left, rel);
  const spec = ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.ImportKeyword ? e.arguments[0] : null;
  return spec && ts.isStringLiteralLike(spec) ? relativeModule(rel, spec.text) : null;
}
const relativeModule = (rel, spec) => (spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)) : null);

/** What a file's names stand for: named (name -> { module, symbol }), spaces (name -> module), exportsOf, stars, own. */
function namesIn(sf, rel) {
  const ts = compiler();
  const f = { named: new Map(), spaces: new Map(), exportsOf: new Map(), stars: [], own: new Map() };
  const own = (name, node) => f.own.set(name, [...(f.own.get(name) || []), node]);
  for (const n of nodesIn(sf)) {
    if (ts.isImportDeclaration(n)) {
      const module = relativeModule(rel, n.moduleSpecifier.text);
      const b = n.importClause?.namedBindings;
      if (module && b && ts.isNamespaceImport(b)) f.spaces.set(b.name.text, module);
      else if (module && b) for (const x of b.elements) f.named.set(x.name.text, { module, symbol: (x.propertyName || x.name).text });
    } else if (ts.isExportDeclaration(n)) {
      const module = n.moduleSpecifier ? relativeModule(rel, n.moduleSpecifier.text) : rel;
      if (module && !n.exportClause) f.stars.push(module);
      const names = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements : [];
      if (module) for (const x of names) f.exportsOf.set(x.name.text, { module, symbol: (x.propertyName || x.name).text });
    } else if (ts.isFunctionDeclaration(n) && n.name) own(n.name.text, n);
    else if (ts.isVariableDeclaration(n) && n.initializer) {
      const module = importedBy(n.initializer, rel);
      if (ts.isIdentifier(n.name)) { if (module) f.spaces.set(n.name.text, module); else own(n.name.text, n); }
      if (module && ts.isObjectBindingPattern(n.name)) {
        for (const x of n.name.elements) f.named.set(x.name.getText(sf), { module, symbol: (x.propertyName || x.name).getText(sf) });
      }
    }
  }
  return f;
}

/** The symbol a name really is, through re-exports: { module, symbol }. */
function origin(code, ref, depth = 0) {
  if (depth > 8 || !/\.m?js$/.test(ref.module) || !code.has(ref.module)) return ref;
  const f = code.file(ref.module);
  const next = f.exportsOf.get(ref.symbol) || (f.own.has(ref.symbol) ? null : f.named.get(ref.symbol));
  if (next && (next.module !== ref.module || next.symbol !== ref.symbol)) return origin(code, next, depth + 1);
  if (next || f.own.has(ref.symbol)) return ref;
  for (const module of f.stars) {
    const r = origin(code, { module, symbol: ref.symbol }, depth + 1);
    if (code.has(r.module) && code.file(r.module).own.has(r.symbol)) return r;
  }
  return ref;
}

/** For a name that is the argument of import('./x.mjs').then((m) => ...): { module, symbol } (symbol '' for the whole module). */
function thenArg(node, rel) {
  const ts = compiler();
  for (let fn = node.parent; fn; fn = fn.parent) {
    const p = ts.isArrowFunction(fn) ? fn.parameters[0]?.name : null;
    const call = p && ts.isCallExpression(fn.parent) && ts.isPropertyAccessExpression(fn.parent.expression) ? fn.parent.expression : null;
    const module = call?.name.text === 'then' ? importedBy(call.expression, rel) : null;
    if (module && ts.isIdentifier(p) && p.text === node.text) return { module, symbol: '' };
    const x = module && !ts.isIdentifier(p) ? p.elements.find((e) => e.name.getText() === node.text) : null;
    if (x) return { module, symbol: (x.propertyName || x.name).getText() };
  }
  return null;
}

/** What an expression names ({ module, symbol }), or null. */
function meant(code, rel, node) {
  const ts = compiler();
  const f = code.file(rel);
  if (ts.isIdentifier(node)) {
    const arg = thenArg(node, rel);
    if (arg) return arg.symbol ? origin(code, arg) : null;
    if (f.named.has(node.text)) return origin(code, f.named.get(node.text));
    return f.own.has(node.text) ? { module: rel, symbol: node.text } : null;
  }
  if (!ts.isPropertyAccessExpression(node)) return null;
  const on = node.expression;
  const module = (ts.isIdentifier(on) && (thenArg(on, rel)?.module || f.spaces.get(on.text))) || importedBy(on, rel);
  return module ? origin(code, { module, symbol: node.name.text }) : null;
}

/** The declaration of 'a' or 'a.b' in a file (the whole file for 'cli'): { node, error }. */
function bodyOf(code, { module, symbol }) {
  const ts = compiler();
  if (!code.has(module)) return { node: null, error: `${module} does not exist` };
  let node = code.file(module).sf;
  if (symbol === 'cli') return { node, error: '' };
  for (const name of symbol.split('.')) {
    const declares = (n) => ts.isFunctionDeclaration(n) || (ts.isVariableDeclaration(n) && n.initializer);
    const hit = nodesIn(node).filter((n) => n !== node && declares(n) && n.name && ts.isIdentifier(n.name) && n.name.text === name);
    const top = hit.filter((n) => !hit.some((o) => o !== n && o.pos <= n.pos && o.end >= n.end));
    if (!top.length) return { node: null, error: `${module} has no ${symbol}` };
    if (top.length > 1) return { node: null, error: `${module} has ${top.length} declarations of ${name}: write outer.inner` };
    node = top[0];
  }
  return { node, error: '' };
}

// ---------- the conditions around a node ----------

const words = (n) => n.getText().replace(/\s+/g, ' ').trim();
const REFUSAL = { error: () => true, ok: (v) => v === 'false', allow: (v) => v === 'false' };
/** `deps.x || real`: a test's stand-in, never set in a real run. */
const isStandIn = (left) => /^deps(\??\.\w+)+$/.test(words(left));

function isRefusal(expr) {
  const ts = compiler();
  const e = bare(expr);
  if (!e) return false;
  if (ts.isConditionalExpression(e)) return isRefusal(e.whenTrue) && isRefusal(e.whenFalse);
  if (!ts.isObjectLiteralExpression(e)) return false;
  return e.properties.some((p) => p.name && REFUSAL[p.name.getText()]?.(p.initializer ? words(p.initializer) : ''));
}

/**
 * 'return if <cond>' for each way a statement leaves its function without a refusal, or leaves the loop round it is in.
 * inner: the statement is inside a loop of its own, whose continue and break go no further than that loop.
 */
function earlyExits(stmt, conds = [], inner = false) {
  const ts = compiler();
  if (ts.isFunctionLike(stmt)) return [];
  const round = ts.isContinueStatement(stmt) || ts.isBreakStatement(stmt);
  if ((ts.isReturnStatement(stmt) && !isRefusal(stmt.expression)) || (round && !inner)) {
    return [conds.length ? `return if ${conds.join(' && ')}` : 'always returns'];
  }
  if (ts.isIfStatement(stmt)) {
    const cond = words(stmt.expression);
    const other = stmt.elseStatement ? earlyExits(stmt.elseStatement, [...conds, `!(${cond})`], inner) : [];
    return [...earlyExits(stmt.thenStatement, [...conds, cond], inner), ...other];
  }
  const loop = ts.isIterationStatement(stmt, false);
  const within = loop || ts.isSwitchStatement(stmt);
  const out = [];
  ts.forEachChild(stmt, (c) => { out.push(...earlyExits(c, loop ? [...conds, 'a loop round runs'] : conds, inner || within)); });
  return out;
}

function guardAt(child, parent) {
  const ts = compiler();
  const not = (e) => `!(${words(e)})`;
  if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent)) {
    const cond = parent.expression || parent.condition;
    if (child === cond || /process\.argv\[1\]|\bisMain\(/.test(words(cond))) return [];
    return [child === (parent.thenStatement || parent.whenTrue) ? words(cond) : not(cond)];
  }
  if (ts.isBinaryExpression(parent) && child === parent.right) {
    const op = parent.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return [words(parent.left)];
    const either = op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken;
    return either && !isStandIn(parent.left) ? [not(parent.left)] : [];
  }
  if (ts.isWhileStatement(parent) && child === parent.statement) return [words(parent.expression)];
  if (ts.isCaseClause(parent) && child !== parent.expression) return [`case ${words(parent.expression)}`];
  if (ts.isDefaultClause(parent)) return ['default case'];
  return ts.isCatchClause(parent) ? ['catch'] : [];
}

function guardsOf(node, top) {
  const ts = compiler();
  const out = [];
  const maybe = ts.isCallExpression(node) && (node.questionDotToken || node.expression.questionDotToken);
  if (maybe) out.push(`only if ${words(node.expression)} is set`);
  for (let c = node; c !== top && c.parent; c = c.parent) {
    const p = c.parent;
    out.push(...guardAt(c, p));
    const list = p.statements;
    if (list && !ts.isSourceFile(p)) for (const s of list.slice(0, Math.max(0, list.indexOf(c)))) out.push(...earlyExits(s));
  }
  return out;
}

// ---------- the calls ----------

/** Climbs from an expression over brackets, await, ||, && and ?: to the node whose parent decides what is done with it. */
function outermost(node) {
  const ts = compiler();
  let e = node;
  for (let p = e.parent; p; p = e.parent) {
    const through = ts.isParenthesizedExpression(p) || ts.isAwaitExpression(p)
      || (ts.isConditionalExpression(p) && e !== p.condition)
      || (ts.isBinaryExpression(p) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.AmpersandAmpersandToken].includes(p.operatorToken.kind));
    if (!through) return e;
    e = p;
  }
  return e;
}

/** What is done with a reference: called, kept under a name (alias) or a key (slot), or given to a call (passed). */
function useOf(ref) {
  const ts = compiler();
  const e = outermost(ref);
  const p = e.parent;
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === e) return { kind: 'call', node: p };
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.arguments?.includes(e)) return { kind: 'passed', node: p };
  if (ts.isVariableDeclaration(p) && p.initializer === e && ts.isIdentifier(p.name)) return { kind: 'alias', name: p.name.text };
  const key = ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) && p.initializer === e ? p.name.getText() : '';
  if (!key) return null;
  const holder = outermost(p.parent).parent;
  if (key === 'run' && ts.isArrayLiteralExpression(holder)) return { kind: 'stage', node: p };
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return { kind: 'slot', name: `${holder.name.text}.${key}` };
  return ts.isCallExpression(holder) ? { kind: 'passed', node: holder } : null;
}

const isName = (n) => {
  const ts = compiler();
  const p = n.parent;
  return (ts.isPropertyAccessExpression(p) && p.name === n) || (p.name === n && !ts.isShorthandPropertyAssignment(p))
    || p.propertyName === n || ts.isImportSpecifier(p) || ts.isExportSpecifier(p);
};

/** What names a script given to a child process: 'harness/x.mjs', path.join(ROOT, 'harness', 'x.mjs'), or a file's own URL. */
function scriptRef(n, module, rel) {
  const ts = compiler();
  if (ts.isStringLiteralLike(n) && n.text === module) return n;
  if (rel === module && ts.isCallExpression(n) && words(n) === 'fileURLToPath(import.meta.url)') return n;
  if (!ts.isCallExpression(n) || !/\bjoin$|\bresolve$/.test(words(n.expression))) return null;
  const parts = n.arguments.filter((a) => ts.isStringLiteralLike(a)).map((a) => a.text);
  return `/${parts.join('/')}`.endsWith(`/${module}`) ? n : null;
}
const STARTS = /\b(spawn|spawnSync|execFile|execFileSync|fork|runLimitedSync|runLimited)\b/;

function scriptSites(all, module, rel) {
  const ts = compiler();
  if (!all.some((n) => ts.isCallExpression(n) && STARTS.test(words(n.expression)))) return [];
  return all.map((n) => scriptRef(n, module, rel)).filter(Boolean).map((ref) => ({ kind: 'script', ref, node: ref }));
}

const callsTo = (nodes, name) => nodes.filter((c) => compiler().isCallExpression(c) && words(c.expression).replaceAll('?', '') === name);

/** The calls of `table.key` in the file's own helpers that this body hands the table to: [{ node, via (the hand-over) }]. */
function helperCalls(code, rel, all, slot) {
  const ts = compiler();
  const [table, key] = slot.split('.');
  const out = [];
  for (const via of all.filter((c) => ts.isCallExpression(c) && ts.isIdentifier(c.expression))) {
    const [decl, more] = code.file(rel).own.get(via.expression.text) || [];
    const fn = decl && !more ? decl.initializer || decl : null;
    if (!fn || !ts.isFunctionLike(fn)) continue;
    via.arguments.forEach((arg, i) => {
      const p = fn.parameters[i]?.name;
      if (!p) return;
      let local = ts.isIdentifier(p) && words(arg) === table ? p.text : '';
      if (ts.isObjectLiteralExpression(arg) && ts.isObjectBindingPattern(p)) {
        const holds = (x) => (ts.isShorthandPropertyAssignment(x) ? x.name.text : x.initializer && words(x.initializer));
        const given = arg.properties.find((x) => holds(x) === table);
        const taken = given && p.elements.find((x) => (x.propertyName || x.name).getText() === given.name.getText());
        local = taken ? taken.name.getText() : '';
      }
      if (local) out.push(...callsTo(nodesIn(fn), `${local}.${key}`).map((node) => ({ node, via })));
    });
  }
  return out;
}

function symbolSites(code, rel, all, want) {
  const ts = compiler();
  const sites = [];
  for (const n of all) {
    if (!(ts.isIdentifier(n) && !isName(n)) && !ts.isPropertyAccessExpression(n)) continue;
    const m = meant(code, rel, n);
    if (!m || m.module !== want.module || m.symbol !== want.symbol) continue;
    const use = useOf(n);
    if (use?.node) { sites.push({ kind: use.kind, ref: n, node: use.node }); continue; }
    if (use) sites.push(...callsTo(all, use.name).map((node) => ({ kind: 'call', ref: n, node })));
    if (use?.kind === 'slot') sites.push(...helperCalls(code, rel, all, use.name).map((x) => ({ kind: 'call', ref: n, ...x })));
  }
  return sites;
}

/** Where the body of `from` calls `to`. sites: [{ kind, line, guards, range, ref }]; error: why the body can't be read. */
export function callSites(code, from, to) {
  const a = splitRef(from);
  const body = bodyOf(code, a);
  if (body.error) return { sites: [], error: body.error };
  const b = splitRef(to);
  const all = nodesIn(body.node);
  const want = b.symbol === 'cli' ? b : origin(code, { module: b.module, symbol: b.symbol.split('.').pop() });
  const found = b.symbol === 'cli' ? scriptSites(all, b.module, a.module) : symbolSites(code, a.module, all, want);
  const { sf } = code.file(a.module);
  const range = (n) => [n.getStart(sf), n.end];
  const guards = (s) => [...new Set([s.node, s.via, s.ref].filter(Boolean).flatMap((n) => guardsOf(n, body.node)))];
  const sites = found.map((s) => ({ kind: s.kind, line: sf.getLineAndCharacterOfPosition(s.node.getStart(sf)).line + 1,
    guards: guards(s), range: range(s.node), ref: range(s.ref) }));
  return { sites, error: '' };
}
