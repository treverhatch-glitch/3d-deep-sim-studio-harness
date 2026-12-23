/**
 * harness/pipelines/registry.mjs — the rules studio/pipelines.json is held to (qa/verify-pipeline-consolidation.mjs runs
 * them). One row per domain: one canonical pipeline, and the chain of calls that takes a mandatory gate to it.
 *   R1 every domain once, its canonical file there   R5 the canonical calls each stage it lists
 *   R2 a module is in one row only; retired is gone  R6 no pipeline file or listed module that nothing calls
 *   R3 each symbol of gate.chain calls the next      R7 a shim only forwards
 *   R4 every condition on the way is declared        R8 a domain's judges are called by no new consumer
 * A row with status "open" is not wired yet: its findings are reported, not failed. R9 (a probe that runs the gate) is
 * the verifier's. mutationProof breaks each link in memory and expects R3 and R4 to notice.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DOMAINS } from './run.mjs';
import { callSites, compiler, nodesIn, splitRef } from './graph.mjs';

const list = (v) => (Array.isArray(v) ? v : []);
const LAND = ['unity-train', 'unity-gate', 'engine-rules', 'two-phase-post', 'post-land-schedule', 'after-land', 'heavy'];
/** Where a gate of each kind starts: the first symbol of its chain. */
const STARTS_AT = {
  'task-done': (ref) => ref === 'harness/task.mjs#completeTask',
  'start-gate': (ref) => ref === 'harness/start-gate.mjs#startGate',
  'unity-land': (ref) => LAND.some((m) => ref.startsWith(`harness/${m}.mjs#`)),
  'gates-json': (ref, code) => requiredGate(code, splitRef(ref)) && ref.endsWith('#cli'),
  ci: (ref) => ref === 'scripts/release.mjs#cli',
};

function requiredGate(code, { module }) {
  if (!code.has('studio/gates.json')) return false;
  return list(JSON.parse(code.text('studio/gates.json')).gates).some((g) => g.required && String(g.command).split(/\s+/).includes(module));
}

