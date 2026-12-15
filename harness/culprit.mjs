/**
 * harness/culprit.mjs — W6.d: the one lane of a red batch that every failing test is tied to, decided at once (pure:
 * no git, no file, no clock, so harness/engine-steps.mjs may import it).
 *   instantCulprit  { lane, why, proof: 'file' | 'namespace' } or null (the existing steps decide)
 *   testNamespace   a test's namespace: its full name less class and method
 * A test is tied to a lane by file (owners: the lane changed the test's own file or the file its class lives in) or by
 * namespace (the test's namespace is one the lane's changed files declare, or lies inside or around one). Exactly one
 * lane tied to every failing test, and no other lane tied to any of them, names that lane. The caller reads the
 * kill-switch (engines.<x>.instantCulprit) and the flaky list; this module reads no config.
 */

/** A test's namespace: the full name less parameters, class and method ('' with fewer than three parts). */
export function testNamespace(test) {
  const parts = String(test ?? '').replace(/\(.*$/s, '').replace(/\+/g, '.').split('.').map((x) => x.trim()).filter(Boolean);
  return parts.length >= 3 ? parts.slice(0, -2).join('.') : '';
}

/** Is namespace `n` the test namespace `t`, around it or inside it (whole dotted parts only)? */
const nsTies = (n, t) => Boolean(n && t) && (n === t || t.startsWith(`${n}.`) || n.startsWith(`${t}.`));

/** A flaky matcher from a function or a list (a name, or a prefix ending in *). */
function flakyOf(flaky) {
  if (typeof flaky === 'function') return flaky;
  const L = (Array.isArray(flaky) ? flaky : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  return (n) => L.some((p) => (p.endsWith('*') ? String(n).startsWith(p.slice(0, -1)) : String(n) === p));
}

/**
 * tests: failing test names; lanes: the batch's lanes (task ids); owners: { test: [lane] } by file (owners.capped: lanes
 * too large to read: nobody is named); namespaces: { lane: [namespace] } (a lane missing from a given map was not read:
 * nobody is named); files: { lane: [changed path] } (a path the named lane shares with another lane: nobody is named);
 * flaky: a matcher or list (a flaky-listed failing test: nobody is named); on: false gives null.
 */
export function instantCulprit({ tests = [], lanes = [], owners = {}, namespaces = null, files = null, flaky = null, on = true } = {}) {
  if (!on) return null;
  const F = [...new Set((Array.isArray(tests) ? tests : []).map((t) => String(t ?? '').trim()).filter(Boolean))];
  const L = [...new Set((Array.isArray(lanes) ? lanes : []).map(String))];
  if (!F.length || L.length < 1 || owners?.capped?.length) return null;
  const isFlaky = flakyOf(flaky);
  if (F.some((t) => isFlaky(t))) return null;
  const nsOn = Boolean(namespaces && typeof namespaces === 'object');
  if (nsOn && L.some((x) => !Array.isArray(namespaces[x]))) return null;
  const inBatch = new Set(L);
  const nsList = nsOn ? L.map((x) => [x, [...new Set(namespaces[x].map(String).filter(Boolean))]]) : [];
  const nsMemo = new Map();
  const byNs = (t) => {
    const tn = testNamespace(t);
    if (!nsMemo.has(tn)) nsMemo.set(tn, tn ? nsList.filter(([, ns]) => ns.some((n) => nsTies(n, tn))).map(([x]) => x) : []);
    return nsMemo.get(tn);
  };
  const tied = new Set();
  let byFileAll = true;
  for (const t of F) {
    const f = (Array.isArray(owners?.[t]) ? owners[t] : []).map(String).filter((x) => inBatch.has(x));
    const n = byNs(t);
    if (!f.length && !n.length) return null;
    if (!f.length) byFileAll = false;
    for (const x of [...f, ...n]) tied.add(x);
    if (tied.size > 1) return null;
  }
  const [lane] = [...tied];
  if (files && typeof files === 'object') {
    const mine = new Set((files[lane] || []).map(String));
    const shared = L.filter((x) => x !== lane).find((x) => (files[x] || []).some((p) => mine.has(String(p))));
    if (shared) return null;
  }
  const proof = byFileAll ? 'file' : 'namespace';
  const how = proof === 'file' ? 'it changed their test or class files' : 'their namespace is one only its changes declare';
  return { lane, proof, why: `${lane} alone is tied to all ${F.length} failing test(s) (${how}); no other lane of the batch touches them` };
}
