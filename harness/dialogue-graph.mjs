/**
 * harness/dialogue-graph.mjs — the one in-memory graph both dialogue formats read into (3.8.0, part b).
 *
 * graph = { id, kind: 'json'|'yarn', files, entries: [ids], start, cast: Set|null, vars: Map, nodes: Map }
 * node  = { id, file, line, speaker, lines: [{ kind: 'line'|'choice', speaker, text, key, voice, line }],
 *           edges: [{ to, cond, ast, line, external }], end, reads: Set, sets: Set }
 * vars  : name -> { hasDefault, def, reads, sets }
 */
import { parseExpr, printExpr } from './dialogue-expr.mjs';

export const finding = (level, check, file, node, line, msg) => ({ level, check, file, node: node || null, line: line || null, msg });

export function newGraph(kind, id, file) {
  return { id, kind, files: [file], entries: [], start: null, cast: null, vars: new Map(), nodes: new Map() };
}

export function newNode(id, file, line) {
  return { id, file, line, speaker: null, lines: [], edges: [], end: false, maxChoices: 0, reads: new Set(), sets: new Set() };
}

function varOf(g, name) {
  if (!g.vars.has(name)) g.vars.set(name, { hasDefault: false, def: undefined, reads: 0, sets: 0 });
  return g.vars.get(name);
}

export function declareVar(g, name, def) { const v = varOf(g, name); v.hasDefault = true; v.def = def; }
export function readVar(g, node, name) { varOf(g, name).reads += 1; node.reads.add(name); }
export function setVar(g, node, name) { varOf(g, name).sets += 1; node.sets.add(name); }

/** Add an edge once (same target and condition twice is one edge). */
export function addEdge(node, to, ast, line) {
  const cond = ast ? printExpr(ast, true) : null;
  if (node.edges.some((e) => e.to === to && e.cond === cond)) return;
  node.edges.push({ to, cond, ast: ast || null, line });
}

/** Read a condition for a node: reads its variables. { ast } or { bad: why } (nothing is guessed). */
export function readCond(g, node, text, yarn) {
  const p = parseExpr(text, { yarn });
  if (!p.ok) return { bad: p.why };
  for (const v of p.vars) readVar(g, node, v);
  return { ast: p.ast };
}

/** The graph as plain, sorted data: what two readings of one story must agree on. */
export function graphShape(g) {
  const edges = [];
  for (const n of g.nodes.values()) for (const e of n.edges) edges.push(`${n.id}->${e.to}${e.cond ? `[${e.cond}]` : ''}`);
  const def = (v) => (v.hasDefault ? `=${JSON.stringify(v.def)}` : '');
  const vars = [...g.vars].map(([k, v]) => `${k}${def(v)}${v.reads ? ' r' : ''}${v.sets ? ' s' : ''}`);
  return { nodes: [...g.nodes.keys()].sort(), edges: edges.sort(), vars: vars.sort() };
}
