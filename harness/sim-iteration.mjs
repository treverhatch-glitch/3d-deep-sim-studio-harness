/**
 * harness/sim-iteration.mjs — finds a C# sim loop that depends on hash order: foreach over a Dictionary or HashSet, or
 * over its .Keys/.Values. A SortedDictionary, SortedList, SortedSet, List or array has a fixed order and passes, as does
 * a loop that sorts first (.OrderBy, .Order). A name is resolved by the declaration nearest above the loop in its file,
 * then by the other files' declarations; .Keys/.Values of a name nobody declares counts as hash order (unknown is no).
 * A line reader, not a compiler. Used by harness/engines/unity/unity.mjs simPurity.
 */
const HASH = 'Dictionary|IDictionary|IReadOnlyDictionary|ConcurrentDictionary|HashSet|ISet|IReadOnlySet';
const ARGS = '<(?:[^<>;(){}=]|<(?:[^<>;(){}=]|<[^<>;(){}=]*>)*>)*>';
// `Type<...> name` (a field, local, parameter or property) and `var name = new Type<...>` / `= x.ToDictionary(...)`.
const DECLARED = new RegExp(`\\b([A-Za-z_]\\w*)\\s*(${ARGS})?\\s*((?:\\[[\\s,]*\\])*)\\??\\s+([A-Za-z_]\\w*)\\s*`
  + '(?==(?!=)|;|,|\\)|\\{|\\bin\\b)', 'g');
const INFERRED = /\bvar\s+([A-Za-z_]\w*)\s*=\s*([^;]*)/g;
const NOT_TYPES = new Set(['return', 'new', 'in', 'out', 'ref', 'else', 'throw', 'using', 'await', 'yield', 'case', 'goto', 'is', 'as',
  'var', 'params', 'namespace', 'class', 'struct', 'record', 'interface', 'enum', 'get', 'set', 'not', 'and', 'or', 'when', 'where']);
const isHash = (type) => new RegExp(`^(?:${HASH})$`).test(type);

function inferredHash(expr) {
  if (/\.\s*(?:ToDictionary|ToHashSet)\s*(?:<[^()]*>)?\s*\([\s\S]*\)\s*$/.test(expr)) return true;
  const made = expr.match(/^new\s+(?:[A-Za-z_]\w*\s*\.\s*)*([A-Za-z_]\w*)/);
  return Boolean(made) && isHash(made[1]) && !/^new\s[^({]*\[/.test(expr);
}

/** Every declaration in one file's stripped text: [{ name, hash, at }], in text order. */
export function declarations(text) {
  const out = [];
  for (const m of text.matchAll(DECLARED)) {
    if (!NOT_TYPES.has(m[1])) out.push({ name: m[4], hash: Boolean(m[2]) && isHash(m[1]) && !m[3], at: m.index });
  }
  for (const m of text.matchAll(INFERRED)) out.push({ name: m[1], hash: inferredHash(m[2].trim()), at: m.index });
  return out.sort((a, b) => a.at - b.at);
}

/** The foreach heads of a text: [{ at, over }] (over: the text after `in`). */
function loops(text) {
  const out = [];
  for (const m of text.matchAll(/\bforeach\s*\(/g)) {
    let depth = 1; let i = m.index + m[0].length;
    const from = i;
    for (; i < text.length && depth; i += 1) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    const over = text.slice(from, i - 1).match(/\sin\s+([\s\S]+)$/)?.[1];
    if (over) out.push({ at: m.index, over: over.trim() });
  }
  return out;
}

/** true (hash order), false (a fixed order) or null (nobody declares it) for a name used at a place. */
function orderOf(name, at, local, others) {
  const mine = local.filter((d) => d.name === name);
  const near = mine.filter((d) => d.at < at).at(-1) || mine[0];
  if (near) return near.hash;
  return others.has(name) ? others.get(name) : null;
}

function dependsOnHashOrder(loop, local, others) {
  if (/\.\s*Order(?:By|ByDescending|Descending)?\s*(?:<[^()]*>)?\s*\(/.test(loop.over)) return false;
  if (/^new\b/.test(loop.over)) return inferredHash(loop.over);
  const path = loop.over.match(/^(?:[A-Za-z_]\w*\s*[?!]?\s*\.\s*)*[A-Za-z_]\w*/)?.[0];
  if (!path) return /\)\s*\.\s*(?:Keys|Values)\b/.test(loop.over);
  const names = path.split('.').map((s) => s.replace(/[\s?!]/g, ''));
  const next = loop.over.slice(path.length).trim()[0];
  if (next === '[') return false; // one element of it
  if (next === '(') names.pop(); // a call on it: .Where(...), .ToList()
  let view = false;
  while (names.length && /^(?:Keys|Values)$/.test(names.at(-1))) { names.pop(); view = true; }
  if (!names.length) return view || /\)\s*\.\s*(?:Keys|Values)\b/.test(loop.over);
  const hash = orderOf(names.at(-1), loop.at, local, others);
  return hash === null ? view : hash;
}

/** The names the given stripped texts declare: Map name -> true when any of them makes it a hash collection. */
export function declaredNames(texts) {
  const out = new Map();
  for (const t of texts) for (const d of declarations(t)) out.set(d.name, d.hash || out.get(d.name) === true);
  return out;
}

/** The 1-based lines of one stripped text whose foreach depends on hash order. */
export function hashOrderLines(text, others = new Map()) {
  const local = declarations(text);
  return loops(text).filter((l) => dependsOnHashOrder(l, local, others)).map((l) => text.slice(0, l.at).split('\n').length);
}

/**
 * The rule in the shape checkPurity takes: { stripCs, rule }. checkPurity strips one file and then tests its lines in
 * order, so stripping a file sets the lines the rule answers for.
 */
export function hashOrderRule(stripCs, sources = []) {
  const others = declaredNames(sources.map(stripCs));
  let bad = new Set(); let line = 0;
  return {
    stripCs: (src) => { const t = stripCs(src); bad = new Set(hashOrderLines(t, others)); line = 0; return t; },
    rule: { re: { test: () => bad.has(line += 1) }, why: 'Dictionary or HashSet iteration order (sort the keys first)' },
  };
}
