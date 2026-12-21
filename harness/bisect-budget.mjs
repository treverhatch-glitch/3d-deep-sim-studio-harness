/**
 * harness/bisect-budget.mjs — U-1219a (Owner Decision D8): bisect duration budget, auto-quarantine with 48 h TTL
 * and auto-lift on P0 fix task completion, sandbox-readable failure log excerpts, and Gate 2 background bisect routing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { short8 as short } from './helpers.mjs';
import { emitEvent, REPO_ROOT } from './event.mjs';

export const DEFAULT_MAX_BLOCKING_BISECT_MIN = 90;
export const DEFAULT_MEDIAN_STEP_MIN = 20;
export const BISECT_QUARANTINE_HOURS = 48;
export const BISECT_OVER_BUDGET_RULE = 'bisect_over_budget';

/** Configured max blocking bisect minutes (engines.<x>.twoPhase.maxBlockingBisectMin, default 90). */
export function maxBlockingBisectMinOf(cfg = {}) {
  const n = Number(cfg?.twoPhase?.maxBlockingBisectMin);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_BLOCKING_BISECT_MIN;
}

/** Configured median bisect step minutes (engines.<x>.twoPhase.medianStepMin, default 20). */
export function medianStepMinOf(cfg = {}, runs = []) {
  const explicit = Number(cfg?.twoPhase?.medianStepMin);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const mins = (runs || []).map((r) => Number(r?.ms) / 60000).filter((m) => Number.isFinite(m) && m > 0).sort((a, b) => a - b);
  if (mins.length) return Math.round(mins[Math.floor(mins.length / 2)] * 10) / 10;
  return DEFAULT_MEDIAN_STEP_MIN;
}

/** Estimated wall-clock minutes for a binary bisect over `unitsCount` units: ceil(log2(unitsCount)) * medianStepMin. */
export function estimateBisectMin({ unitsCount = 0, medianStepMin = DEFAULT_MEDIAN_STEP_MIN } = {}) {
  const n = Math.max(0, Math.floor(Number(unitsCount) || 0));
  const stepMin = Number(medianStepMin) > 0 ? Number(medianStepMin) : DEFAULT_MEDIAN_STEP_MIN;
  const steps = n > 1 ? Math.ceil(Math.log2(n)) : (n === 1 ? 1 : 0);
  return { unitsCount: n, steps, medianStepMin: stepMin, estimatedBisectMin: Math.round(steps * stepMin * 10) / 10 };
}

/**
 * Decide whether a post-land bisect fits within the blocking budget or must offload / quarantine-and-fix (D8).
 * Returns { overBudget, action: 'bisect'|'gate2_background'|'quarantine_and_fix', estimatedBisectMin, maxMin, steps }.
 */
export function bisectBudgetDecision({ unitsCount = 0, cfg = {}, medianStepMin = null, secondGateFree = false, runs = [] } = {}) {
  const maxMin = maxBlockingBisectMinOf(cfg);
  const stepMin = medianStepMin !== null && Number(medianStepMin) > 0 ? Number(medianStepMin) : medianStepMinOf(cfg, runs);
  const est = estimateBisectMin({ unitsCount, medianStepMin: stepMin });
  if (est.estimatedBisectMin <= maxMin) {
    return { overBudget: false, action: 'bisect', ...est, maxMin };
  }
  if (secondGateFree) {
    return { overBudget: true, action: 'gate2_background', ...est, maxMin };
  }
  return { overBudget: true, action: 'quarantine_and_fix', ...est, maxMin };
}

/** Build the sandbox-readable failure dossier text for a P0 bisect-over-budget fix task. */
function buildFixDossier({ engine, tests, messages, excerpt, from, tip, estimatedBisectMin, maxMin, train }) {
  const range = `${short(from || '?')}..${short(tip || '?')}`;
  const lines = [
    `## Post-land bisect over budget (${engine}, ${range})`,
    `Estimated bisect time ${estimatedBisectMin} min exceeded maxBlockingBisectMin ${maxMin} min (rule: ${BISECT_OVER_BUDGET_RULE}).`,
    `Train: ${train || 'unknown'} | Range: ${from || '?'}..${tip || '?'}`,
    '',
    '### Failing tests',
    ...(tests.length ? tests.map((t) => `- ${t}`) : ['- (unnamed post-land failure)']),
    '',
    '### Failure assertion messages',
    ...(messages.length ? messages.map((m) => `- ${String(m).trim()}`) : ['- (see excerpt below)']),
  ];
  if (excerpt) {
    lines.push('', '### Failure log excerpt (sandbox-readable copy)', '```', String(excerpt).slice(0, 8000), '```');
  }
  return `${lines.join('\n')}\n`;
}

