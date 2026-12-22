/**
 * harness/codeindex.mjs — functions and top-level names in a code file, with their line ranges (2.29).
 *
 * A real parse (the TypeScript compiler reads JavaScript too), used by `npm run map -- find <name>` (one
 * call answers "where is X and what does it take") and by the function-size check. Jed's sandbox test:
 * a map read first, then line ranges, cost 27% more than reading the file, because it added turns; a
 * lookup that answers in one call is the part worth having. GDScript files get a simpler line scan.
 * C# is read by hand over harness/cs-strip.mjs output, with no package: types, methods, properties, events and fields
 * (not a method's local functions). A C# file it can't follow has no entries and a `problem`, never half a list.
 */
import fs from 'node:fs';
import path from 'node:path';

import { createRequire } from 'node:module';
import { stripCs } from './cs-strip.mjs';

// Loaded synchronously (the done-check is synchronous); the harness lists typescript as a dev dependency.
// Without it a JavaScript file can't be read, and that is an error, not an empty answer (2.29.1: map find and
// the size check found nothing and still passed).
export const NO_PARSER = "can't read JavaScript: the typescript package isn't installed here (run npm install, or npm run setup)";
let ts = null;
function compiler() {
  if (ts === null) {
    try {
      ts = createRequire(import.meta.url)('typescript');
    } catch {
      ts = false;
    }
  }
  return ts;
}

const JS = /\.(m?js|cjs|jsx|tsx?)$/i;

