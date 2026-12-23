/**
 * harness/pipelines/unity-validation/adapters/unity-csharp-syntax.mjs — is a project's C# well-formed text? It runs with no
 * editor and no dotnet, before Unity starts, and knows no types: a wrong name or a missing using still needs the compiler.
 *   csharpSyntax(projectDir, { files, before, grammar }) -> { ok, problems: [{ file, line, what }], warnings, judgedBy, ms }
 *   files: the .cs files the lane changed, relative to the project (none given: all). Another file's problem is a warning,
 *   and so is one the folder before() gives (the project without the lane) already has.
 * Each file is read once for every set of #if symbols that changes its text, as the compiler reads it. Directives,
 * literals and bodies are checked here. When the tree-sitter C# grammar is installed (@vscode/tree-sitter-wasm; grammar:
 * another folder with that package) its ERROR and MISSING nodes decide the rest; without it the bracket and semicolon
 * rules below do, and they stay silent when they are not sure. judgedBy names which one it was.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isMain } from '../../../is-main.mjs'; import { stripCs } from '../../../cs-strip.mjs';

const SELF = fileURLToPath(import.meta.url);
const NOT_SOURCE = /^(?:Library|Temp|Logs|obj|bin|node_modules|Build|Builds|UserSettings)$|^\.|~$/;

const lineAt = (text, i) => (text.slice(0, i).match(/\n/g) || []).length + 1;
const run = (s, i, ch) => { let k = i; while (s[k] === ch) k += 1; return k - i; };
const problem = (line, what) => ({ line, what });

/** A literal or comment with no end: the readers below return the index after one, or throw this where it starts. */
class Open extends Error {
  constructor(at, what) { super(what); this.at = at; }
}

/** A hole of an interpolated string, from after its `{` to after its `close` closing braces. */
function hole(s, start, { close, lines, from }) {
  let depth = 0;
  for (let i = start; i < s.length;) {
    const c = s[i];
    if (c === '\n' && !lines) break;
    if (c === '}' && depth === 0) {
      if (run(s, i, '}') >= close) return i + close;
      break;
    }
    if (c === ':' && depth === 0) {
      if (s[i + 1] === ':') { i += 2; continue; }
      const end = s.indexOf('}'.repeat(close), i);
      if (end < 0 || (!lines && s.slice(i, end).includes('\n'))) break;
      return end + close;
    }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    i = literal(s, i) ?? i + 1;
  }
  throw new Open(from, 'an interpolated string has a { with no }');
}

function interpolated(s, from, body, verbatim) {
  for (let i = body; i < s.length;) {
    const c = s[i];
    if (c === '"' && !(verbatim && s[i + 1] === '"')) return i + 1;
    if (c === '\n' && !verbatim) break;
    if (c === '"' || (c === '\\' && !verbatim) || ((c === '{' || c === '}') && s[i + 1] === c)) i += 2;
    else if (c === '{') i = hole(s, i + 1, { close: 1, lines: verbatim, from });
    else i += 1;
  }
  throw new Open(from, `${verbatim ? 'a verbatim' : 'an'} interpolated string is not closed`);
}

function raw(s, from, { body, quotes, dollars }) {
  for (let i = body; i < s.length;) {
    const [q, b] = [run(s, i, '"'), run(s, i, '{')];
    if (q >= quotes) return i + q;
    if (dollars && b >= dollars) i = hole(s, i + b, { close: dollars, lines: true, from });
    else i += Math.max(1, q, b);
  }
  throw new Open(from, 'a raw string is not closed');
}

/** The end of the literal or comment that starts at i, or undefined when none does. */
function literal(s, i) {
  const c = s[i];
  if (c === '/' && s[i + 1] === '/') { const e = s.indexOf('\n', i); return e < 0 ? s.length : e; }
  if (c === '/' && s[i + 1] === '*') {
    const e = s.indexOf('*/', i + 2);
    if (e < 0) throw new Open(i, 'a /* comment is not closed');
    return e + 2;
  }
  if (c === "'") {
    const m = /'(?:\\[^\n][^'\n]*|[^\\'\n]+)'/y;
    m.lastIndex = i;
    if (!m.test(s)) throw new Open(i, 'a character literal is empty or not closed');
    return m.lastIndex;
  }
  if (c !== '"' && c !== '@' && c !== '$') return undefined;
  const p = /[$@]*/y;
  p.lastIndex = i;
  const prefix = p.exec(s)[0];
  const at = i + prefix.length;
  const quotes = run(s, at, '"');
  if (!quotes) return undefined;
  const verbatim = prefix.includes('@');
  if (quotes >= 3 && !verbatim) return raw(s, i, { body: at + quotes, quotes, dollars: prefix.length });
  if (prefix.includes('$')) return interpolated(s, i, at + 1, verbatim);
  for (let k = at + 1; k < s.length; k += 1) {
    if (s[k] === '"' && verbatim && s[k + 1] === '"') k += 1;
    else if (s[k] === '"') return k + 1;
    else if (!verbatim && s[k] === '\n') break;
    else if (!verbatim && s[k] === '\\') { if (s[k + 1] === '\n') break; k += 1; }
  }
  throw new Open(i, `a ${verbatim ? 'verbatim ' : ''}string is not closed`);
}

