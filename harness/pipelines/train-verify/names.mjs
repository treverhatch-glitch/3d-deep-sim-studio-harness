/**
 * harness/pipelines/train-verify/names.mjs — the one rule for "these two names are the same test". Pure, no imports.
 *   exact    the two names are equal
 *   prefix   the listed name ends in * and the failing test starts with what stands before it (never a bare *)
 *   suffix   one is the other with a dotted prefix, when the shorter has at least Class.Method: a bare method name
 *            would match that method in every class
 */
const text = (v) => String(v ?? '').trim();
/** Class.Method at least, arguments in brackets aside. */
const QUALIFIED = /^[\w+`<>,-]+(?:\.[\w+`<>,-]+)+$/;
const qualified = (name) => QUALIFIED.test(name.split('(')[0]);

/** Which rule makes a failing test and a listed name the same test: 'exact', 'prefix', 'suffix', or null. */
export function nameRule(test, listed) {
  const [a, b] = [text(test), text(listed)];
  if (!a || !b) return null;
  if (a === b) return 'exact';
  if (b.endsWith('*')) return b.length > 1 && a.startsWith(b.slice(0, -1)) ? 'prefix' : null;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return qualified(short) && long.endsWith(`.${short}`) ? 'suffix' : null;
}

const STRENGTH = ['exact', 'prefix', 'suffix'];

/** For a list of names: (test) -> { name, rule } of the listed name that matches best (exact, prefix, suffix), or null. */
export function testMatcher(list) {
  const names = [...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string').map(text).filter(Boolean))];
  return (test) => {
    const hits = names.map((name) => ({ name, rule: nameRule(test, name) })).filter((x) => x.rule);
    return hits.sort((x, y) => STRENGTH.indexOf(x.rule) - STRENGTH.indexOf(y.rule))[0] || null;
  };
}
