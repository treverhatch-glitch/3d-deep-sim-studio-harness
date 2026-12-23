/**
 * harness/baseline.mjs — what was already red when a task was claimed, and a red trunk (a task must keep green what was
 * green; it isn't blamed for what was already red).
 *   1. task start records the last full check run as the task's baseline: each required check that was red, with the
 *      failing test names when printed (.studio/baseline/<task>.json);
 *   2. the done-check then fails only on checks that were green at claim, or on new failing tests;
 *   3. a red trunk: `npm run task -- trunk red --by <name> --why "<why>"`. While red, only fix tasks start (a title
 *      starting Fix/Bug/Hotfix/Repair/Revert, or a [fix] or [bug] tag). `npm run task -- trunk green --by <name>` ends it.
 */
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readJson } from './fsafe.mjs';

const BASE_DIR = () => path.join(STUDIO_STATE_DIR, 'baseline');
const ANSI = /\u001b\[[0-9;]*m/g;

/** Failing test names from a check's output (Vitest, Jest, Node test, pytest, gdUnit-style lines). */
export function failingTests(output) {
  const out = new Set();
  for (const raw of String(output || '')
    .replace(ANSI, '')
    .split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:FAIL|FAILED|×|✗|✖|not ok \d+)\s+(?:-\s+)?(.+?)\s*$/);
    if (!m) continue;
    const name = m[1]
      .replace(/\s+\d+(?:\.\d+)?\s*m?s$/, '')
      .replace(/\s+\[[^\]]*\]$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (name && !/^(Tests?|Test Files|Suites?)\b/.test(name)) out.add(name);
  }
  return [...out].slice(0, 300);
}

export const readBaseline = (taskId) => readJson(path.join(BASE_DIR(), `${taskId}.json`));

/**
 * Split a run's red required checks into new ones (the task's) and excused ones (already red at claim).
 * new: [{ id, failures }] where failures are only the new failing tests when both sides listed them.
 */
export function judgeRed(rows, base) {
  const red = (rows || []).filter((r) => r.required && !r.ok);
  const was = new Map((base?.red || []).map((r) => [r.id, r]));
  const fresh = [];
  const excused = [];
  for (const r of red) {
    const b = was.get(r.id);
    if (!b) {
      fresh.push({ id: r.id, failures: r.failures || null });
      continue;
    }
    if (Array.isArray(r.failures) && r.failures.length && Array.isArray(b.failures) && b.failures.length) {
      const before = new Set(b.failures);
      const added = r.failures.filter((f) => !before.has(f));
      if (added.length) fresh.push({ id: r.id, failures: added });
      else excused.push({ id: r.id, why: `the same ${r.failures.length} failing test(s) as at claim` });
    } else
      excused.push({ id: r.id, why: "already red at claim (no test names to compare, so new failures inside it can't be told apart)" });
  }
  return { fresh, excused };
}
