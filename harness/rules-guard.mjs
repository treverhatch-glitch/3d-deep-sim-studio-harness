/**
 * harness/rules-guard.mjs — U-1219d-1 (engines.<x>.rules.guard queue gate) and U-1219d-2 (engines.<x>.train.alone
 * glob-based solo boarding). Keeps baselined queue-compile.mjs and engine-train-control.mjs within their size caps.
 */
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf, short8 as short } from './helpers.mjs';
import { matchAny } from './merge-lane.mjs';
import { ownPaths, runRulesAt, outsideTrain } from './engine-rules.mjs';

const guardFile = engineFileOf('rules-guard.json');
const KEEP = 200;

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');

/** Extract engines.<x>.rules.guard config: { globs, filter, command? } or null when unset/incomplete. */
export function rulesGuardConfig(cfg = {}) {
  const g = cfg?.rules?.guard && typeof cfg.rules.guard === 'object' ? cfg.rules.guard : null;
  if (!g) return null;
  const globs = Array.isArray(g.globs) ? g.globs.map((x) => String(x || '').trim()).filter(Boolean) : [];
  const filter = typeof g.filter === 'string' ? g.filter.trim() : '';
  if (!globs.length || !filter) return null;
  const command = typeof g.command === 'string' && g.command.trim() ? g.command.trim() : null;
  return { globs, filter, command };
}

/** Return the subset of changed paths matching any glob in `globs` (supports **, *, ?). */
export function matchGlobs(files = [], globs = []) {
  const pats = (Array.isArray(globs) ? globs : []).map((g) => String(g || '').trim()).filter(Boolean);
  if (!pats.length) return [];
  return (Array.isArray(files) ? files : []).map(norm).filter((f) => f && matchAny(f, pats));
}

/** First changed path matching engines.<x>.train.alone globs, or null. */
export function trainAloneMatch(changed = [], cfg = {}) {
  const globs = Array.isArray(cfg?.train?.alone) ? cfg.train.alone : [];
  if (!globs.length || !Array.isArray(changed) || !changed.length) return null;
  return matchGlobs(changed, globs)[0] || null;
}

/** Read recorded guard-set runs for an engine: [{ head, target, filter, status, passed, failed, at }]. */
export function readGuardRuns(root, engine = 'unity') {
  const j = readJson(guardFile(root, engine), []);
  return Array.isArray(j) ? j : [];
}

/** Find a recorded green rules.guard run for exact head SHA, target tip, and filter. */
export function guardGreenAt(root, engine, { head, target = null, filter }) {
  return readGuardRuns(root, engine).find((r) => (
    r?.head === head && r.filter === filter && r.status === 'pass' && (!target || !r.target || r.target === target)
  )) || null;
}

/** Record a rules.guard run result keyed by exact head SHA. */
export function recordGuardRun(root, engine, rec) {
  if (!root || !rec?.head || !rec?.filter) return;
  try {
    const prev = readGuardRuns(root, engine).filter((r) => !(r?.head === rec.head && r.filter === rec.filter && r.target === rec.target));
    prev.push({ ...rec, at: new Date().toISOString() });
    writeJson(guardFile(root, engine), prev.slice(-KEEP));
  } catch { /* cache write is best-effort */ }
}

/** Parse pass/fail counts from a guard runner result object. */
function guardCounts(r = {}) {
  const fFallback = Array.isArray(r.failures) ? r.failures.length : (r.status === 'pass' ? 0 : 1);
  const failed = Number.isFinite(Number(r.failed)) ? Number(r.failed) : fFallback;
  const passed = Number.isFinite(Number(r.passed)) ? Number(r.passed) : (r.status === 'pass' ? 1 : 0);
  const total = Number.isFinite(Number(r.total)) ? Number(r.total) : (passed + failed);
  return { passed, failed, total };
}

/**
 * U-1219d-1: run the configured rules.guard filter merged with `target` when a lane's diff matches rules.guard.globs.
 * Refuses queueing (`error: 'rules-guard'`) unless green on exact lane head SHA, and logs pass/fail totals.
 */
