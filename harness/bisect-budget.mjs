/**
 * harness/bisect-budget.mjs — the time budget of a post-land bisect (engines.<x>.twoPhase.maxBlockingBisectMin) and the P0
 * fix task, with its failure text on the board, that a bisect over budget opens. The quarantine that goes with the task
 * is engine-quarantine.mjs quarantineBisectOverBudget; the train's step is two-phase-post.mjs.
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
 * Does a post-land bisect fit the blocking budget? Over it the red is quarantined with a fix task, unless a second gate is
 * free: then the check does not keep the landing gate and the bisect runs all the same.
 * { overBudget, action: 'bisect' | 'quarantine_and_fix', estimatedBisectMin, maxMin, steps }.
 */
export function bisectBudgetDecision({ unitsCount = 0, cfg = {}, medianStepMin = null, secondGateFree = false, runs = [] } = {}) {
  const maxMin = maxBlockingBisectMinOf(cfg);
  const stepMin = medianStepMin !== null && Number(medianStepMin) > 0 ? Number(medianStepMin) : medianStepMinOf(cfg, runs);
  const est = estimateBisectMin({ unitsCount, medianStepMin: stepMin });
  const overBudget = est.estimatedBisectMin > maxMin;
  return { overBudget, action: overBudget && !secondGateFree ? 'quarantine_and_fix' : 'bisect', ...est, maxMin };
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

/** Is the task open on the board? A board that cannot be read is no (engine-target-red.mjs taskOpen answers yes). */
export function taskOnBoard(root, id) {
  let text;
  try { text = fs.readFileSync(path.join(root, 'studio', 'NEXT.md'), 'utf8'); } catch (e) {
    process.stderr.write(`[bisect-budget] the board could not be read: ${e.message}\n`);
    return false;
  }
  return text.split(/\r?\n/).some((l) => /^[-*]\s+\[[^xX]\]\s/.test(l) && l.includes(`**${id}**`));
}

/** The board command's new task: { task } or { why }. Only the studio this module runs in has that command. */
function addFixTask(root, engine, title) {
  if (path.resolve(root) !== path.resolve(REPO_ROOT)) {
    return { why: `${root} is not this harness's studio: no board command to file the fix task` };
  }
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'task.mjs');
  const args = [cli, 'add', title, '--role', 'engine-porter', '--priority', 'P0', '--track', `engine:${engine}`,
    '--agent', process.env.STUDIO_PRODUCER_NAME || 'producer'];
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const task = /"id":\s*"([A-Z]+-\d+)"/.exec(String(r.stdout || ''))?.[1];
  const lines = String(r.error?.message || r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n');
  const said = lines.find((l) => /error/i.test(l)) || lines[0];
  return task ? { task } : { why: `the fix task was not filed: ${said.slice(0, 200)}` };
}

/** Creates the P0 fix task and its handoff with the failure text and the log excerpt. { task, handoffFile } or { task: null, why }. */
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
    const r = addFixTask(root, engine, title);
    if (!r.task) return { task: null, why: r.why };
    taskId = r.task;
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
      msg: `${taskId} (P0) filed for ${cleanTests.length} red test(s): the bisect is over budget (${range})`.slice(0, 600),
      meta: { engine, task: taskId, tests: cleanTests.slice(0, 20), from, tip, estimatedBisectMin, maxMin, rule: BISECT_OVER_BUDGET_RULE },
    });
  } catch (e) { process.stderr.write(`[bisect-budget] no event for ${taskId}: ${e.message}\n`); }
  return { task: taskId, title, handoffFile: handoffRel, logFile: logExcerpt ? logRel : null, dossier };
}
