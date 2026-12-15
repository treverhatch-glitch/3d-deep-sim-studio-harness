/**
 * harness/culprit-facts.mjs — W6.d: what harness/culprit.mjs needs from git about a red batch's lanes, read once:
 * { namespaces: { task: [namespace] }, files: { task: [changed path] } }. A namespace is one a source file the lane adds
 * or changes declares (declaredClasses, qualified names less the type). A lane too large to read (over 300 changed
 * paths) is left out of namespaces, so instantCulprit names nobody. on false (engines.<x>.instantCulprit): {}.
 */
import { ownPaths, declaredClasses } from './engine-rules.mjs';
import { git, stdoutOf as out } from './helpers.mjs';

const SOURCE = /\.(cs|gd|py|ts|js|mjs|java|kt|cpp|h|hpp)$/i;

/** lanes: [{ task, head }]; tip: the target's commit. See the header. */
export function culpritFacts({ repo, tip, lanes = [], on = true, max = 300 } = {}) {
  if (!on || !repo || !tip) return {};
  const namespaces = {};
  const files = {};
  for (const l of lanes) {
    const changed = (() => { try { return ownPaths(repo, tip, l.head) || []; } catch { return null; } })();
    if (!changed) continue;
    files[l.task] = changed.slice();
    if (changed.length > max) continue;
    const ns = new Set();
    for (const f of changed.filter((x) => SOURCE.test(x)).slice(0, 120)) {
      const text = out(git(repo, 'show', `${l.head}:${f}`));
      for (const c of declaredClasses(text, f)) { const k = c.lastIndexOf('.'); if (k > 0) ns.add(c.slice(0, k)); }
    }
    namespaces[l.task] = [...ns];
  }
  return { namespaces, files };
}
