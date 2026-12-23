/** harness/globs.mjs — path patterns (** any depth, * one segment, ? one character; a bare folder covers what is under it) and when a path is on a list. */
import { normRel as norm } from './helpers.mjs';

/** The pattern as a RegExp. */
export function globRe(glob) {
  let g = norm(glob);
  if (!/[*?]/.test(g)) g = `${g}{,/**}`;
  let re = '';
  for (let i = 0; i < g.length; i += 1) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      re += g[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += g[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (g.startsWith('{,/**}', i)) {
      re += '(?:/.*)?';
      i += 5;
    } else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
export const matchAny = (file, globs = []) => globs.some((g) => globRe(g).test(norm(file)));

/**
 * A path as the protected list compares it, whatever spelling reached the check: one git quoted
 * ("qa/caf\303\251.json"), backslashes, a leading ./, Unicode in either normal form, the trailing dots and spaces
 * Windows drops from a name, and any case (Windows and macOS folders ignore it). Matching more is only stricter.
 */
export function foldPath(p) {
  let s = String(p || '').trim();
  if (/^".*"$/.test(s)) {
    try {
      const bytes = [];
      const body = s.slice(1, -1);
      const esc = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
      for (let i = 0; i < body.length; i++) {
        if (body[i] === '\\' && /^[0-7]{3}$/.test(body.slice(i + 1, i + 4))) {
          bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
          i += 3;
        } else if (body[i] === '\\' && esc[body[i + 1]] !== undefined) {
          bytes.push(esc[body[i + 1]]);
          i += 1;
        } else bytes.push(...Buffer.from(body[i], 'utf8'));
      }
      s = Buffer.from(bytes).toString('utf8');
    } catch {
      /* keep it as it was */
    }
  }
  s = s
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+/g, '/');
  return s
    .split('/')
    .map((seg) => (seg === '.' || seg === '..' ? seg : seg.replace(/[. ]+$/, '')))
    .join('/')
    .replace(/\/+$/, '')
    .toLowerCase();
}
/** matchAny for the protected list: both sides folded (foldPath). */
export const matchAnyFold = (file, globs = []) => {
  const f = foldPath(file);
  return globs.some((g) => globRe(foldPath(g)).test(f));
};
