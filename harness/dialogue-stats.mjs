/**
 * harness/dialogue-stats.mjs — the numbers and the drawing of one dialogue graph (3.8.0, part b): `stats` and `dot`.
 */
import { trapNodes } from './dialogue-check.mjs';

const PATH_BUDGET = 200000;
const spoken = (n) => n.lines.filter((l) => l.kind === 'line').length;

function reachableFrom(g, from) {
  const seen = new Set();
  const todo = g.nodes.has(from) ? [from] : [];
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.nodes.get(id).edges) if (g.nodes.has(e.to)) todo.push(e.to);
  }
  return seen;
}

/** Fewest spoken lines from the start to an end (null when none): a relaxation over the nodes. */
function shortest(g, ends) {
  const dist = new Map([[g.start, spoken(g.nodes.get(g.start))]]);
  for (let round = 0; round < g.nodes.size; round++) {
    let moved = false;
    for (const [id, d] of [...dist]) {
      for (const e of g.nodes.get(id).edges) {
        const t = g.nodes.get(e.to);
        if (t && d + spoken(t) < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, d + spoken(t)); moved = true; }
      }
    }
    if (!moved) break;
  }
  const hit = ends.filter((id) => dist.has(id)).map((id) => dist.get(id));
  return hit.length ? Math.min(...hit) : null;
}

/** Most spoken lines on a path that never visits a node twice, with a step budget (capped = "at least"). */
function longest(g, ends) {
  const endSet = new Set(ends);
  let best = null;
  let steps = 0;
  const walk = (id, seen, sum) => {
    if (steps++ > PATH_BUDGET) return;
    const n = g.nodes.get(id);
    const here = sum + spoken(n);
    if (endSet.has(id) && (best === null || here > best)) best = here;
    seen.add(id);
    for (const e of n.edges) if (g.nodes.has(e.to) && !seen.has(e.to)) walk(e.to, seen, here);
    seen.delete(id);
  };
  if (g.nodes.has(g.start)) walk(g.start, new Set(), 0);
  return { best, capped: steps > PATH_BUDGET };
}

export function dialogueStats(g) {
  const seen = reachableFrom(g, g.start);
  const speakers = {};
  let lines = 0;
  let words = 0;
  for (const n of g.nodes.values()) {
    for (const l of n.lines) {
      lines += 1;
      words += String(l.text || '').split(/\s+/).filter(Boolean).length;
      if (l.kind === 'line' && l.speaker) speakers[l.speaker] = (speakers[l.speaker] || 0) + 1;
    }
  }
  const ends = [...g.nodes.values()].filter((n) => n.end).map((n) => n.id);
  const reachableEnds = ends.filter((id) => seen.has(id));
  const lg = g.nodes.has(g.start) ? longest(g, reachableEnds) : { best: null, capped: false };
  return { nodes: g.nodes.size, lines, words, speakers: Object.fromEntries(Object.entries(speakers).sort()),
    endings: ends.map((id) => ({ id, reachable: seen.has(id) })), shortest: g.nodes.has(g.start) ? shortest(g, reachableEnds) : null,
    longest: lg.best, longestCapped: lg.capped, vars: g.vars.size };
}

const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** The graph in DOT: unreachable nodes gray, trap nodes red, ends double-lined, the start bold, missing targets dashed. */
export function dialogueDot(g) {
  const seen = reachableFrom(g, g.start);
  const traps = new Set(trapNodes(g));
  const out = [`digraph "${q(g.id)}" {`, '  rankdir=LR;', '  node [shape=box];'];
  const missing = new Set();
  for (const n of g.nodes.values()) {
    const attrs = [`label="${q(n.id)}\\n${spoken(n)} line(s)"`];
    if (n.id === g.start) attrs.push('style=bold');
    if (n.end) attrs.push('peripheries=2');
    if (!seen.has(n.id)) attrs.push('color=gray', 'fontcolor=gray');
    if (traps.has(n.id)) attrs.push('color=red', 'fontcolor=red');
    out.push(`  "${q(n.id)}" [${attrs.join(', ')}];`);
  }
  for (const n of g.nodes.values()) {
    for (const e of n.edges) {
      if (!g.nodes.has(e.to) && !missing.has(e.to)) {
        missing.add(e.to);
        out.push(`  "${q(e.to)}" [label="${q(e.to)} (missing)", style=dashed];`);
      }
      out.push(`  "${q(n.id)}" -> "${q(e.to)}"${e.cond ? ` [label="${q(e.cond)}"]` : ''};`);
    }
  }
  out.push('}');
  return out.join('\n');
}