/** Append a P0 task to studio/NEXT.md directly when task.mjs is unavailable in a minimal fixture. */
function fallbackAddP0Task(root, title) {
  const nextFile = path.join(root, 'studio', 'NEXT.md');
  fs.mkdirSync(path.dirname(nextFile), { recursive: true });
  const text = fs.existsSync(nextFile) ? fs.readFileSync(nextFile, 'utf8') : '# Next\n\n';
  const nums = [...text.matchAll(/\*\*T-(\d+)\*\*/g)].map((m) => Number(m[1]));
  const id = `T-${(nums.length ? Math.max(...nums) : 0) + 1}`;
  const line = `- [ ] **${id}** [P0] ${title}\n`;
  fs.writeFileSync(nextFile, `${text.endsWith('\n') ? text : `${text}\n`}${line}`);
  return id;
}

/** Create the P0 fix task and write its sandbox-readable handoff dossier with full failure text and excerpts. */
export function openBisectFixTask(root, opts = {}) {
  const { engine = 'unity', tests = [], failureMessages = [], logExcerpt = '', from = '', tip = '' } = opts;
  const { estimatedBisectMin = 0, maxMin = DEFAULT_MAX_BLOCKING_BISECT_MIN, train = '', createTask = null } = opts;
  const cleanTests = [...new Set((tests || []).map(String).filter(Boolean))].sort();
  const range = `${short(from || '?')}..${short(tip || '?')}`;
  const title = `Fix P0 post-land red (${cleanTests[0] || 'deferred'}) ${range}`.slice(0, 200);
  const messages = (failureMessages || []).map(String).filter(Boolean);
  const dossier = buildFixDossier({
    engine, tests: cleanTests, messages, excerpt: logExcerpt, from, tip, estimatedBisectMin, maxMin, train,
  });
  let taskId = null;
  if (typeof createTask === 'function') {
    const r = createTask({
      root, title, priority: 'P0', engine, tests: cleanTests, failureMessages: messages, logExcerpt, from, tip, dossier,
    });
    taskId = typeof r === 'string' ? r : (r?.id || r?.task || null);
  }
  if (!taskId) {
    const taskCli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'task.mjs');
    const sameRepo = path.resolve(root) === path.resolve(REPO_ROOT);
    if (sameRepo && fs.existsSync(taskCli) && fs.existsSync(path.join(root, 'studio', 'NEXT.md'))) {
      const r = spawnSync(process.execPath, [
        taskCli, 'add', title, '--role', 'engine-porter', '--priority', 'P0', '--track', `engine:${engine}`, '--agent', `${engine}-train`,
      ], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      taskId = /"id":\s*"([A-Z]+-\d+)"/.exec(String(r.stdout || ''))?.[1] || null;
    }
    if (!taskId) taskId = fallbackAddP0Task(root, title);
  }
  const handoffRel = path.posix.join('studio', 'handoffs', `${taskId}.md`);
  const handoffAbs = path.join(root, 'studio', 'handoffs', `${taskId}.md`);
  fs.mkdirSync(path.dirname(handoffAbs), { recursive: true });
  fs.appendFileSync(handoffAbs, `\n${dossier}`);
  const logRel = path.posix.join('studio', 'handoffs', `${taskId}-failure.log`);
  if (logExcerpt) {
    fs.writeFileSync(path.join(root, 'studio', 'handoffs', `${taskId}-failure.log`), `${String(logExcerpt).slice(0, 16000)}\n`);
  }
  try {
    emitEvent({
      type: `task.train.${engine}.bisect_over_budget`, agent: `${engine}-train`, to: 'producer', task: taskId, status: 'warn',
      track: `engine:${engine}`,
      msg: `${taskId} (P0) opened and ${cleanTests.length} test(s) quarantined for ${BISECT_QUARANTINE_HOURS}h (${range})`.slice(0, 600),
      meta: { engine, task: taskId, tests: cleanTests.slice(0, 20), from, tip, estimatedBisectMin, maxMin, rule: BISECT_OVER_BUDGET_RULE },
    });
  } catch { /* dossier and quarantine record stand */ }
  return { task: taskId, title, handoffFile: handoffRel, logFile: logExcerpt ? logRel : null, dossier };
}
