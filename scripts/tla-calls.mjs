/**
 * scripts/tla-calls.mjs — the calls of a module as scripts/check-top-level-await.mjs follows them: which function each one
 * leads to, also through a dynamic import's result, and what keeps it from running. Works on that scanner's tokens,
 * [{ t, line, fn, text }]: t the word or sign, fn the outermost function holding it (null at top level), text a string's.
 */
export const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw',
  'case', 'do', 'else', 'yield', 'await']);
export const BLOCK_HEADS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
export const NOT_METHOD_NAMES = new Set([...BLOCK_HEADS, ...KEYWORDS_BEFORE_REGEX]);
export const isIdent = (c) => /[A-Za-z0-9_$\u0080-￿]/.test(c);
const isName = (t) => Boolean(t) && isIdent(t[0]) && !/^[0-9]/.test(t) && !NOT_METHOD_NAMES.has(t);
const OPENS = new Set(['(', '[', '{', '${']);
const CLOSES = new Set([')', ']', '}']);
export const isDot = (t) => t === '.' || t === '?.';
/** The index of the token that closes the bracket at `open`. */
function closing(toks, open) {
  for (let i = open, depth = 0; i < toks.length; i++) {
    if (OPENS.has(toks[i].t)) depth++;
    else if (CLOSES.has(toks[i].t) && --depth === 0) return i;
  }
  return toks.length;
}

/** The names bound by what ends at token `end`: a name (the whole value), or a pattern's `{ name: local }` list. */
function namesAt(toks, end) {
  if (toks[end]?.t !== '}') return [{ local: toks[end]?.t, name: null }];
  const out = [];
  for (let i = end - 1; i > 0 && toks[i + 1].t !== '{'; i--) {
    const local = toks[toks[i + 1].t === ':' ? i + 2 : i].t;
    if (isName(toks[i].t) && ['{', ','].includes(toks[i - 1].t)) out.push({ name: toks[i].t, local });
  }
  return out;
}

// binds: what a dynamic import's result is bound to, by local name: [{ at, until, fn, spec, name, awaited }]; name null: the
// whole module; spec null: a later declaration takes the name over. calls: the functions called on the result itself.
function dynamicBindings(toks) {
  const t = (i) => toks[i]?.t;
  const binds = new Map(); const calls = [];
  const bind = (at, b) => binds.set(b.local, [...(binds.get(b.local) || []), { at, until: Infinity, fn: toks[at].fn, name: null, ...b }]);
  for (let i = 0; i < toks.length; i++) {
    if (t(i) === '=' && ['const', 'let', 'var'].includes(t(i - 2))) bind(i, { local: t(i - 1), spec: null });
    if (t(i) !== 'import' || t(i + 1) !== '(' || t(i + 2) !== 'str') continue;
    const { text: spec, line, fn } = toks[i + 2];
    const waits = t(i - 1) === 'await';
    let a = waits ? i - 2 : i - 1; let z = closing(toks, i + 1) + 1; // the tokens around the import, then around its parentheses
    const bare = z;
    while (t(a) === '(' && t(z) === ')' && !isName(t(a - 1))) { a--; z++; }
    const name = z > bare && isDot(t(z)) && isName(t(z + 1)) ? t(z + 1) : null;
    const open = t(z + 2) === '?.' ? z + 3 : z + 2;
    if (name && t(open) === '(') { calls.push({ fn, line, name, spec, awaited: t(a) === 'await', at: open }); continue; }
    if (isDot(t(bare)) && t(bare + 1) === 'then') { // `.then((m) => m.f())`, `.then(({ f }) => f())`
      const until = closing(toks, bare + 2);
      let arrow = bare;
      while (arrow < until && t(arrow) !== '=>') arrow++;
      const param = arrow - (t(arrow - 1) === ')' ? 2 : 1);
      if (arrow < until) for (const n of namesAt(toks, param)) bind(arrow, { ...n, spec, until, awaited: waits });
    } else if (t(a) === '=') for (const n of namesAt(toks, a - 1)) bind(i, { ...n, spec, name: n.name || name });
  }
  return { binds, calls };
}

