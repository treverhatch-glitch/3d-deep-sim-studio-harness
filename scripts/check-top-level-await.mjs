#!/usr/bin/env node
/**
 * scripts/check-top-level-await.mjs — find the import cycle that ends a command with exit 13 ("unsettled top-level await").
 * The hazard: entry module M awaits at top level a DYNAMIC import of X (`await import('./x.mjs')`, or `await f()` where f,
 * or a function f calls by name (in M or through static imports, MAX_DEPTH calls deep), holds one), and X's STATIC import
 * closure contains M. M is still evaluating, so X can never finish. The fix: wrap the command part in an async function.
 * A function reached through a dynamic import's result (`(await import('./x.mjs')).f()`, `m.f()`, `{ f }`) is followed too.
 * A small scanner skips comments, strings, templates and regexes and records each `await`, `import(...)` and call by name.
 * node scripts/check-top-level-await.mjs [--json] [--all] [--root <dir>]
 * --all: also list (info only) top-level-await modules imported statically; --root <dir>: scan <dir>/harness, scripts
 * Exit 0 clean, 1 when an offender is found.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCK_HEADS, KEYWORDS_BEFORE_REGEX, NOT_METHOD_NAMES, callsOf, guardsOf, isDot, isIdent, unlessAt } from './tla-calls.mjs';

const MAX_DEPTH = 3; // calls followed from a top-level `await f()`: f, what it calls, and so on

/** Scan one module's source. Returns { awaits, imports (static), dynamicImports, calls (callsOf) }. */
export function scanModule(srcRaw) {
  const src = String(srcRaw).replace(/\r\n?/g, '\n');
  const awaits = []; const imports = [];
  const braces = []; // { k: 'fn' | 'blk' | 'tpl', name }
  const parens = []; // { k: 'fn' | 'blk', name } : what a `{` after the matching `)` opens
  const dynamicImports = []; // { spec, line, awaited, fn } : fn is the outermost function holding it, or null
  let awaitInStmt = false; // a top-level await was seen earlier in this top-level statement
  let declName = null; // `const NAME =` just seen: names an arrow function that follows
  const hist = []; // every significant token { t, line, fn, text }, newest last (fn: see dynamicImports; text: a string's)
  let line = 1; let strLine = 1; let i = 0;
  let closeClass = { k: 'blk' };
  let pendingClass = null; // paren depth at which a class body is expected
  const n = src.length;
  const inFn = () => { const o = braces.find((b) => b.k === 'fn'); return o ? o.name || '' : null; };
  const push = (t, text) => { hist.push({ t, line, fn: inFn(), text }); };
  const last = (k = 1) => hist[hist.length - k]?.t;
  const addString = (text) => {
    const p = last();
    if (p === 'from' || p === 'import') imports.push(text);
    else if (p === '(' && last(2) === 'import') dynamicImports.push({ spec: text, line: strLine, awaited: inFn() === null && awaitInStmt, fn: inFn(), at: hist.length });
  };
  const readString = (q) => {
    let s = '';
    i++;
    while (i < n && src[i] !== q && src[i] !== '\n') {
      if (src[i] === '\\') { if (src[i + 1] === '\n') line++; s += src[i + 1] ?? ''; i += 2; continue; }
      s += src[i++];
    }
    if (src[i] === q) i++;
    return s;
  };
  // Reads template text from i (just after a backtick or a closing `}` of a substitution) up to the closing backtick
  // or the next `${` (which pushes a 'tpl' brace and hands control back to the main loop).
  const readTemplate = () => {
    while (i < n) {
      const c = src[i];
      if (c === '\\') { if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (c === '`') { i++; push('`str'); return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; braces.push({ k: 'tpl' }); push('${'); return; }
      if (c === '\n') line++;
      i++;
    }
  };
  const regexAllowed = () => {
    const p = last();
    if (p === undefined) return true;
    if (p === ')' || p === ']' || p === '`str' || p === 'str' || p === 'num') return false;
    return !isIdent(p[0]) || KEYWORDS_BEFORE_REGEX.has(p);
  };
  const readRegex = () => {
    i++;
    let inClass = false;
    while (i < n && src[i] !== '\n') {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '[') inClass = true; else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { i++; break; }
      i++;
    }
    while (i < n && isIdent(src[i])) i++; // flags
    push('re');
  };
  if (src.startsWith('#!')) while (i < n && src[i] !== '\n') i++;
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    if (c === '"' || c === "'") { strLine = line; const s = readString(c); addString(s); push('str', s); continue; }
    if (c === '`') { i++; readTemplate(); continue; }
    if (c === '/' && regexAllowed()) { readRegex(); continue; }
    if (isIdent(c)) {
      let j = i; while (j < n && isIdent(src[j])) j++;
      const w = src.slice(i, j);
      if (w === 'await' && !isDot(last()) && inFn() === null) { awaits.push({ line, forAwait: last() === 'for' }); awaitInStmt = true; }
      if (w === 'class') pendingClass = parens.length;
      const num = /^[0-9]/.test(w);
      if (!num && last() === '=' && last(2) && isIdent(last(2)[0]) && ['const', 'let', 'var'].includes(last(3))) declName = last(2);
      push(num ? 'num' : w);
      i = j; continue;
    }
    if (c === '=' && src[i + 1] === '>') { i += 2; push('=>'); continue; }
    if (c === '?' && src[i + 1] === '.' && !/[0-9]/.test(src[i + 2] || '')) { i += 2; push('?.'); continue; }
    if (c === '(') {
      const p = last(); const p2 = last(2);
      let cls = 'blk'; let name = null;
      if (BLOCK_HEADS.has(p) || (p === 'await' && p2 === 'for')) cls = 'blk';
      else if (p === 'function' || p2 === 'function' || (p === '*' && p2 === 'function')) { cls = 'fn'; if (p !== 'function' && p !== '*' && p && isIdent(p[0])) name = p; }
      else if (p && ((isIdent(p[0]) && !NOT_METHOD_NAMES.has(p)) || p === ']' || p === 'str')) { cls = 'fn'; if (isIdent(p[0])) name = p; }
      else if (p === 'async' || p === '=') name = declName; // an arrow: `const NAME = async (...) =>`
      parens.push({ k: cls, name }); push('('); i++; continue;
    }
    if (c === ')') { closeClass = parens.pop() || { k: 'blk' }; push(')'); i++; continue; }
    if (c === '{') {
      let cls = { k: 'blk' };
      if (pendingClass !== null && pendingClass === parens.length) { cls = { k: 'fn', name: '' }; pendingClass = null; }
      else if (last() === '=>') cls = { k: 'fn', name: closeClass.k === 'fn' || closeClass.name ? closeClass.name : declName };
      else if (last() === ')') cls = closeClass.k === 'fn' ? { k: 'fn', name: closeClass.name } : { k: 'blk' };
      if (cls.k === 'fn' && !cls.name && last() === '=>' && last(2) !== ')') cls.name = declName; // `const f = x => {`
      braces.push(cls); push('{'); i++; continue;
    }
    if (c === '}') {
      const top = braces.pop();
      i++;
      if (top && top.k === 'tpl') { push('}'); readTemplate(); continue; }
      if (braces.length === 0) { awaitInStmt = false; declName = null; }
      push('}'); continue;
    }
    if (c === ';' && braces.length === 0) { awaitInStmt = false; declName = null; }
    i++; push(c);
  }
  const guards = guardsOf(hist);
  for (const d of dynamicImports) d.or = unlessAt(hist, guards, d.at);
  return { awaits, imports, dynamicImports, calls: callsOf(hist, guards) };
}

