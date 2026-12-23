#!/usr/bin/env node
/**
 * scripts/golden-diff.mjs — which recorded numbers a golden change moves, in one line.
 *
 *   node scripts/golden-diff.mjs [--staged | <commit>]
 *
 * A rewritten record is where a broken sim gets "fixed" by recording the wrong answer. So a commit that changes an
 * engine/<game>/golden.json needs a Golden-Reason: trailer (the commit-msg hook refuses it otherwise) and gets a
 * Golden-Diff: trailer from this script, e.g. "_unity: games.0.tick 298 → 312, games.0.hash 9d48a978 → 9c0a11e2".
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../harness/is-main.mjs';
import { gitInRootOf } from '../harness/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = gitInRootOf(root);
const RECORDS = [':(glob)engine/*/golden.json', ':(glob)engine/_unity/Kits/*/golden.json'];
const flat = (o, pre = '', out = {}) => {
  for (const [k, v] of Object.entries(o || {})) {
    const key = pre ? `${pre}.${k}` : k;
    if (v && typeof v === 'object') flat(v, key, out);
    else out[key] = v;
  }
  return out;
};
export function goldenDiff(ref = '--staged') {
  const staged = ref === '--staged';
  const names = (
    staged ? git('diff', '--cached', '--name-only', '--', RECORDS) : git('diff', '--name-only', `${ref}^`, ref, '--', RECORDS)
  ).stdout
    .split('\n')
    .filter((f) => f.endsWith('.json'));
  const parts = [];
  for (const f of names) {
    const before = git('show', `${staged ? 'HEAD' : `${ref}^`}:${f}`);
    const after = staged ? git('show', `:${f}`) : git('show', `${ref}:${f}`);
    let a = {};
    let b = {};
    try {
      a = flat(JSON.parse(before.stdout || '{}'));
      b = flat(JSON.parse(after.stdout || '{}'));
    } catch {
      // unreadable: name only
    }
    const moved = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]) && !/^(name|updatedAt|at)$/.test(k))
      .map((k) => {
        const show = (v) =>
          v === undefined ? '(none)' : typeof v === 'string' && /^[0-9a-f]{16,}$/.test(v) ? v.slice(0, 8) : JSON.stringify(v);
        return `${k.replace(/^expect\./, '')} ${show(a[k])} → ${show(b[k])}`;
      });
    parts.push(
      `${path.basename(path.dirname(f))}: ${before.status !== 0 ? 'new' : after.status !== 0 ? 'removed' : moved.slice(0, 4).join(', ') || 'formatting only'}`,
    );
  }
  return parts.join('; ');
}

if (isMain(import.meta.url)) {
  console.log(goldenDiff(process.argv[2] || '--staged'));
}
