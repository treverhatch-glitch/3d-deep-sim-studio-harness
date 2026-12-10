/**
 * harness/dialogue-expr.mjs — the small expression language of a dialogue file's `if` (3.8.0, part b).
 *
 * The harness's own files write `gold >= 10`, `met_guard`, `!x`, `a && b`; Yarn Spinner writes `$gold >= 10 and $x`
 * (word operators and a `$` before each variable name; see dialogue-yarn.mjs for the documentation addresses).
 * Both read into one tree, so the same condition prints the same. Numbers, quoted strings, true and false, brackets,
 * ! - * / % + - < <= > >= == != && || ^ . Anything else (a function call, a stray character) is "not read": parseExpr
 * says { ok: false } and never guesses.
 */

const WORDS = { and: '&&', or: '||', not: '!', xor: '^', eq: '==', is: '==', neq: '!=', gt: '>', lt: '<', gte: '>=', lte: '<=' };
const SYMBOLS = ['&&', '||', '==', '!=', '>=', '<=', '>', '<', '!', '^', '+', '-', '*', '/', '%', '(', ')'];
const LEVELS = [['||'], ['^'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']];

function tokenize(text, yarn) {
  const toks = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i += 1; continue; }
    let m = null;
    if ((m = /^\d+(\.\d+)?/.exec(text.slice(i)))) { toks.push({ t: 'num', v: Number(m[0]) }); i += m[0].length; continue; }
    if (c === '"') {
      const j = text.indexOf('"', i + 1);
      if (j < 0) return null;
      toks.push({ t: 'str', v: text.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if ((m = /^\$?[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i)))) {
      const raw = m[0];
      i += raw.length;
      if (raw[0] !== '$' && raw === 'true') toks.push({ t: 'bool', v: true });
      else if (raw[0] !== '$' && raw === 'false') toks.push({ t: 'bool', v: false });
      else if (yarn && raw[0] !== '$' && WORDS[raw]) toks.push({ t: 'op', v: WORDS[raw] });
      else if (yarn && raw[0] !== '$') return null; // a bare word in Yarn is a function or an enum: not read
      else toks.push({ t: 'var', v: raw.replace(/^\$/, '') });
      continue;
    }
    const sym = SYMBOLS.find((s) => text.startsWith(s, i));
    if (!sym) return null;
    toks.push({ t: 'op', v: sym });
    i += sym.length;
  }
  return toks;
}

/** Parse `text`; { ok, ast, vars: [names read], canon: the one way it prints } or { ok: false, why }. */
export function parseExpr(text, { yarn = false } = {}) {
  const toks = tokenize(String(text).trim(), yarn);
  if (!toks || !toks.length) return { ok: false, why: 'it is empty or has a part this check does not read' };
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
  const bad = (why) => { throw new Error(why); };
  function unary() {
    if (isOp('!') || isOp('-')) { const op = toks[p++].v; return { k: 'un', op, a: unary() }; }
    const t = toks[p++];
    if (!t) return bad('it stops early');
    if (t.t === 'op' && t.v === '(') { const e = level(0); if (!isOp(')')) bad('a bracket is not closed'); p += 1; return e; }
    if (t.t === 'op') return bad(`unexpected "${t.v}"`);
    return { k: t.t, v: t.v };
  }
  function level(n) {
    if (n >= LEVELS.length) return unary();
    let a = level(n + 1);
    while (peek() && peek().t === 'op' && LEVELS[n].includes(peek().v)) {
      const op = toks[p++].v;
      a = { k: 'bin', op, a, b: level(n + 1) };
    }
    return a;
  }
  try {
    const ast = level(0);
    if (p < toks.length) bad(`unexpected "${toks[p].v}"`);
    const vars = [];
    const walk = (n) => { if (n.k === 'var') vars.push(n.v); else { if (n.a) walk(n.a); if (n.b) walk(n.b); } };
    walk(ast);
    return { ok: true, ast, vars: [...new Set(vars)], canon: printExpr(ast, true) };
  } catch (e) { return { ok: false, why: e.message }; }
}

export function printExpr(n, top = false) {
  if (n.k === 'var') return n.v;
  if (n.k === 'str') return JSON.stringify(n.v);
  if (n.k === 'num' || n.k === 'bool') return String(n.v);
  if (n.k === 'un') return `${n.op}${printExpr(n.a)}`;
  const s = `${printExpr(n.a)} ${n.op} ${printExpr(n.b)}`;
  return top ? s : `(${s})`;
}

/** Evaluate with some variables known: { known: true, v } or { known: false }. `env` maps name to value. */
export function evalExpr(n, env = {}) {
  const U = { known: false };
  if (n.k === 'var') return Object.hasOwn(env, n.v) ? { known: true, v: env[n.v] } : U;
  if (n.k !== 'un' && n.k !== 'bin') return { known: true, v: n.v };
  if (n.k === 'un') {
    const a = evalExpr(n.a, env);
    return !a.known ? U : { known: true, v: n.op === '!' ? !a.v : -a.v };
  }
  const a = evalExpr(n.a, env);
  const b = evalExpr(n.b, env);
  const yes = { known: true, v: true };
  const no = { known: true, v: false };
  if (n.op === '&&') return (a.known && !a.v) || (b.known && !b.v) ? no : a.known && b.known ? yes : U;
  if (n.op === '||') return (a.known && a.v) || (b.known && b.v) ? yes : a.known && b.known ? no : U;
  if (!a.known || !b.known) return U;
  const [x, y] = [a.v, b.v];
  const f = { '==': () => x === y, '!=': () => x !== y, '<': () => x < y, '<=': () => x <= y, '>': () => x > y, '>=': () => x >= y,
    '^': () => Boolean(x) !== Boolean(y), '+': () => x + y, '-': () => x - y, '*': () => x * y, '/': () => x / y, '%': () => x % y }[n.op];
  return { known: true, v: f() };
}
