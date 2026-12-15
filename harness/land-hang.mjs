/**
 * A land run that hangs, caught by the train's own watcher (harness/land-watch.mjs reads it at every look). Two rules:
 * stalled: the log has not grown for stallMin minutes; no-progress: the log grows, but no new line matches
 * engines.<x>.progress.pattern for quietMin minutes. Limits are divided by the game speed (h.scale), never under 1 minute.
 * Pure: no file or process access. hangOf(cfg), hangStart(t0), hangLook(state, { now, added, text }, h) -> { state, hit }.
 */
import { KIND_CAT, retryPlan } from './infra-red.mjs';

const MIN = 60000;
const num = (n, d) => (Number(n) > 0 ? Number(n) : d);
const round2 = (x) => Math.round(x * 100) / 100;

/** engines.<x>.progress: { pattern, stallMin 10, quietMin 15 }. Not an object: the defaults, no pattern. A bad regex: no pattern. */
export function hangOf(cfg) {
  const p = cfg?.progress && typeof cfg.progress === 'object' && !Array.isArray(cfg.progress) ? cfg.progress : {};
  let pattern = null;
  if (typeof p.pattern === 'string' && p.pattern) {
    try { pattern = new RegExp(p.pattern); } catch { pattern = null; }
  }
  return { pattern, stallMin: num(p.stallMin, 10), quietMin: num(p.quietMin, 15) };
}

export const HANG_RULES = ['stalled', 'no-progress'];
/** Is this watcher hit one of the hang rules (the machine's, never a test's or a lane's)? */
export const isHang = (hit) => HANG_RULES.includes(hit?.rule);

/**
 * The machine's failures a train answers with exactly one more start: a hung run, the graphics device, a native crash,
 * the test host (crashed, or a run cut short with no failed test) and the machine (sleep, a reaper). The decision is
 * infra-red.mjs retryPlan's, the one rule for every infra red.
 */
export const ONE_RETRY_KINDS = ['hung', 'gpu', 'crash', 'testhost', 'host'];
// The kinds retried before engines.<x>.infraRetry existed: its false keeps their one retry and stops the others at once.
const FIRST_KINDS = ['hung', 'gpu', 'crash'];
const KIND_WORDS = { hung: 'the run hung', gpu: 'the graphics device failed', crash: 'the editor crashed',
  testhost: 'the test host crashed or cut the run short', host: 'the machine ended the run' };

/**
 * What a train does with such a run: started once more at once, alone; a second one in the same train stops there with
 * the label "infrastructure", the lanes stay queued and nobody is blamed. enabled: engines.<x>.infraRetry !== false.
 * { step: none | retry | stop, why, label?, cat?, concurrency? }.
 */
export function hangStep({ kind = null, retried = false, enabled = true } = {}) {
  if (!ONE_RETRY_KINDS.includes(kind)) return { step: 'none', why: '' };
  const w = KIND_WORDS[kind];
  const cat = KIND_CAT[kind];
  const plan = retryPlan({ cat, retried, enabled: enabled || FIRST_KINDS.includes(kind) });
  const once = `${w} (the machine, not a lane): it is started once more`;
  if (plan.retry) return { step: 'retry', cat, concurrency: plan.concurrency, why: once };
  const why = retried ? `${w} again after one more start: the lanes stay queued, nobody is blamed (infrastructure)`
    : `${w} (the machine, not a lane; engines.<x>.infraRetry false: no retry): the lanes stay queued, nobody is blamed (infrastructure)`;
  return { step: 'stop', label: plan.label, cat, why };
}

export const hangStart = (t0) => ({ lastBytesAt: t0, lastProgressAt: t0 });

/** One look. added: bytes added since the last look; text: the added text. h: hangOf(...) plus scale (game speed, > 1). */
export function hangLook(state, { now, added = 0, text = '' } = {}, h = {}) {
  const pattern = h.pattern instanceof RegExp ? h.pattern : null;
  let { lastBytesAt, lastProgressAt } = state;
  if (added > 0) {
    lastBytesAt = now;
    if (!pattern || String(text).split(/\r?\n/).some((l) => pattern.test(l))) lastProgressAt = now;
  }
  const next = { lastBytesAt, lastProgressAt };
  // Game speed: the limits shrink by the speed, never below 1 minute and never longer than configured.
  const k = Number(h.scale) > 1 ? Number(h.scale) : 1;
  const stallBase = num(h.stallMin, 10); const quietBase = num(h.quietMin, 15);
  const lim = (base) => Math.min(base, Math.max(1, base / k)) * MIN;
  if (now - lastBytesAt >= lim(stallBase)) {
    const minutes = (now - lastBytesAt) / MIN;
    const why = `the log has not grown for ${Math.round(minutes)} min (engines.<x>.progress.stallMin ${stallBase})`;
    return { state: next, hit: { rule: 'stalled', minutes: round2(minutes), why } };
  }
  if (pattern && now - lastProgressAt >= lim(quietBase)) {
    const minutes = (now - lastProgressAt) / MIN;
    const why = `no new line matched engines.<x>.progress.pattern for ${Math.round(minutes)} min (quietMin ${quietBase})`;
    return { state: next, hit: { rule: 'no-progress', minutes: round2(minutes), why } };
  }
  return { state: next, hit: null };
}