/** GDScript: `func name(args)` until the next top-level `func`, `class` or end of file. */
function indexGd(text) {
  const lines = text.split('\n');
  const out = [];
  let cur = null;
  lines.forEach((l, i) => {
    const m = l.match(/^(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
    if (m || /^(class|class_name)\b/.test(l)) {
      if (cur) out.push({ ...cur, end: lastCode(lines, cur.start - 1, i - 1) + 1 });
      cur = m ? { kind: 'function', name: m[1], params: m[2].trim(), start: i + 1 } : null;
    }
  });
  if (cur) out.push({ ...cur, end: lastCode(lines, cur.start - 1, lines.length - 1) + 1 });
  return out.map((f) => ({ ...f, lines: f.end - f.start + 1 }));
}
const lastCode = (lines, from, to) => {
  for (let i = to; i > from; i -= 1) if (lines[i].trim()) return i;
  return from;
};

/** Where a C# file can't be followed: its index is then this problem and nothing else. */
class CsLost extends Error {
  constructor(at, what) { super(what); this.at = at; }
}

/** C# with its comments, literals and directives blank, or a CsLost whose `line` is the #if it can't take both parts of. */
function csCode(text) {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    .replace(/^([ \t]*#[ \t]*(?:region|endregion|error|warning|pragma|else|endif)\b)(?![^\n]*(?:"|\*\/))[^\n]*/gm, '$1');
  const lines = stripCs(src).split('\n');
  const lost = (line, what) => { throw Object.assign(new CsLost(0, what), { line }); };
  if (lines.length !== src.split('\n').length) lost(1, 'a string or comment is not closed');
  const open = [];
  const endPart = (g) => { g.odd = g.odd || g.net !== 0 || g.low < 0; };
  lines.forEach((l, i) => {
    const d = l.match(/^\s*#\s*(\w*)/);
    if (!d) {
      for (const c of l.match(/[{}]/g) || []) for (const g of open) { g.net += c === '{' ? 1 : -1; g.low = Math.min(g.low, g.net); }
      return;
    }
    lines[i] = '';
    const g = open.at(-1);
    if (d[1] === 'if') open.push({ line: i + 1, net: 0, low: 0, odd: false, other: false });
    else if (!/^(?:elif|else|endif)$/.test(d[1])) return;
    else if (!g) lost(i + 1, `#${d[1]} has no #if`);
    else {
      endPart(g);
      if (d[1] === 'endif') open.pop();
      else Object.assign(g, { net: 0, low: 0, other: true });
      if (g.other && g.odd) lost(g.line, 'the parts of this #if open different { }');
    }
  });
  if (open.length) lost(open[0].line, 'this #if has no #endif');
  return lines.join('\n');
}

/** The index of the bracket that closes the one at `at`; only that kind of bracket is counted. */
function csClose(code, at) {
  const o = code[at];
  const c = { '{': '}', '[': ']', '(': ')', '<': '>' }[o];
  for (let i = at, n = 0; i < code.length; i += 1) {
    if (code[i] === o) n += 1;
    else if (code[i] === c) { n -= 1; if (!n) return i; }
  }
  throw new CsLost(at, `${o} is not closed`);
}

/** A declaration from `from` to the { ; or } that ends its head: { end, by, cut (its = or =>, or -1) }. */
function csHead(code, from) {
  let depth = 0;
  let cut = -1;
  for (let i = from; i < code.length; i += 1) {
    const c = code[i];
    if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') { depth -= 1; if (depth < 0) throw new CsLost(i, `${c} closes nothing`); }
    else if (c === '{' && (depth || cut >= 0)) i = csClose(code, i);
    else if (c === '}' && depth) throw new CsLost(i, '} comes while a ( or [ is open');
    else if (depth) continue;
    else if (c === '{' || c === ';' || c === '}') return { end: i, by: c, cut };
    else if (c === '=' && cut < 0 && !/\boperator\s*[^\w\s(]*$/.test(code.slice(Math.max(0, i - 20), i))) cut = i;
  }
  if (depth) throw new CsLost(from, 'a ( or [ is not closed');
  return { end: code.length, by: '', cut };
}

const CS_MODS = '(?:(?:public|private|protected|internal|static|abstract|sealed|partial|readonly|ref|unsafe|new|file) )*';
const CS_TYPE = new RegExp(`^${CS_MODS}(class|struct|interface|enum|record(?: (?:class|struct))?) @?([A-Za-z_]\\w*)`);
const CS_DELEGATE = new RegExp(`^${CS_MODS}delegate (?!\\*)`);
const CS_STATEMENT = /^(?:if|else|for|foreach|while|do|switch|try|catch|finally|lock|fixed|using|return|throw|await|yield|goto|new)\b/;

/** What comes before the name of a constructor, or of a call: no type. */
const CS_NO_TYPE = new RegExp(`^${CS_MODS}(?:[\\w.]+\\.)?$`);

/** { name, params, own (no type before the name) } of a head that ends in a parameter list, else null. */
function csCallable(head) {
  let end = head.length;
  for (let i = 0; i < head.length; i += 1) {
    if (head[i] === '(' || head[i] === '[') i = csClose(head, i);
    else if (/^ where /.test(head.slice(i, i + 7)) || (head[i] === ':' && head[i + 1] !== ':' && head[i - 1] !== ':')) { end = i; break; }
  }
  const sig = head.slice(0, end).trim();
  const close = sig.at(-1);
  if (close !== ')' && !(close === ']' && /\bthis ?\[/.test(sig))) return null;
  let at = 0;
  while (at < sig.length) {
    if (sig[at] !== '(' && sig[at] !== '[') { at += 1; continue; }
    const e = csClose(sig, at);
    if (e === sig.length - 1) break;
    at = e + 1;
  }
  const params = sig.slice(at + 1, -1).trim();
  let before = sig.slice(0, at).trim();
  const op = before.match(/\b(?:(?:implicit|explicit) )?operator .+$|\boperator ?\S+$/);
  if (op) return { name: op[0], params };
  if (before.endsWith('>')) {
    let i = before.length - 1;
    for (let n = 0; i >= 0; i -= 1) { n += before[i] === '>' ? 1 : before[i] === '<' ? -1 : 0; if (!n) break; }
    before = before.slice(0, Math.max(0, i)).trim();
  }
  const m = before.match(/^(.*?)(~ ?)?@?([A-Za-z_]\w*)$/);
  return m ? { name: `${m[2] ? '~' : ''}${m[3]}`, params, own: CS_NO_TYPE.test(m[1]) } : null;
}

/** The names a field declaration gives: `int a, b = 2` gives a and b. null: this is no field declaration. */
function csFieldNames(text) {
  let t = text;
  const blank = (x) => `${x[0]}${' '.repeat(Math.max(0, x.length - 2))}${x.at(-1)}`;
  for (let i = 0; i < t.length; i += 1) {
    if (!'([{'.includes(t[i])) continue;
    const e = csClose(t, i);
    t = `${t.slice(0, i)}${blank(t.slice(i, e + 1))}${t.slice(e + 1)}`;
    i = e;
  }
  for (let was = ''; was !== t;) {
    was = t;
    t = t.replace(/<([\w\s,.?:*[\]()@]*)>(?=(\s*)(.?))/g, (x, inner, gap, next, at) => (
      t.slice(0, at).includes('=') && /["\w]/.test(next) ? x : ' '.repeat(x.length)));
  }
  const parts = t.split(',').map((x) => x.replace(/=[\s\S]*$/, '').replace(/\[\s*\]\s*$/, (x2, at, all) => (/\w\s*$/.test(all.slice(0, at)) ? '' : x2)).trim());
  const first = parts[0].match(/^[\s\S]*[^\w@][\s]*@?([A-Za-z_]\w*)$/);
  if (!first || !parts.slice(1).every((x) => /^@?[A-Za-z_]\w*$/.test(x))) return null;
  return [first[1], ...parts.slice(1).map((x) => x.replace('@', ''))];
}

/** One member after its attributes. st: { code, line, functions, names }; d: { from, at, attrs, owner }. Returns where the next starts. */
function csMember(st, d) {
  const { code, line } = st;
  const { end, by, cut } = csHead(code, d.at);
  const head = code.slice(d.at, cut >= 0 ? cut : end).replace(/\s+/g, ' ').trim();
  if (by === ';' && !head) return end + 1;
  if (by === '' || by === '}') throw new CsLost(d.at, `${by || 'the end of the file'} comes before this declaration ends`);
  const last = by === '{' ? csClose(code, end) : end;
  const add = (list, row, to = last) => {
    const start = line(d.from);
    list.push({ ...row, start, end: line(to), ...(list === st.functions ? { lines: line(to) - start + 1 } : {}), sig: row.sig || head,
      ...(d.owner ? { in: d.owner.path } : {}) });
    return to + 1;
  };
  if (/^(?:global )?using\b|^extern alias\b/.test(head) && !d.owner) return last + 1;
  const space = head.match(/^namespace [\w. ]+$/);
  if (space && !d.owner) return by === ';' ? end + 1 : csMembers(st, end + 1, { open: end });
  const type = head.match(CS_TYPE);
  if (type) return csType(st, { ...d, head, by, end, last, kind: type[1], name: type[2] });
  const fn = csCallable(head);
  if (CS_DELEGATE.test(head) && fn) return add(st.names, { kind: 'delegate', name: fn.name });
  if (!d.owner) {
    const local = fn && !fn.own && !CS_STATEMENT.test(head) && !(cut >= 0 && code[cut + 1] !== '>');
    return local ? add(st.functions, { kind: 'function', name: fn.name, params: fn.params }) : last + 1;
  }
  if (fn && (cut < 0 || code[cut + 1] === '>') && !/\bthis ?\[/.test(head)) {
    if (fn.own && fn.name.replace('~', '') !== d.owner.name) throw new CsLost(d.at, 'this is no member it knows');
    return add(st.functions, { kind: 'function', name: fn.name, params: fn.params });
  }
  const event = /^(?:\w+ )*event /.test(head);
  if (by === '{' || (cut >= 0 && code[cut + 1] === '>')) {
    const name = /\bthis ?\[/.test(head) ? 'this' : head.match(/[\w>\])?*] ?(?:[\w.<>, ]+\.)?\b@?([A-Za-z_]\w*)$/)?.[1];
    if (!name || !/ /.test(head)) throw new CsLost(d.at, 'this is no member it knows');
    let to = last;
    const init = by === '{' ? code.slice(last + 1).match(/^\s*=/) : null;
    if (init) to = csHead(code, last + 1).end;
    return add(st.names, { kind: event ? 'event' : 'property', name }, to);
  }
  const names = csFieldNames(code.slice(d.at, end));
  if (!names) throw new CsLost(d.at, 'this is no member it knows');
  const serialized = /\bSerialize(?:Field|Reference)\b/.test(d.attrs);
  const kind = event ? 'event' : /^(?:\w+ )*const /.test(head) ? 'const' : serialized ? 'serialized field' : 'field';
  for (const name of names) add(st.names, { kind, name });
  return end + 1;
}

/** A type and what is in it. d: csMember's, with { head, by, end, last, kind, name }. */
function csType(st, d) {
  const { code, line } = st;
  const at = d.owner ? `${d.owner.path}.${d.name}` : d.name;
  const row = { kind: d.kind, name: d.name, start: line(d.from), end: line(d.last), sig: d.head, ...(d.owner ? { in: d.owner.path } : {}) };
  st.names.push(row);
  if (d.by === ';') return d.end + 1;
  if (d.kind !== 'enum') return csMembers(st, d.end + 1, { path: at, name: d.name, open: d.end });
  row.keys = [];
  for (let i = d.end + 1; i < d.last;) {
    const m = /^(\s*(?:\[[^\]]*\]\s*)*)@?([A-Za-z_]\w*)/.exec(code.slice(i, d.last));
    if (m) row.keys.push({ name: m[2], line: line(i + m[1].length) });
    else if (code.slice(i, d.last).trim()) throw new CsLost(i, 'this is no enum member');
    for (; i < d.last && code[i] !== ','; i += 1) if (code[i] === '(' || code[i] === '[') i = csClose(code, i);
    i += 1;
  }
  return d.last + 1;
}

/** The members from `from` to the } of `scope` (or to the end of the file, with none). Returns the index after it. */
function csMembers(st, from, scope = null) {
  const { code } = st;
  const skip = (i) => { let k = i; while (/\s/.test(code[k] || '')) k += 1; return k; };
  for (let i = skip(from); ; i = skip(i)) {
    if (i >= code.length) {
      if (scope) throw new CsLost(scope.open, '{ is not closed');
      return i;
    }
    if (code[i] === '}') {
      if (!scope) throw new CsLost(i, '} closes nothing');
      return i + 1;
    }
    const d = { from: i, at: i, attrs: '', owner: scope?.path ? scope : null };
    while (code[d.at] === '[') {
      const e = csClose(code, d.at);
      const attr = code.slice(d.at, e + 1);
      d.at = skip(e + 1);
      if (/^\[\s*(?:assembly|module)\s*:/.test(attr)) d.from = d.at;
      else d.attrs += attr;
    }
    i = d.at < code.length && code[d.at] !== '}' ? csMember(st, d) : d.at;
  }
}

/** C#: { functions, names } as indexFile's, each with `sig` (its declaration) and `in` (the type it is in); or { problem }. */
function indexCs(text) {
  const st = { functions: [], names: [] };
  try {
    st.code = csCode(text);
    const breaks = [...st.code.matchAll(/\n/g)].map((m) => m.index);
    st.line = (at) => {
      let [lo, hi] = [0, breaks.length];
      while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid] < at) lo = mid + 1; else hi = mid; }
      return lo + 1;
    };
    csMembers(st, 0);
    return { functions: st.functions, names: st.names };
  } catch (err) {
    if (!(err instanceof CsLost)) throw err;
    return { functions: [], names: [], problem: { line: err.line || st.line(err.at), what: err.message } };
  }
}

/**
 * { functions: [{ name, kind, params, start, end, lines, key? }], names: [{ name, kind, start, keys? }] } (key: anonymous only).
 * C# adds `sig` and `in` to each, and { problem: { line, what } } with both lists empty for a file it can't follow.
 */
export function indexFile(file, text = fs.readFileSync(file, 'utf8')) {
  if (/\.gd$/i.test(file)) return { functions: indexGd(text), names: [] };
  if (/\.cs$/i.test(file)) return indexCs(text);
  if (!JS.test(file)) return { functions: [], names: [] };
  const t = compiler();
  if (!t) throw Object.assign(new Error(NO_PARSER), { code: 'STUDIO_NO_PARSER' });
  const sf = t.createSourceFile(file, text, t.ScriptTarget.Latest, true, /x$/i.test(file) ? t.ScriptKind.TSX : /ts$/i.test(file) ? t.ScriptKind.TS : t.ScriptKind.JS);
  const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const functions = [];
  const names = [];
  const params = (fn) => (fn.parameters || []).map((p) => p.name.getText(sf)).join(', ');
  const nameOf = (node) => {
    if (node.name && t.isIdentifier(node.name)) return node.name.text;
    if (node.name) return node.name.getText(sf);
    const p = node.parent;
    if (p && t.isVariableDeclaration(p) && t.isIdentifier(p.name)) return p.name.text;
    if (p && (t.isPropertyAssignment(p) || t.isPropertyDeclaration(p))) return p.name.getText(sf);
    if (p && t.isBinaryExpression(p)) return p.left.getText(sf).slice(0, 40);
    return null;
  };
  // 2.58.3 (crew P-034): a key for an anonymous function that survives lines inserted above it: the calls and named
  // functions it sits in (a test's describe/it titles), the call it is an argument to, else its first line's text.
  // A repeat of the same key in one file gets "#2", "#3"… in file order.
  const fnLike = (n) => t.isFunctionDeclaration(n) || t.isMethodDeclaration(n) || t.isFunctionExpression(n) || t.isArrowFunction(n) || t.isGetAccessor(n) || t.isSetAccessor(n) || t.isConstructorDeclaration(n);
  const callLabel = (call) => {
    const a0 = call.arguments[0];
    const label = a0 && (t.isStringLiteral(a0) || t.isNoSubstitutionTemplateLiteral(a0)) ? JSON.stringify(a0.text.slice(0, 80)) : '';
    return `${call.expression.getText(sf).replace(/\s+/g, '').slice(0, 40)}(${label})`;
  };
  const keysSeen = new Map();
  const anonKey = (node, start) => {
    const own = node.parent && t.isCallExpression(node.parent) && node.parent.arguments.includes(node) ? callLabel(node.parent) : (text.split('\n')[start - 1] || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const outer = [];
    for (let a = node.parent && t.isCallExpression(node.parent) ? node.parent.parent : node.parent; a && a !== sf; a = a.parent) {
      if (fnLike(a) && (t.isConstructorDeclaration(a) || nameOf(a))) outer.unshift(t.isConstructorDeclaration(a) ? 'constructor' : nameOf(a));
      else if (t.isCallExpression(a) && a.arguments.some((x) => fnLike(x)) && a.arguments[0] && (t.isStringLiteral(a.arguments[0]) || t.isNoSubstitutionTemplateLiteral(a.arguments[0]))) outer.unshift(callLabel(a));
    }
    const base = [...outer, own].join(' > ');
    const n = (keysSeen.get(base) || 0) + 1;
    keysSeen.set(base, n);
    return n > 1 ? `${base} #${n}` : base;
  };
  const visit = (node) => {
    if (t.isFunctionDeclaration(node) || t.isMethodDeclaration(node) || t.isFunctionExpression(node) || t.isArrowFunction(node) || t.isGetAccessor(node) || t.isSetAccessor(node) || t.isConstructorDeclaration(node)) {
      const start = line(node.getStart(sf));
      const end = line(node.getEnd());
      const name = t.isConstructorDeclaration(node) ? 'constructor' : nameOf(node);
      // Small anonymous callbacks are noise in a lookup; long ones still count for the size check.
      if (name || end - start + 1 > 20) functions.push({ kind: 'function', name: name || `(anonymous, line ${start})`, params: params(node), start, end, lines: end - start + 1, ...(name ? {} : { key: anonKey(node, start) }) });
    }
    if (t.isClassDeclaration(node) && node.name) names.push({ kind: 'class', name: node.name.text, start: line(node.getStart(sf)), end: line(node.getEnd()) });
    t.forEachChild(node, visit);
  };
  visit(sf);
  // Top-level names, with the keys of object literals (TUNING tables and the like).
  for (const st of sf.statements) {
    if (!t.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (!t.isIdentifier(d.name)) continue;
      let init = d.initializer;
      while (init && (t.isAsExpression?.(init) || t.isParenthesizedExpression(init) || (t.isCallExpression(init) && /freeze$/.test(init.expression.getText(sf))))) init = t.isCallExpression(init) ? init.arguments[0] : init.expression;
      const keys = init && t.isObjectLiteralExpression(init) ? init.properties.filter((p) => p.name).map((p) => ({ name: p.name.getText(sf), line: line(p.getStart(sf)) })) : null;
      names.push({ kind: 'const', name: d.name.text, start: line(d.getStart(sf)), end: line(d.getEnd()), ...(keys ? { keys } : {}) });
    }
  }
  return { functions, names };
}

// What an engine or a .NET build makes beside the sources: skipped next to an Assets folder, or next to a .csproj.
const MADE_BY_ENGINE = new Set(['Library', 'Temp', 'Logs', 'UserSettings', 'obj', 'Build', 'Builds', 'PackageCache']);
const MADE_BY_DOTNET = new Set(['obj', 'bin']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.studio', '.lanes', 'dist', 'build', 'export', '.godot', '__pycache__']);

/** Code files under the given roots (relative to `root`; '' is all of it). */
export function codeFiles(root, roots, skip = SKIP_DIRS) {
  const out = [];
  const walk = (rel) => {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) return;
    const list = fs.readdirSync(full, { withFileTypes: true });
    const engine = list.some((e) => e.name === 'Assets' && e.isDirectory());
    const dotnet = list.some((e) => /\.csproj$/i.test(e.name));
    const made = (n) => (engine && MADE_BY_ENGINE.has(n)) || (dotnet && MADE_BY_DOTNET.has(n));
    for (const e of list) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skip.has(e.name) && !e.name.startsWith('.') && !made(e.name)) walk(r);
      } else if ((JS.test(e.name) || /\.(?:gd|cs)$/i.test(e.name)) && !/\.min\./.test(e.name)) out.push(r);
    }
  };
  for (const r of roots) walk(r);
  return out;
}
