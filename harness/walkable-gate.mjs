/**
 * harness/walkable-gate.mjs — the reachability gate: every node of the walk graph (harness/walkable-graph.mjs builds it
 * from the nav file, for an agent of one radius) must be reachable from a spawn. The walk check (harness/walkable.mjs)
 * counts ground no spawn reaches only as a share of the area, a warning over walk.limits.islands and nothing under it,
 * so a cut-off region passed; this gate fails on any. An empty graph or no start node fails closed.
 * world-done.mjs asks it at task done; studio/game.json world.walkableGate: false turns it off.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { buildModel, navPoints } from './walkable-graph.mjs';

const SHOW = 20;

/**
 * Prove that every node of `graph` (a buildModel() graph: n, standable(n), each(n, cb)), or every node of `required`,
 * is reachable from `starts` (node ids). { ok, reachable, total, unreachable: [first 20 ids], unreachableN, pct, why }.
 */
export function checkWalkable({ graph, starts = [], required = null } = {}) {
  const fail = (why) => ({ ok: false, reachable: 0, total: 0, unreachable: [], unreachableN: 0, pct: 0, why });
  if (!graph || !Number.isInteger(graph.n) || typeof graph.each !== 'function') return fail('no walk graph');
  const stand = (k) => Number.isInteger(k) && k >= 0 && k < graph.n && graph.standable(k);
  const nodes = Array.isArray(required) ? [...new Set(required)] : [...Array(graph.n).keys()].filter(stand);
  if (!nodes.length) return fail('the walk graph has no walkable node');
  const from = [...new Set(starts)].filter(stand);
  if (!from.length) return fail('no start node is on the walk graph');
  const seen = new Uint8Array(graph.n);
  const stack = [];
  for (const s of from) { seen[s] = 1; stack.push(s); }
  while (stack.length) {
    graph.each(stack.pop(), (m) => { if (!seen[m]) { seen[m] = 1; stack.push(m); } });
  }
  const lost = nodes.filter((k) => !stand(k) || !seen[k]);
  const reachable = nodes.length - lost.length;
  const pct = Math.floor((reachable / nodes.length) * 10000) / 100;
  const why = lost.length ? `${lost.length} of ${nodes.length} node(s) cannot be reached from a spawn (${pct} % reachable): `
    + `${lost.slice(0, SHOW).join(', ')}${lost.length > SHOW ? ', ...' : ''}` : '';
  return { ok: !lost.length, reachable, total: nodes.length, unreachable: lost.slice(0, SHOW), unreachableN: lost.length, pct, why };
}

/** The gate on a nav file's graph for an agent of `radius`, from its spawns. Throws a plain sentence on a bad nav file. */
export function reachOfNav(nav, radius) {
  const { spawns } = navPoints(nav);
  const graph = buildModel(nav, radius, { capClear: radius });
  const starts = spawns.map((p) => graph.locate(p.pos, 2 * radius));
  return checkWalkable({ graph, starts });
}

/** studio/game.json world.walkableGate: on unless it is false. */
export const walkableGateOn = (root) => readJson(path.join(root, 'studio', 'game.json'), null)?.world?.walkableGate !== false;

/**
 * The gate for the levels a walk ran on: [{ level, navFile, radius }] (a level whose walk errored is skipped: it fails
 * already). { ok, lines, results }.
 */
export function reachGate(root, levels) {
  if (!walkableGateOn(root)) return { ok: true, lines: [], results: [] };
  const results = [];
  for (const l of levels) {
    if (!(l.radius > 0)) continue;
    let r;
    try { r = reachOfNav(JSON.parse(fs.readFileSync(l.navFile, 'utf8')), l.radius); } catch (e) {
      r = { ok: false, why: `the nav file could not be read: ${e.message}`, unreachable: [], pct: 0 };
    }
    results.push({ level: l.level, ...r });
  }
  const lines = results.map((r) => (r.ok ? `reach ${r.level}: 100 % of ${r.total} node(s) reachable`
    : `FAIL: reach ${r.level}: ${r.why} (studio/game.json world.walkableGate: false turns this gate off)`));
  return { ok: results.every((r) => r.ok), lines, results };
}