function listModules(root) {
  const out = [];
  for (const d of ['harness', 'scripts']) {
    const names = fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d), { recursive: true }) : [];
    for (const f of names.map((x) => String(x).replace(/\\/g, '/')).sort()) if (f.endsWith('.mjs')) out.push(`${d}/${f}`);
  }
  return out;
}

const IMPORT_LIST = /import\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g;
const IMPORT_ALL = /import\s*\*\s*as\s+([\w$]+)\s+from\s*['"](\.[^'"]+)['"]/g;
const EXPORT_ALL = /export\s*\*\s*from\s*['"](\.[^'"]+)['"]/g;
const EXPORT_LIST = /export\s*\{([^}]*)\}(?:\s*from\s*['"](\.[^'"]+)['"])?/g;
/** The names a list of `a as b` gives: Map(b -> { mod, name: a }). */
function listedNames(src, list, own, at) {
  const names = new Map();
  for (const m of src.matchAll(list)) {
    const mod = m[2] ? at(m[2]) : own;
    for (const part of mod ? m[1].split(',') : []) {
      const [name, as] = part.trim().split(/\s+as\s+/);
      if (name) names.set(as || name, { mod, name });
    }
  }
  return names;
}

/** Where the function that module mod exports as `name` is written, through re-exports: { mod, name }, or null. */
function exported(outs, fns, mod, name, seen = new Set()) {
  if (!mod || seen.has(`${mod}:${name}`)) return null;
  seen.add(`${mod}:${name}`);
  const to = outs.get(mod).names.get(name); const moved = to && exported(outs, fns, to.mod, to.name, seen);
  if (moved || fns.get(mod).has(name)) return moved || { mod, name };
  for (const s of outs.get(mod).stars) { const hit = exported(outs, fns, s, name, seen); if (hit) return hit; }
  return null;
}