/** The registry of a file: { registry, problems }. A registry that is not usable is a problem, not a throw. */
export function readRegistry(file) {
  let registry;
  try { registry = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    return { registry: null, problems: [`${path.basename(file)} can't be read: ${err.message}`] };
  }
  const problems = [];
  if (registry?.schema !== 1 || !Array.isArray(registry.domains)) problems.push('it needs "schema": 1 and a list "domains"');
  for (const d of list(registry?.domains)) {
    const bad = (why) => problems.push(`${d?.id || '?'}: ${why}`);
    if (!['open', 'closed'].includes(d?.status)) bad('status is "open" or "closed"');
    if (!String(d?.rationale || '').trim()) bad('it needs a rationale');
    for (const g of gatesOf(d || {})) {
      if (!STARTS_AT[g?.kind]) bad(`unknown gate kind "${g?.kind}"`);
      const refs = list(g?.chain);
      if (refs.length < 2 || refs.some((x) => !/^[\w./-]+#[\w.]+$/.test(x))) bad('a gate chain is a list of "file#symbol", two at least');
      const declared = [...list(g?.guards), ...list(g?.passed)];
      for (const x of declared) if (!String(x?.why || '').trim()) bad(`${x?.text || x?.ref}: a declared condition needs a why`);
    }
    for (const x of [...list(d?.operator), ...list(d?.shared)]) if (!String(x?.why || '').trim()) bad(`${x?.module}: it needs a why`);
  }
  return { registry, problems };
}

const gatesOf = (row) => [row.gate, ...list(row.more)];
export const isOpen = (row) => row.status !== 'closed';

/** How many escape hatches the registry uses: rows not wired, declared conditions, tools no gate runs. */
export function countsOf(registry) {
  const n = (f) => registry.domains.reduce((sum, d) => sum + f(d), 0);
  return { open: n((d) => Number(isOpen(d))), operator: n((d) => list(d.operator).length),
    guards: n((d) => gatesOf(d).reduce((k, g) => k + list(g.guards).length + list(g.passed).length, 0)) };
}

/** Counts above the registry's own baseline. */
export function overBaseline(registry) {
  return Object.entries(countsOf(registry)).filter(([k, v]) => !(v <= registry.baseline?.[k]))
    .map(([k, v]) => `${k}: ${v}, over the baseline of ${registry.baseline?.[k] ?? 'none'}`);
}

// ---------- the registry as a whole ----------

/** R1, without the files. */
export function domainProblems({ domains }) {
  const ids = domains.map((d) => d.id);
  const canon = domains.map((d) => d.canonical);
  return [...DOMAINS.filter((id) => !ids.includes(id)).map((id) => `${id} has no row`),
    ...ids.filter((id) => !DOMAINS.includes(id)).map((id) => `${id} is not a domain`),
    ...ids.filter((id, i) => ids.indexOf(id) !== i).map((id) => `${id} has two rows`),
    ...canon.filter((c, i) => !c || canon.indexOf(c) !== i).map((c) => `canonical ${c || '(none)'} is missing or named twice`)];
}

/** Every module a row claims as its own (shared ones are somebody else's or everybody's). */
function ownModules(row) {
  const shared = new Set(list(row.shared).map((x) => x.module));
  const all = [row.canonical, ...list(row.adapters), ...list(row.stages).map((s) => s.module), ...list(row.merged),
    ...list(row.shims).map((s) => s.path), ...list(row.retired), ...list(row.operator).map((x) => x.module)];
  return [...new Set(all)].filter((m) => m && !shared.has(m));
}

/** R2 across the rows: a module claimed by two domains, or as two things that exclude each other in one. */
export function ownerProblems({ domains, infra }) {
  const out = [];
  const shared = new Set(list(infra).map((x) => x.module)); // a stage every pipeline may end with belongs to none of them
  const owner = new Map();
  for (const d of domains) {
    for (const m of ownModules(d).filter((x) => !shared.has(x))) {
      if (owner.has(m)) out.push(`${m} is in ${owner.get(m)} and in ${d.id}`);
      owner.set(m, d.id);
    }
    const used = new Set([d.canonical, ...list(d.adapters), ...list(d.stages).map((s) => s.module)]);
    const idle = [...list(d.operator).map((x) => x.module), ...list(d.retired), ...list(d.merged), ...list(d.shims).map((s) => s.path)];
    for (const m of idle) if (used.has(m)) out.push(`${d.id}: ${m} is both a stage and an operator tool, shim, merged or retired`);
  }
  return out;
}

/** R6 for the pipelines folder: files no row and no infra entry names. */
export function orphanProblems(registry, graph) {
  const named = new Set([...registry.domains.flatMap(ownModules), ...list(registry.infra).map((x) => x.module)]);
  return [...graph.keys()].filter((f) => f.startsWith('harness/pipelines/') && !named.has(f)).map((f) => `${f} is in no row`);
}

// ---------- one row ----------

const pairsOf = (gate) => gate.chain.slice(1).map((to, i) => ({ from: gate.chain[i], to }));

/** The sites that count for a link: a call, a script, or a hand-over the gate declares under `passed`. */
function linkSites(code, gate, { from, to }) {
  const r = callSites(code, from, to);
  const passed = list(gate.passed).some((p) => p.ref === to);
  return { ...r, sites: r.sites.filter((s) => s.kind === 'call' || s.kind === 'script' || (passed && s.kind === 'passed')) };
}

function chainProblems(code, row) {
  return gatesOf(row).flatMap((gate) => {
    const out = [];
    const [first] = gate.chain;
    if (String(gate.caller).replace(':', '#') !== first) out.push(`the caller ${gate.caller} is not the start of its chain (${first})`);
    if (!STARTS_AT[gate.kind](first, code)) out.push(`${first} is not where a ${gate.kind} gate starts`);
    if (splitRef(gate.chain.at(-1)).module !== row.canonical) out.push(`the chain ends at ${gate.chain.at(-1)}, not in ${row.canonical}`);
    for (const p of pairsOf(gate)) {
      const r = linkSites(code, gate, p);
      if (!r.sites.length) out.push(r.error || `${p.from} does not call ${p.to}`);
    }
    return out;
  });
}

function guardProblems(code, row) {
  return gatesOf(row).flatMap((gate) => {
    const seen = new Set();
    const out = [];
    for (const p of pairsOf(gate)) {
      const declared = new Set(list(gate.guards).filter((g) => g.at === p.from).map((g) => g.text));
      const { sites } = linkSites(code, gate, p);
      if (!sites.length) out.push(`${p.from} -> ${p.to}: no call, so its conditions are not known`);
      for (const s of sites) for (const g of s.guards) seen.add(`${p.from}|${g}`);
      const left = sites.map((s) => ({ line: s.line, open: s.guards.filter((g) => !declared.has(g)) }))
        .sort((a, b) => a.open.length - b.open.length)[0];
      for (const g of left?.open || []) out.push(`${p.from} calls ${p.to} (line ${left.line}) only under an undeclared condition: ${g}`);
    }
    for (const g of list(gate.guards)) if (!seen.has(`${g.at}|${g.text}`)) out.push(`declared condition is not there: ${g.at}: ${g.text}`);
    return out;
  });
}

/** Does `from` import `to`, itself or through the engine doors (harness/engines/) and nothing else? */
function importsAdapter(graph, from, to) {
  const seen = new Set([from]);
  for (const f of seen) for (const d of graph.get(f) || []) {
    if (d === to) return true;
    if (d.startsWith('harness/engines/')) seen.add(d);
  }
  return false;
}

function stageProblems(code, graph, row) {
  const out = [];
  const near = [row.canonical, ...list(row.adapters)];
  const unreached = list(row.adapters).filter((a) => !importsAdapter(graph, row.canonical, a));
  for (const a of unreached) out.push(`${row.canonical} does not import its adapter ${a}`);
  for (const s of list(row.stages)) {
    const to = `${s.module}#${s.symbol}`;
    const from = s.at ? [s.at] : near.filter((f) => code.has(f)).map((f) => `${f}#cli`);
    const sites = from.flatMap((f) => callSites(code, f, to).sites);
    if (!code.has(s.module)) out.push(`stage ${s.id}: ${s.module} does not exist`);
    else if (!sites.some((x) => x.kind !== 'passed')) out.push(`stage ${s.id}: ${to} is not called from ${s.at || near.join(' or ')}`);
  }
  return out;
}

function callerProblems(graph, row) {
  const called = new Set([...graph.values()].flatMap((s) => [...s]));
  const listed = [row.canonical, ...list(row.adapters), ...list(row.stages).map((s) => s.module)];
  return [...new Set(listed)].filter((m) => !called.has(m)).map((m) => `${m} is called by nothing in harness/ or scripts/`);
}

function goneProblems(code, row) {
  const shims = new Set(list(row.shims).map((s) => s.path));
  return [...list(row.retired), ...list(row.merged)].filter((m) => code.has(m) && !shims.has(m))
    .map((m) => `${m} is merged or retired but still there, and is no registered shim`);
}

// ---------- R7: a shim only forwards ----------

const isNotice = (ts, n) => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && /deprecat/i.test(n.getText());

/** A function whose body is one call of something the file does not define itself (after its deprecation notice). */
function delegates(ts, fn, own) {
  let body = fn.body;
  if (ts.isBlock(body)) {
    const rest = body.statements.filter((s) => !isNotice(ts, s));
    if (rest.length !== 1) return false;
    body = rest[0].expression;
  }
  while (body && (ts.isAwaitExpression(body) || ts.isParenthesizedExpression(body))) body = body.expression;
  return Boolean(body) && ts.isCallExpression(body) && !own.has(body.expression.getText());
}

/** What in a shim is more than a forward. */
function shimProblems(code, { path: rel, forwardsTo }) {
  if (!code.has(rel)) return [`shim ${rel} does not exist`];
  const ts = compiler();
  const { sf, own } = code.file(rel);
  const isMain = (n) => ts.isIfStatement(n) && /process\.argv\[1\]|\bisMain\(/.test(n.expression.getText());
  const isFn = (n) => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n);
  const plain = (e) => ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isStringLiteralLike(e)
    || (isFn(e) && delegates(ts, e, own));
  const forward = (n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || isNotice(ts, n) || isMain(n)
    || (isFn(n) && delegates(ts, n, own))
    || (ts.isVariableStatement(n) && n.declarationList.declarations.every((d) => d.initializer && plain(d.initializer)));
  const logic = (n) => (ts.isIfStatement(n) && !isMain(n)) || ts.isIterationStatement(n, false) || ts.isTryStatement(n)
    || ts.isConditionalExpression(n) || ts.isSwitchStatement(n) || ts.isRegularExpressionLiteral(n);
  const at = (n) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const imports = sf.statements.filter((n) => n.moduleSpecifier)
    .map((n) => path.posix.normalize(path.posix.join(path.posix.dirname(rel), n.moduleSpecifier.text)));
  const out = sf.statements.filter((n) => !forward(n)).map((n) => `${at(n)} is more than a forward`);
  for (const n of nodesIn(sf)) if (logic(n)) out.push(`${at(n)} has logic of its own`);
  if (!imports.includes(forwardsTo)) out.push(`${rel} does not import ${forwardsTo}`);
  if (!nodesIn(sf).some((n) => isNotice(ts, n))) out.push(`${rel} prints no deprecation line`);
  return [...new Set(out)];
}

// ---------- R8: who may judge ----------

/** Callers of the row's `judges.symbols` outside its pipeline, beyond the counted list `judges.callers` ({ file: n }). */
function judgeProblems(code, graph, row) {
  if (!row.judges) return [];
  const home = `${path.posix.dirname(row.canonical)}/`;
  const refs = row.judges.symbols.map((s) => ({ ref: s, ...splitRef(s) }));
  const out = [];
  for (const f of graph.keys()) {
    if (f.startsWith(home)) continue;
    const text = code.text(f);
    const n = refs.filter((r) => r.module !== f && text.includes(r.symbol))
      .reduce((sum, r) => sum + callSites(code, `${f}#cli`, r.ref).sites.length, 0);
    const may = row.judges.callers?.[f] || 0;
    if (n > may) out.push(`${f} judges by itself in ${n} place(s), ${may} allowed: it should read the verdict of ${row.canonical}`);
  }
  return out;
}

// ---------- all of it ----------

/** The findings of one row by rule: { R1: [...], ..., R8: [...] }. */
export function rowProblems(code, graph, row) {
  return {
    R1: code.has(row.canonical) ? [] : [`${row.canonical} does not exist`],
    R2: goneProblems(code, row),
    R3: chainProblems(code, row),
    R4: guardProblems(code, row),
    R5: stageProblems(code, graph, row),
    R6: callerProblems(graph, row),
    R7: list(row.shims).flatMap((s) => shimProblems(code, s)),
    R8: judgeProblems(code, graph, row),
  };
}

/** The text with each [start, end] replaced by make(old text); a range inside one already taken is left out. */
function replaced(text, ranges, make) {
  const holds = ([c, d], [a, b]) => c <= a && d >= b;
  const outer = ranges.filter((r, i) => !ranges.some((o, j) => holds(o, r) && (!holds(r, o) || j < i)));
  return outer.sort((x, y) => y[0] - x[0]).reduce((t, [a, b]) => `${t.slice(0, a)}${make(t.slice(a, b))}${t.slice(b)}`, text);
}

/**
 * Fail-before, on the code as it is: for every link of a row's chains, the call taken out must fail R3 and the call put
 * behind an opt-in must fail R4. What the rules did not notice; [] = both noticed for every link.
 */
export function mutationProof(code, row) {
  const out = [];
  for (const gate of gatesOf(row)) {
    for (const p of pairsOf(gate)) {
      const { module } = splitRef(p.from);
      const { sites } = linkSites(code, gate, p);
      if (!sites.length) { out.push(`${p.from} -> ${p.to}: no call to break`); continue; }
      const change = (key, make) => code.patched({ [module]: replaced(code.text(module), sites.map((s) => s[key]), make) });
      const one = { ...row, gate, more: [] };
      const cut = chainProblems(change('ref', () => 'undefined'), one);
      if (!cut.length) out.push(`${p.from} -> ${p.to}: the call was removed and R3 still passed`);
      const wrapped = guardProblems(change('range', (t) => `(cfg.optIn && (${t}))`), one).some((x) => x.includes('cfg.optIn'));
      if (!wrapped) out.push(`${p.from} -> ${p.to}: the call was put behind an opt-in and R4 still passed`);
    }
  }
  return out;
}
