/**
 * harness/fail-detail.mjs — 3.70 (g): how a failed self-test check prints its detail. Up to 6,000 characters print
 * whole; a longer one prints the first 2,000, "... (N characters cut) ...", the last 4,000, and the path of a file
 * holding all of it (the CI job uploads that folder when it fails). Only the printing: the verdict is the caller's.
 */
import fs from 'node:fs';
import path from 'node:path';

export const HEAD = 2000;
export const TAIL = 4000;

/** The text to print after a failed check's label line ('' for no detail). */
export function failDetail(detail, { dir, label = 'check', n = 0 } = {}) {
  const d = String(detail ?? '');
  if (!d) return '';
  if (d.length <= HEAD + TAIL) return `\n${d}`;
  let where = '(not saved)';
  try {
    fs.mkdirSync(dir, { recursive: true });
    where = path.join(dir, `${String(n).padStart(4, '0')}-${String(label).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60)}.txt`);
    fs.writeFileSync(where, d);
  } catch { /* the cut text still prints */ }
  return `\n${d.slice(0, HEAD)}\n... (${d.length - HEAD - TAIL} characters cut) ...\n${d.slice(-TAIL)}\nfull detail: ${where}`;
}
