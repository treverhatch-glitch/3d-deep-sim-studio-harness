/**
 * harness/path-same.mjs — is this path that path, or inside that folder, when each may be spelled its own way?
 * Windows hands out one temp folder as C:\Users\RUNNER~1\... (os.tmpdir) and git prints it as C:/Users/runneradmin/...;
 * a link in the path does the same on any system. Text comparison equates neither, so both sides are compared by their
 * real path (fs.realpathSync.native: the JS realpath keeps short names), without case on Windows.
 *   realPathOf(p)          the real path; what is not there yet, or not any more, is named under its nearest real parent
 *   samePath(a, b)         one folder or file (an empty side is never the same)
 *   insidePath(p, folder)  p is the folder, or under it
 * `on` = { platform, realpath } lets a check on one system ask the question for another.
 */
import fs from 'node:fs';
import path from 'node:path';

export function realPathOf(p, { platform = process.platform, realpath = fs.realpathSync.native } = {}) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const whole = P.resolve(String(p));
  for (let at = whole; ;) {
    try { return P.join(realpath(at), P.relative(at, whole)); } catch { /* not there, or not readable: its parent says */ }
    const up = P.dirname(at);
    if (up === at) return whole;
    at = up;
  }
}

/** The real path in the one form two spellings share. */
export const pathKey = (p, on = {}) => {
  const real = realPathOf(p, on);
  return (on.platform || process.platform) === 'win32' ? real.toLowerCase() : real;
};

export const samePath = (a, b, on = {}) => Boolean(a) && Boolean(b) && pathKey(a, on) === pathKey(b, on);

export function insidePath(p, folder, on = {}) {
  if (!p || !folder) return false;
  const P = (on.platform || process.platform) === 'win32' ? path.win32 : path.posix;
  const rel = P.relative(pathKey(folder, on), pathKey(p, on));
  return !P.isAbsolute(rel) && !/^\.\.(?:[\\/]|$)/.test(rel);
}