// The names a call past a dynamic import gives a value (null before one): what the called function guards with one of them
// (unlessAt) does not run. A one-word value (`{ x }`, `x: null`) counts only when it is `true` or the caller was given it.
const given = (c, had) => (c.spec || had ? new Set(c.keys.filter((k) => !k.from || had?.has(k.from)).map((k) => k.name)) : null);
const skipped = (use, names) => use.or.some((n) => names?.has(n));

export function checkTopLevelAwait(root) {
  const files = listModules(root); const set = new Set(files);
  const info = new Map();
  const staticOut = new Map(files.map((f) => [f, []])); // f -> modules f imports statically
  const importedBy = new Map(files.map((f) => [f, []]));
  const resolve = (f, spec) => {
    if (!spec.startsWith('.')) return null;
    const t = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
    return set.has(t) ? t : null;
  };
  const bind = new Map(); // module -> Map(local name -> { mod, name } | { mod, ns: true }), from its static imports
  const fns = new Map(); // module -> Map(function name -> { calls, imports })
  const outs = new Map(); // module -> { names: Map(exported name -> { mod, name }), stars: [module] }
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n?/g, '\n');
    const at = (spec) => resolve(f, spec);
    const r = scanModule(src);
    info.set(f, { ...r, runnable: /process\.argv\[1\]/.test(src) });
    for (const t of new Set(r.imports.map(at))) if (t && t !== f) { staticOut.get(f).push(t); importedBy.get(t).push(f); }
    bind.set(f, listedNames(src, IMPORT_LIST, null, at));
    for (const m of src.matchAll(IMPORT_ALL)) if (at(m[2])) bind.get(f).set(m[1], { mod: at(m[2]), ns: true });
    const names = listedNames(src, EXPORT_LIST, f, at); // `import { a } from y; export { a }` counts as y's
    for (const [k, v] of names) if (v.mod === f && bind.get(f).get(v.name)?.name) names.set(k, bind.get(f).get(v.name));
    outs.set(f, { names, stars: [...src.matchAll(EXPORT_ALL)].map((m) => at(m[1])).filter(Boolean) });
    const fm = new Map();
    const of = (name) => { if (!fm.has(name)) fm.set(name, { calls: [], imports: [] }); return fm.get(name); };
    for (const c of r.calls) if (c.fn) of(c.fn).calls.push(c);
    for (const d of r.dynamicImports) if (d.fn) of(d.fn).imports.push(d);
    fns.set(f, fm);
  }
  // The shortest static chain from `from` to `target`, as a list of modules, or null.
  const chain = (from, target) => {
    const ways = [[from]]; const seen = new Set([from]);
    for (const way of ways) {
      if (way.at(-1) === target) return way;
      for (const nx of staticOut.get(way.at(-1))) if (!seen.has(nx)) { seen.add(nx); ways.push([...way, nx]); }
    }
    return null;
  };
  // Where `name(` or `ns.name(` called in module mod leads: a function of mod, or one it imports. { mod, name } or null.
  const target = (mod, { name, ns = null, spec = null }) => {
    if (spec) return exported(outs, fns, resolve(mod, spec), name);
    const bd = bind.get(mod).get(ns || name);
    if (ns) return bd?.ns ? exported(outs, fns, bd.mod, name) : null;
    return bd && !bd.ns ? exported(outs, fns, bd.mod, bd.name) : fns.get(mod).has(name) ? { mod, name } : null;
  };
  // From an awaited call in m: the dynamic imports of the function and of what it calls, MAX_DEPTH calls deep. [{ x, via }]
  const reach = (m, call) => {
    const found = []; const seen = new Set();
    const first = target(m, call);
    let level = first ? [{ ...first, via: [call.name], given: given(call, null) }] : [];
    for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
      const next = [];
      for (const it of level) {
        const key = `${it.mod}:${it.name}:${it.given ? [...it.given] : '-'}`;
        const fn = fns.get(it.mod)?.get(it.name);
        if (seen.has(key) || !fn) continue;
        seen.add(key);
        for (const d of fn.imports) if (!skipped(d, it.given)) found.push({ x: resolve(it.mod, d.spec), via: it.via });
        for (const c of fn.calls) {
          const to = skipped(c, it.given) ? null : target(it.mod, c);
          if (to) next.push({ ...to, via: [...it.via, c.name], given: given(c, it.given) });
        }
      }
      level = next;
    }
    return found;
  };
  const offenders = []; const informational = []; let both = 0;
  for (const m of files) {
    const { awaits, dynamicImports, calls, runnable } = info.get(m);
    if (importedBy.get(m).length && runnable) both++;
    if (awaits.length && importedBy.get(m).length) informational.push({ file: m, line: awaits[0].line, importedBy: importedBy.get(m).slice().sort()[0] });
    const hazards = []; // { x, line, via }
    for (const d of dynamicImports) if (d.awaited) hazards.push({ x: resolve(m, d.spec), line: d.line, via: [] });
    for (const c of calls) if (c.fn === null && c.awaited) for (const h of reach(m, c)) hazards.push({ x: h.x, line: c.line, via: h.via });
    const seen = new Set();
    for (const h of hazards) {
      const key = `${h.x}:${h.line}`; if (!h.x || seen.has(key)) continue; seen.add(key);
      const ch = chain(h.x, m);
      if (ch) offenders.push({ file: m, line: h.line, imports: h.x, chain: ch, via: h.via });
    }
  }
  return { checked: files.length, both, offenders, informational };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const ri = args.indexOf('--root');
  const root = ri >= 0 ? path.resolve(args[ri + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const res = checkTopLevelAwait(root); const all = args.includes('--all');
  if (args.includes('--json')) {
    console.log(JSON.stringify({ ok: res.offenders.length === 0, ...res, informational: all ? res.informational : undefined }, null, 2));
  } else {
    const base = (f) => path.posix.basename(f, '.mjs');
    for (const o of res.offenders) console.log(`${o.file}:${o.line} awaits import('./${path.posix.basename(o.imports)}') at top level, and ${path.posix.basename(o.imports)} reaches ${path.posix.basename(o.file)} through static imports (${o.chain.map(base).join(' \u2192 ')}): run as a command this exits 13${o.via.length ? ` (the await goes through ${o.via.join(' \u2192 ')})` : ''}`);
    if (all) for (const o of res.informational) console.log(`${o.file}:${o.line} top-level await in a module that ${o.importedBy} imports (latent; informational)`);
    if (res.offenders.length === 0) console.log(`PASS — ${res.checked} modules checked, ${res.both} both imported and runnable`);
    else console.log(`FAIL — ${res.offenders.length} import cycle(s) through a top-level await; wrap the command-line part in an async function (see docs/RELEASE.md)`);
  }
  process.exitCode = res.offenders.length ? 1 : 0; // not process.exit: a piped --json must flush
}
