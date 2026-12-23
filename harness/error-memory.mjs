/**
 * harness/error-memory.mjs — a check that was red once and then fixed tells the next agent how. Every verify on a claimed task is
 * looked at: a red gate's signature (its first failing line without numbers, paths and ids) is kept with the commit it was red
 * on; when the gate is green later on the same task, the fix is remembered: its commit, its message, the files it changed.
 * Only a fix the check itself proved is ever kept. Plain files (.studio/error-memory.jsonl, the newest 500), no model.
 */
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeAtomic, writeJson } from './fsafe.mjs';
import { gitOut, readJsonl, sha256Hex, short8 } from './helpers.mjs';

const KEEP = 500;
const STALE_MS = 30 * 86400000;
const NOT_CODE = /^(studio|\.studio|\.lanes|node_modules)(\/|$)/;
const memoryFile = (dir) => path.join(dir, 'error-memory.jsonl');
const pendingFile = (dir) => path.join(dir, 'error-memory-pending.json');
export const readMemory = (dir = STUDIO_STATE_DIR) => readJsonl(memoryFile(dir)) || [];

/** The line that says what failed, in a gate's output. */
export const failLine = (text) =>
  String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /\berror CS\d+|^FAIL\b|\bFAIL(?:ED)?\b|\bError:|not ok\b/.test(l) && !/^\[gates\]/.test(l))
    ?.slice(0, 300) || '';
/** The same failure on another day, machine or commit has the same signature. */
export const signatureOf = (gate, line) =>
  sha256Hex(
    `${gate}\n${line
      .toLowerCase()
      .replace(/[a-z]:?[\\/][^\s:'"()]*[\\/]/g, '')
      .replace(/\b[0-9a-f]{7,64}\b/g, '#')
      .replace(/\d+(\.\d+)?/g, '#')
      .replace(/\s+/g, ' ')
      .trim()}`,
  ).slice(0, 16);

/** What was done since the red: { commit, summary, files }, or null when nothing was committed. */
function fixSince(cwd, red) {
  const head = gitOut(cwd, 'rev-parse', 'HEAD');
  if (!red || !head || head === red) return null;
  const files = gitOut(cwd, 'diff', '--name-only', red, 'HEAD')
    .split('\n')
    .filter((f) => f && !NOT_CODE.test(f));
  return files.length ? { commit: short8(head), summary: gitOut(cwd, 'log', '-1', '--format=%s', `${red}..HEAD`), files } : null;
}

/** One verify: rows [{ id, ok, required, cached }], outputOf(id) its text. { pending, fixed }. */
export function observeVerify({ task, rows = [], outputOf = () => '', cwd, head, stateDir = STUDIO_STATE_DIR, now = Date.now() }) {
  if (!task) return { pending: [], fixed: [] };
  const all = readJson(pendingFile(stateDir), {}) || {};
  const mine = all[task] || {};
  const fixed = [];
  for (const r of rows.filter((x) => !x.cached)) {
    if (!r.ok && r.required !== false) {
      const line = failLine(outputOf(r.id));
      if (line) mine[r.id] = { gate: r.id, line, key: signatureOf(r.id, line), head, at: new Date(now).toISOString() };
    } else if (r.ok && mine[r.id]) {
      const red = mine[r.id];
      delete mine[r.id];
      const fix = fixSince(cwd, red.head);
      if (fix) fixed.push({ key: red.key, gate: red.gate, line: red.line, task, ...fix, at: new Date(now).toISOString() });
    }
  }
  if (fixed.length) {
    const keys = new Set(fixed.map((f) => f.key));
    writeAtomic(
      memoryFile(stateDir),
      `${[...readMemory(stateDir).filter((e) => !keys.has(e.key)), ...fixed]
        .slice(-KEEP)
        .map((e) => JSON.stringify(e))
        .join('\n')}\n`,
    );
  }
  all[task] = mine;
  for (const [t, gates] of Object.entries(all)) if (!Object.values(gates).some((g) => now - Date.parse(g.at) < STALE_MS)) delete all[t];
  writeJson(pendingFile(stateDir), all);
  return { pending: Object.values(mine), fixed };
}

const sayFix = (e) =>
  `${e.gate} was red on "${e.line.slice(0, 120)}" before and ${e.commit} fixed it by changing ${e.files.slice(0, 5).join(', ')}${e.files.length > 5 ? ` and ${e.files.length - 5} more` : ''} (${e.summary.slice(0, 100)})`;
/** What is remembered of these failures: a gate's name and output each. */
export const seenBefore = (reds, dir = STUDIO_STATE_DIR) => {
  const memory = readMemory(dir);
  return reds
    .map(({ gate, text }) => memory.findLast((e) => e.key === signatureOf(gate, failLine(text))))
    .filter(Boolean)
    .map(sayFix);
};
/** What is remembered of the checks that are red on this task now, for its brief. */
export const recallFixes = (task, dir = STUDIO_STATE_DIR) => {
  const memory = readMemory(dir);
  return Object.values(readJson(pendingFile(dir), {})?.[task] || {})
    .map((r) => memory.findLast((e) => e.key === r.key))
    .filter(Boolean)
    .map(sayFix);
};