export function checkRulesGuard({
  root, engine = 'unity', s = {}, lane = {}, tip = '', chain = null, rules = null, from = [],
  env = process.env, runGuard = null, run = runRulesAt, changed = null,
} = {}) {
  const guard = rulesGuardConfig(s.cfg || {});
  if (!guard) return null;
  const fallbackFiles = s.repo && tip && lane.head ? (ownPaths(s.repo, tip, lane.head) || []) : (lane.files || []);
  const files = Array.isArray(changed) ? changed : fallbackFiles;
  const matched = matchGlobs(files, guard.globs);
  if (!matched.length) return { ok: true, matched: [], refused: false, verdict: 'not-applicable', say: '' };
  const cached = guardGreenAt(root, engine, { head: lane.head, target: tip, filter: guard.filter });
  if (cached) {
    const say = `rules-guard reused green on ${short(lane.head)} (${cached.passed ?? 1} passed, 0 failed; filter: ${guard.filter}).`;
    return {
      ok: true, matched, refused: false, verdict: 'pass', reused: true,
      passed: cached.passed ?? 1, failed: 0, total: cached.total ?? 1, say,
    };
  }
  const merged = typeof chain === 'function' ? chain(tip, [lane]) : { head: lane.head, included: [lane] };
  if (merged?.error || !merged?.head) {
    const why = merged?.error || 'could not merge lane with target for rules.guard';
    return {
      ok: false, matched, refused: true, error: 'rules-guard', verdict: 'error',
      passed: 0, failed: 1, total: 1, say: `rules-guard refused: ${why}`,
    };
  }
  let r;
  if (typeof runGuard === 'function') {
    r = runGuard({ root, engine, sha: merged.head, head: lane.head, target: tip, filter: guard.filter, globs: guard.globs, matched, lane });
  } else {
    const rcfg = guard.command ? { ...(rules || {}), command: guard.command } : rules;
    const sel = { filter: guard.filter, byName: false, guard: true };
    const exec = () => run({ engine, repo: s.repo, sha: merged.head, cfg: rcfg, from, sel, root, id: `guard-${lane.task}`, env });
    r = rcfg
      ? outsideTrain(root, engine, exec, { env, label: 'rules guard' })
      : { status: 'error', why: `engines.${engine}.rules has no command to run rules.guard`, passed: 0, failed: 1 };
  }
  const counts = guardCounts(r);
  const ok = r?.status === 'pass' && counts.failed === 0;
  recordGuardRun(root, engine, {
    task: lane.task || null, head: lane.head, target: tip, filter: guard.filter, status: ok ? 'pass' : 'red',
    passed: counts.passed, failed: counts.failed, total: counts.total,
  });
  const totals = `${counts.passed} passed, ${counts.failed} failed (${counts.total} total)`;
  if (!ok) {
    const names = Array.isArray(r?.failures) && r.failures.length ? ` [${r.failures.slice(0, 5).join(', ')}]` : '';
    const why = r?.why ? `: ${String(r.why).split('\n')[0].slice(0, 160)}` : '';
    const say = `rules-guard failed on ${short(lane.head)} (${totals}; filter: ${guard.filter})${names}${why}.`;
    return {
      ok: false, matched, refused: true, error: 'rules-guard', verdict: 'red',
      ...counts, failures: r?.failures || [], head: lane.head, say,
    };
  }
  const say = `rules-guard passed on ${short(lane.head)} (${totals}; filter: ${guard.filter}).`;
  return { ok: true, matched, refused: false, verdict: 'pass', ...counts, head: lane.head, say };
}

/** Single-call queueUnityTask helper for rules.guard (keeps baselined unity-train.mjs compact). */
export function queueGuardStep({ root, engine, s, task, agent, br, head, tipAt, rules, from, chainOnTarget, unionOf, evTop }) {
  const chain = (t, ls) => chainOnTarget(s.repo, t, ls, 'queue', engine, { union: unionOf(s.cfg) });
  const rg = checkRulesGuard({ root, engine, s, lane: { task, branch: br, head }, tip: tipAt, rules, from, chain });
  if (rg?.refused) {
    evTop('rules_guard', 'queue', `${task}: ${rg.say}`, {
      engine, agent: agent || `${engine}-train`, task, to: agent || 'producer', status: 'blocked',
      meta: { branch: br, head, passed: rg.passed, failed: rg.failed, total: rg.total },
    });
    const message = `${task} was not queued: ${rg.say}`;
    return { stop: { ok: false, error: 'rules-guard', passed: rg.passed, failed: rg.failed, message } };
  }
  return { say: rg?.say ? `\n${rg.say}` : '' };
}