/**
 * Every call by name: [{ fn, line, name, ns, spec, awaited, keys, or }]. ns: called as `ns.name(`; spec: name is a function
 * of that dynamically imported module (called on the import, on a name bound to it, or by a name taken from it). keys: the
 * names an object literal in its arguments gives with a sure value,
 * [{ name, from }] (from: the word that is the value); or: see unlessAt.
 */
export function callsOf(toks, guards) {
  const { binds, calls } = dynamicBindings(toks);
  for (let i = 1; i < toks.length - 1; i++) {
    const { t, fn, line } = toks[i];
    if (toks[i + 1].t !== '(' || !isName(t) || t === 'function' || toks[i - 1].t === 'function') continue;
    const ns = isDot(toks[i - 1].t) ? toks[i - 2]?.t : null;
    const awaited = toks[i - (ns ? 3 : 1)]?.t === 'await';
    // The nearest one before the call in its own function, else the top level's (a function may run after any of those).
    const known = ns && isDot(toks[i - 3]?.t) ? [] : binds.get(ns || t) || [];
    const near = known.filter((b) => b.fn === fn && b.at < i && i < b.until).pop();
    const from = near || (fn === null ? null : known.filter((b) => b.fn === null && b.spec).pop());
    const call = { fn, line, name: t, ns, awaited: awaited || Boolean(from?.awaited), at: i + 1 };
    calls.push(from?.spec && Boolean(from.name) === !ns ? { ...call, name: from.name || t, spec: from.spec } : call);
  }
  const keys = keysByCall(toks);
  return calls.map(({ at, ...c }) => ({ ...c, keys: keys.get(at) || [], or: unlessAt(toks, guards, at) }));
}

/** The names given in an object literal that is an argument, by the index of the call's `(`: Map(index -> keys). */
function keysByCall(toks) {
  const out = new Map(); const open = []; const t = (i) => toks[i]?.t;
  for (let i = 0; i < toks.length; i++) {
    if (OPENS.has(t(i))) open.push(i);
    else if (CLOSES.has(t(i))) open.pop();
    else if (['{', ','].includes(t(i - 1)) && [':', ',', '}'].includes(t(i + 1)) && isName(t(i)) && t(open.at(-1)) === '{') {
      const v = t(i + 1) === ':' ? i + 2 : i;
      const from = isDot(t(v + 1)) && ['filter', 'map'].includes(t(v + 2)) ? v + 3 : v;
      const whole = from > v || t(v) === '{' || t(v) === '['; // `{...}`, `[...]`, `x.filter(...)`
      const end = whole ? closing(toks, from) : v;
      if (![',', '}'].includes(t(end + 1))) continue; // any other expression may give nothing
      out.set(open.at(-2), [...(out.get(open.at(-2)) || []), { name: t(i), from: whole || t(v) === 'true' ? null : t(v) }]);
    }
  }
  return out;
}

/** The blocks of `if (!opts.x)` and `if (!opts.x && ...)`: [{ from, to, name: 'x' }]. */
export function guardsOf(toks) {
  const out = []; const t = (i) => toks[i]?.t;
  for (let i = 0; i < toks.length; i++) {
    if (t(i) !== 'if' || t(i + 1) !== '(' || t(i + 2) !== '!') continue;
    let k = i + 3;
    while (isName(t(k)) && isDot(t(k + 1))) k += 2;
    const body = closing(toks, i + 1) + 1;
    if (isName(t(k)) && t(body) === '{' && [')', '&'].includes(t(k + 1))) out.push({ from: k, to: closing(toks, body), name: t(k) });
  }
  return out;
}

/** The names that, when given a value, keep the token at `at` from running: its guards', and x of `x || (await import(...))`. */
export function unlessAt(toks, guards, at) {
  const out = guards.filter((g) => g.from < at && at < g.to).map((g) => g.name);
  let i = at - 1;
  while (['import', 'await', '('].includes(toks[i]?.t)) i--;
  if (i < at - 1 && ['|', '?'].includes(toks[i]?.t) && toks[i - 1]?.t === toks[i].t) out.push(toks[i - 2]?.t);
  return out;
}
