/**
 * harness/asset-sanitize.mjs — the asset pipeline's first step (0 LLM): runs the studio's own commands on changed
 * binary assets so the strict asset gate that follows sees a fixed file. Rules come from studio/game.json
 * assets.sanitizer.rules: { match: "<regex>", cmd: ["program", "arg", ...], timeoutMin?, onlyAbove?: <bytes> }. The file
 * path is the last argument, or replaces a literal "{file}" argument. A failing command never stops the gate: the file
 * is put back as it was and the gate judges it (and fails closed). Changed files are re-staged and logged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { wholeMs } from './whole-ms.mjs';

const MB = 1e6;
const DEFAULT_TIMEOUT_MIN = 10;

/** The rules with a valid regex; a bad one is reported once through `note` and left out. */
export function usableRules(rules, note = () => {}) {
  const out = [];
  for (const r of Array.isArray(rules) ? rules : []) {
    try {
      const okCmd = Array.isArray(r?.cmd) && r.cmd.length && r.cmd.every((a) => typeof a === 'string');
      if (!okCmd) throw new Error('cmd must be a list of strings');
      out.push({ ...r, re: new RegExp(r.match, 'i') });
    } catch (e) { note(`asset sanitizer rule ${JSON.stringify(r?.match)} skipped: ${e.message}`); }
  }
  return out;
}

/** The argument list of a rule for one file path. */
export function ruleArgs(cmd, abs) {
  return cmd.includes('{file}') ? cmd.slice(1).map((a) => (a === '{file}' ? abs : a)) : [...cmd.slice(1), abs];
}

const inside = (root, abs) => {
  const r = path.relative(path.resolve(root), abs);
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r);
};

function stage(root, rel) {
  if (!fs.existsSync(path.join(root, '.git'))) return false;
  const r = spawnSync('git', ['add', '--', rel], { windowsHide: true, cwd: root, encoding: 'utf8', timeout: wholeMs(60000) });
  return r.status === 0;
}

/** Runs one rule on one file; the file is restored from a copy when the command fails. { ok, rec } or { ok: false, error }. */
function runRule(rule, rel, abs, root) {
  const st = fs.statSync(abs);
  const backup = `${abs}.sanitize-backup`;
  fs.copyFileSync(abs, backup);
  const restore = () => {
    try { fs.copyFileSync(backup, abs); fs.utimesSync(abs, st.atime, st.mtime); } catch { /* the gate judges what is there */ }
  };
  try {
    const minutes = Number(rule.timeoutMin) > 0 ? Number(rule.timeoutMin) : DEFAULT_TIMEOUT_MIN;
    const r = spawnSync(rule.cmd[0], ruleArgs(rule.cmd, abs), { cwd: root, encoding: 'utf8', windowsHide: true,
      timeout: wholeMs(minutes * 60000), maxBuffer: 16 * 1024 * 1024 });
    const tail = `${r.stderr || ''}${r.stdout || ''}`.trim().slice(-400);
    let error = null;
    if (r.error) {
      error = r.error.code === 'ETIMEDOUT' ? `timed out after ${minutes} min` : `could not run ${rule.cmd[0]}: ${r.error.message}`;
    }
    else if (r.status !== 0) error = `exit ${r.status}${tail ? `: ${tail}` : ''}`;
    else if (!fs.existsSync(abs)) error = 'the command deleted the file';
    else if (fs.statSync(abs).size === 0) error = 'the command left the file empty';
    if (error) { restore(); return { ok: false, error }; }
    const after = fs.statSync(abs);
    const changed = after.size !== st.size || after.mtimeMs !== st.mtimeMs;
    return { ok: true, changed, rec: { file: rel, bytes_before: st.size, bytes_after: after.size,
      saved_mb: +((st.size - after.size) / MB).toFixed(2), rule: String(rule.match) } };
  } finally { try { fs.rmSync(backup, { force: true }); } catch { /* temp copy */ } }
}

/**
 * Runs the matching rule on each file. Returns { ok, results, errors, file?, error? }: ok is false when any file failed
 * (file and error name the first); the other files still run. `logStats(kind, rec)` gets one record per changed file.
 */
export function sanitizeAssets({ files = [], rules = [], root, logStats = null, deps = {}, note = () => {} } = {}) {
  const results = [];
  const errors = [];
  const run = deps.runRule || runRule;
  const staged = deps.stage || stage;
  const use = usableRules(rules, note);
  for (const rel of files) {
    const rule = use.find((r) => r.re.test(rel));
    if (!rule) continue;
    const abs = path.resolve(root, rel);
    if (!inside(root, abs)) { errors.push({ file: rel, error: 'the path is outside the studio folder' }); continue; }
    try {
      if (!fs.statSync(abs).isFile()) continue;
      if (Number(rule.onlyAbove) > 0 && fs.statSync(abs).size <= Number(rule.onlyAbove)) continue;
      const r = run(rule, rel, abs, root);
      if (!r.ok) { errors.push({ file: rel, error: r.error }); continue; }
      if (!r.changed) continue;
      staged(root, rel);
      results.push(r.rec);
      try { logStats?.('asset_sanitize', r.rec); } catch { /* the log never blocks */ }
    } catch (e) { errors.push({ file: rel, error: String(e.message || e) }); }
  }
  return { ok: errors.length === 0, results, errors, ...(errors[0] || {}) };
}