/** The value of an #if condition, or null when it is not one. */
function condition(text, defined) {
  const tokens = text.replace(/\/\/.*$/, '').match(/\w+|&&|\|\||==|!=|[!()]|\S/g) || [];
  let i = 0;
  const binary = (next, ops) => () => {
    let v = next();
    while (ops[tokens[i]]) { const op = ops[tokens[i]]; i += 1; v = op(v, next()); }
    return v;
  };
  const unary = () => {
    const t = tokens[i];
    i += 1;
    if (t === '!') return !unary();
    if (t === '(') { const v = or(); i += 1; if (tokens[i - 1] !== ')') throw new SyntaxError('no )'); return v; }
    if (!/^\w+$/.test(t || '')) throw new SyntaxError('no symbol');
    return t === 'true' || (t !== 'false' && defined(t));
  };
  const and = binary(binary(unary, { '==': (a, b) => a === b, '!=': (a, b) => a !== b }), { '&&': (a, b) => a && b });
  const or = binary(and, { '||': (a, b) => a || b });
  try { const v = or(); return i === tokens.length ? v : null; } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/** One directive line: st = { stack, own, defined, active, problems }. */
function directive(st, name, rest, line) {
  const { stack } = st;
  const top = stack.at(-1);
  const bad = (what) => { st.problems.push(problem(line, what)); };
  const orphan = (wants) => bad(`#${name} has no #${wants}${top ? `: the #${top.name} of line ${top.line} is still open` : ''}`);
  if (name === 'if') {
    const v = condition(rest, st.defined);
    if (v === null) bad(`#if ${rest.trim()} is not a condition`);
    stack.push({ name, line, outer: st.active, taken: !!v });
    st.active = st.active && !!v;
  } else if (name === 'elif' || name === 'else') {
    if (top?.name !== 'if') { orphan('if'); return; }
    if (top.last) bad(`#${name} comes after the #else of the #if of line ${top.line}`);
    const v = name === 'else' || condition(rest, st.defined);
    if (v === null) bad(`#elif ${rest.trim()} is not a condition`);
    st.active = top.outer && !top.taken && !!v;
    top.taken = top.taken || !!v;
    top.last = name === 'else';
  } else if (name === 'endif' || name === 'endregion') {
    const wants = name === 'endif' ? 'if' : 'region';
    if (top?.name !== wants) { orphan(wants); return; }
    stack.pop();
    if (wants === 'if') st.active = top.outer;
  } else if (name === 'region') stack.push({ name, line });
  else if (!st.active) return;
  else if (name === 'define' || name === 'undef') st.own.set(rest.trim().split(/\s/)[0], name === 'define');
  else if (!/^(?:pragma|error|warning|line|nullable)$/.test(name)) bad(`#${name} is not a directive`);
}

/** From the start of a line of code to the end of the line its last literal ends on: [text without its // comment, next]. */
function codeLine(s, start) {
  const next = /[\n"'/$@]/g;
  for (let k = start; ;) {
    next.lastIndex = k;
    const c = next.exec(s);
    if (!c) return [`${s.slice(start)}\n`, s.length];
    k = c.index;
    if (c[0] === '\n') return [s.slice(start, k + 1), k + 1];
    const end = literal(s, k);
    if (c[0] === '/' && s[k + 1] === '/') return [`${s.slice(start, k)}\n`, end + 1];
    k = end ?? k + 1;
  }
}

/** What one set of symbols compiles: directives and the parts #if leaves out are blank lines. { text, problems }. */
function resolve(s, defined) {
  const own = new Map();
  const st = { stack: [], own, defined: (n) => own.get(n) ?? defined(n), active: true, problems: [] };
  const hash = /[ \t]*#[ \t]*(\w*)([^\n]*)/y;
  const stop = (at, what) => ({ text: '', problems: [...st.problems, problem(lineAt(s, at), what)] });
  let out = '';
  for (let i = 0; i < s.length;) {
    hash.lastIndex = i;
    const d = hash.exec(s);
    if (d) directive(st, d[1], d[2], lineAt(s, i));
    if (d || !st.active) { out += '\n'; i = s.indexOf('\n', i) + 1 || s.length; continue; }
    if (/^(?:<{7} |={7}\n|>{7} )/.test(s.slice(i, i + 8))) return stop(i, 'a merge conflict marker is left in the file');
    try {
      const [text, next] = codeLine(s, i);
      out += text;
      i = next;
    } catch (err) {
      if (!(err instanceof Open)) throw err;
      return stop(err.at, err.message);
    }
  }
  return { text: out, problems: [...st.problems, ...st.stack.map((x) => problem(x.line, `#${x.name} has no #end${x.name}`))] };
}

const BOTH = /^(?:UNITY_\d+(?:_\d+)*(?:_OR_NEWER)?|UNITY_STANDALONE(?:_WIN)?|UNITY_ASSERTIONS|TRACE|NET_STANDARD(?:_2_[01])?)$/;
const EDITOR = /^(?:UNITY_EDITOR(?:_WIN|_64)?|UNITY_INCLUDE_TESTS|DEBUG)$/;
const PLATFORM = /^UNITY_(?:ANDROID|IOS|IPHONE|TVOS|VISIONOS|WEBGL|WSA|PS\d|SWITCH\d?|GAMECORE\w*|SERVER|STANDALONE_(?:OSX|LINUX))$/;

/** The symbol sets worth reading a file with: the editor and a player, alone and with each other symbol it names. */
function symbolSets(s) {
  const asks = s.includes('#') ? [...s.matchAll(/^[ \t]*#[ \t]*(?:el)?if\b([^\n]*)/gm)] : [];
  const named = new Set(asks.flatMap((m) => m[1].replace(/\/\/.*$/, '').match(/[A-Za-z_]\w*/g) || []));
  if (!named.size) return [() => false];
  const more = [...named].filter((n) => !BOTH.test(n) && !EDITOR.test(n) && n !== 'true' && n !== 'false');
  const set = (editor, extra) => (n) => n === extra || (editor && EDITOR.test(n))
    || (BOTH.test(n) && !(PLATFORM.test(extra || '') && n.startsWith('UNITY_STANDALONE')));
  return [true, false].flatMap((editor) => [undefined, ...more].map((extra) => set(editor, extra)));
}

/** The `{` the indentation says is not closed: the first one with a `}` further left than its own line. */
function unclosed(code) {
  const stack = [];
  for (const m of code.matchAll(/^([ \t]*)[^\n]*/gm)) {
    const indent = m[1].length;
    for (const b of m[0].matchAll(/[{}]/g)) {
      const top = b[0] === '}' && stack.pop();
      if (b[0] === '{') stack.push({ at: m.index + b.index, indent });
      else if (top && b.index === indent && indent < top.indent) return top.at;
    }
  }
  return undefined;
}

/** The first bracket that does not match. */
function brackets(code) {
  const [stack, opener] = [[], { ')': '(', ']': '[', '}': '{' }];
  for (const m of code.matchAll(/[()[\]{};]/g)) {
    const c = m[0];
    if (c === ';') {
      const on = stack.at(-1);
      if (!on || on[0] === '{' || /\bfor\s*$/.test(code.slice(Math.max(0, on.index - 40), on.index))) continue;
      return [problem(lineAt(code, m.index), `; comes while the ${on[0]} of line ${lineAt(code, on.index)} is still open`)];
    }
    if (!opener[c]) { stack.push(m); continue; }
    const top = stack.pop();
    if (!top) return [problem(lineAt(code, m.index), `${c} closes nothing`)];
    if (top[0] !== opener[c]) {
      return [problem(lineAt(code, m.index), `${c} comes while the ${top[0]} of line ${lineAt(code, top.index)} is still open`)];
    }
  }
  if (!stack.length) return [];
  const odd = stack.at(-1)[0] === '{' ? unclosed(code) : undefined;
  return [problem(lineAt(code, odd ?? stack.at(-1).index), `${stack.at(-1)[0]} is not closed`)];
}

const TYPE = /(?<![\w@.]|\brecord\s+)(class|struct|interface|enum|namespace)\s+(?!where\b)(@?[A-Za-z_][\w.]*)([^{};]*)([{};]|$)/g;

function bodies(code) {
  return [...code.matchAll(TYPE)].filter((m) => m[4] !== '{' && !(m[1] === 'namespace' && m[4] === ';'))
    .map((m) => problem(lineAt(code, m.index), `${m[1]} ${m[2]} has no body`));
}

/** Words that never go on with an expression, so a statement before them had to end. */
const STARTS = 'return|if|else|for|foreach|while|try|catch|finally|break|continue|goto|public|private|protected|internal|namespace|class';
const ENDS_OPEN = /(?:^|[^\w])(?:is|as|new|out|in|ref|and|or|not|return|throw|await|else|do|case|when|switch|default|var)$/;
const STATEMENT = /^(?:return\b|throw\b|var\s+\w+\s*=(?!=)|(?:break|continue)$)/;
const ASSIGN = /^(?:[\w<>[\]?.]+\s+){0,6}[\w.]+(?:\[[^\]\n]*\])?\s*(?:[-+*/%|&^]|\?\?)?=(?![=>])/;
const CALL = /^(?:await\s+)?\w+(?:\.\w+)+\s*\(/;

/** Statements that end at a `}` or at a word that starts the next one, with no semicolon. */
function semicolons(code) {
  const found = [];
  const next = new RegExp(String.raw`[\w)\]"']([ \t]*\n\s*)(?=(?:${STARTS})\b)`, 'g');
  let from = 0;
  for (const end of code.matchAll(/[;{}]/g)) {
    const piece = code.slice(from, end.index);
    const lead = /^\s*(?:\[[^\]]*\]\s*)*/.exec(piece)[0].length;
    const [start, text] = [from + lead, piece.slice(lead)];
    from = end.index + 1;
    if (end[0] !== '}' && !text.includes('\n')) continue;
    const certain = STATEMENT.test(text.trimEnd());
    if (!certain && !ASSIGN.test(text) && !CALL.test(text)) continue;
    const say = (len) => found.push(problem(lineAt(code, start + len - 1), 'a statement has no ; at its end'));
    const cut = [...text.matchAll(next)].map((n) => text.slice(0, n.index + 1)).find((x) => !ENDS_OPEN.test(x) && !brackets(x).length);
    if (cut) say(cut.length);
    else if (certain && end[0] === '}' && !brackets(text).length) say(text.trimEnd().length);
  }
  return found;
}

function notes(file, texts) {
  const code = texts[0] || '';
  const out = [];
  const PUBLIC = /\bpublic\s+(?:\w+\s+)*?(?:class|struct|interface|enum|record(?:\s+(?:struct|class))?)\s+([A-Za-z_]\w*)/g;
  const types = texts.flatMap((t) => [...t.matchAll(PUBLIC)]);
  const name = path.posix.basename(file).split('.')[0];
  if (types.length && !types.some((m) => m[1] === name)) {
    out.push(problem(lineAt(code, types[0].index), `the public type ${types[0][1]} is not named like its file`));
  }
  if (!/^(?:Assets|Packages)\//.test(file)) return out;
  const newer = [...code.matchAll(/\bnamespace\s+[\w.]+(?=\s*;)|\bglobal\s+using\b|\brecord\s+struct\s+\w+/g)];
  const why = 'needs C# 10: Unity 6 compiles C# 9 unless a csc.rsp raises it';
  return [...out, ...newer.map((m) => problem(lineAt(code, m.index), `${m[0]} ${why}`))];
}

const unique = (list) => [...new Map(list.map((x) => [`${x.line} ${x.what}`, x])).values()].sort((a, b) => a.line - b.line);
/** What the rules here say of one file: { facts, guesses, notes, texts }. A guess counts only when no grammar judged. */
function read(file, source) {
  const s = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const all = symbolSets(s).map((defined) => resolve(s, defined));
  const texts = [...new Set(all.filter((r) => r.text).map((r) => r.text))];
  const codes = texts.map(stripCs);
  return { file, texts, facts: unique([...all.flatMap((r) => r.problems), ...codes.flatMap(bodies)]), notes: unique(notes(file, codes)),
    guesses: unique(codes.flatMap((c) => { const b = brackets(c); return b.length ? b : semicolons(c); })) };
}

function grammarAt(from) {
  try { return createRequire(from ? path.join(path.resolve(from), 'x.js') : SELF).resolve('@vscode/tree-sitter-wasm'); } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
}

/** The first broken place of each file's texts, from the grammar: { found: [{ line, what } | null] } or { why }. */
function grammarSays(main, files) {
  const r = spawnSync(process.execPath, [SELF, '--grammar', main], { input: JSON.stringify(files.map((f) => f.texts)), encoding: 'utf8',
    windowsHide: true, timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) return { why: r.error?.message || String(r.stderr).trim().split('\n').at(-1) || `exit ${r.status}` };
  const found = JSON.parse(r.stdout);
  return found.length === files.length ? { found } : { why: 'its answer does not cover every file' };
}

function firstBroken(node) {
  const inner = node.children.find((c) => c.hasError || c.isMissing);
  if (inner) return firstBroken(inner);
  const what = node.isError ? `this is not C#: ${node.text.trim().split('\n')[0].slice(0, 60)}` : `${node.type} is missing`;
  return problem(node.startPosition.row + 1, what);
}

/** Valid C# this grammar version does not know (`ref *pointer`), as text of the same length that it does. */
const known = (text) => text.replace(/\bref(\s+)\*/g, 'ref$1 ');

/** The grammar's own process: it loads asynchronously, and the lane check is synchronous. */
async function child(main) {
  const { Parser, Language } = createRequire(SELF)(main);
  const wasm = path.dirname(main);
  await Parser.init({ locateFile: () => path.join(wasm, 'tree-sitter.wasm') });
  const parser = new Parser();
  parser.setLanguage(await Language.load(path.join(wasm, 'tree-sitter-c-sharp.wasm')));
  const judge = (text) => {
    const tree = parser.parse(known(text));
    const at = tree.rootNode.hasError ? firstBroken(tree.rootNode) : null;
    tree.delete();
    return at;
  };
  process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(0, 'utf8')).map((texts) => texts.map(judge).find(Boolean) || null)));
}

function sources(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return NOT_SOURCE.test(e.name) ? [] : sources(dir, at);
    return e.isFile() && /\.cs$/i.test(e.name) ? [at] : [];
  });
}

/** The problems the project already had before the lane: as many of one kind in one file as it had then. */
function older(problems, dir, grammar) {
  const files = [...new Set(problems.map((x) => x.file))].filter((f) => fs.existsSync(path.join(dir, f)));
  const was = files.length ? csharpSyntax(dir, { files, grammar, only: true }).problems : [];
  const at = (x) => was.findIndex((w) => w.file === x.file && w.what === x.what);
  return problems.filter((x) => at(x) >= 0 && was.splice(at(x), 1));
}

export function csharpSyntax(projectDir, { files, grammar, before, only = false } = {}) {
  const t0 = Date.now();
  const changed = files && new Set(files.map((f) => f.replace(/\\/g, '/')));
  const all = (only ? [...changed] : sources(projectDir)).map((f) => ({
    ...read(f, fs.readFileSync(path.join(projectDir, f), 'utf8')), mine: !changed || changed.has(f) }));
  const mine = all.filter((f) => f.mine);
  const main = mine.length && grammarAt(grammar);
  const says = main ? grammarSays(main, mine) : {};
  const warnings = says.why ? [{ file: '', line: 0, what: `the C# grammar could not run, the hand checks judged: ${says.why}` }] : [];
  // The grammar decides whether a file is broken; the rules here name the line better when they see it too.
  if (says.found) mine.forEach((f, i) => { if (!says.found[i]) f.guesses = []; else if (!f.guesses.length) f.guesses = [says.found[i]]; });
  const rows = (f, list) => list.map((x) => ({ file: f.file, ...x }));
  const wrong = (f) => rows(f, f.facts.length ? f.facts : f.guesses);
  const found = mine.flatMap(wrong);
  const old = before && found.length ? older(found, before(), grammar) : [];
  const problems = found.filter((x) => !old.includes(x));
  const say = (list, why) => list.map((x) => ({ ...x, what: `${why}: ${x.what}` }));
  warnings.push(...say(old, 'older than this lane'), ...mine.flatMap((f) => rows(f, f.notes)),
    ...say(all.filter((f) => !f.mine).flatMap(wrong), 'in a file this lane does not change'));
  return { ok: !problems.length, problems, warnings, judgedBy: says.found ? 'tree-sitter' : 'hand checks', ms: Date.now() - t0 };
}

if (isMain(import.meta.url) && process.argv[2] === '--grammar') {
  child(process.argv[3]).catch((err) => { process.stderr.write(`${err.message}\n`); process.exitCode = 1; });
}
