/**
 * harness/visual-budgets.mjs — the frame-time, draw-call and texture-memory budgets of a full (FullVisual) capture.
 * Pure: no file, no engine. The studio's post-land capture step writes the capture report (docs/TWO-PHASE-LANDING.md,
 * "Visual QA after landing"); the harness only judges it. Only a full capture is judged: any other tier is skipped.
 * On a full capture it fails closed: no report, a budgeted preset or metric not measured, a value that is not a number,
 * or a value over budget is a problem. A preset with no budget and no default is a warning (unbudgeted), never a pass.
 */

export const METRICS = Object.freeze({ p95FrameMs: 'p95 frame ms', drawCalls: 'draw calls', textureVramMB: 'texture VRAM MB' });
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The p95 of a list of numbers by nearest rank (the value at rank ceil(0.95 n) of the sorted list), or null. */
export function p95(values) {
  const xs = (Array.isArray(values) ? values : []).filter(isNum).sort((a, b) => a - b);
  if (!xs.length) return null;
  return xs[Math.ceil(0.95 * xs.length) - 1];
}

/**
 * One preset's measurements: { p95FrameMs, drawCalls, textureVramMB } with a number, null (not measured) or
 * { bad: "<why>" } (given, but not a number). Frame times win over a stated p95FrameMs: the p95 is computed exactly.
 */
export function measuresOf(entry) {
  const out = { p95FrameMs: null, drawCalls: null, textureVramMB: null };
  if (Array.isArray(entry.frames)) {
    const ms = entry.frames.map((f) => (isObj(f) ? f.ms : f));
    out.p95FrameMs = ms.length && ms.every(isNum) ? p95(ms) : { bad: 'frames[].ms holds a value that is not a number' };
  } else if (entry.p95FrameMs !== undefined) out.p95FrameMs = isNum(entry.p95FrameMs) ? entry.p95FrameMs : { bad: 'not a number' };
  const dc = entry.drawCalls;
  if (isObj(dc)) {
    const v = dc.max !== undefined ? dc.max : dc.p95;
    out.drawCalls = isNum(v) ? v : { bad: 'drawCalls.max (or .p95) is not a number' };
  } else if (dc !== undefined) out.drawCalls = isNum(dc) ? dc : { bad: 'not a number' };
  if (entry.textureVramMB !== undefined) out.textureVramMB = isNum(entry.textureVramMB) ? entry.textureVramMB : { bad: 'not a number' };
  return out;
}

/** The budget of a preset: its own entry, else `default`, else null. { budget, from } */
export function budgetOf(budgets, preset) {
  const b = isObj(budgets) ? budgets : {};
  if (isObj(b[preset])) return { budget: b[preset], from: preset };
  if (isObj(b.default)) return { budget: b.default, from: 'default' };
  return { budget: null, from: null };
}

/** The preset entries of a report: report.presets as a list, or as an object keyed by preset name. */
export function presetsOf(report) {
  const p = report?.presets;
  if (Array.isArray(p)) return p.filter(isObj).map((e) => ({ ...e, preset: String(e.preset || '') }));
  if (isObj(p)) return Object.entries(p).filter(([, e]) => isObj(e)).map(([k, e]) => ({ ...e, preset: k }));
  return [];
}

/** One preset against its budget: pushes problems and checked rows. */
function judgePreset(entry, budget, from, problems, checked) {
  const got = measuresOf(entry);
  for (const [k, words] of Object.entries(METRICS)) {
    if (budget[k] === undefined || budget[k] === null) continue;
    const limit = budget[k];
    if (!isNum(limit)) { problems.push(`preset ${entry.preset}: the ${words} budget (${from}) is not a number`); continue; }
    const v = got[k];
    if (v === null) { problems.push(`preset ${entry.preset}: no ${words} measured (budget ${limit})`); continue; }
    if (isObj(v)) { problems.push(`preset ${entry.preset}: ${words} is ${v.bad} (budget ${limit})`); continue; }
    const ok = v <= limit;
    checked.push({ preset: entry.preset, metric: k, measured: v, budget: limit, from, ok });
    if (!ok) problems.push(`preset ${entry.preset}: ${words} ${v} is over its budget ${limit}${from === 'default' ? ' (default)' : ''}`);
  }
}

/**
 * Judge a capture report against studio/game.json visual.budgets. tier: the capture's tier ("full" is a FullVisual
 * capture). { ok, problems, warnings, checked: [{ preset, metric, measured, budget, from, ok }] } or, for any other
 * tier, { ok: true, skipped }.
 */
export function checkVisualBudgets({ report, budgets, tier } = {}) {
  if (tier !== 'full') return { ok: true, skipped: 'not a full capture', problems: [], warnings: [], checked: [] };
  const problems = [];
  const warnings = [];
  const checked = [];
  if (!isObj(report)) {
    return { ok: false, problems: ['no capture report for this full capture: the budgets cannot be proven'], warnings, checked };
  }
  const entries = presetsOf(report);
  if (!entries.length) problems.push('the capture report names no preset');
  const seen = new Set();
  for (const e of entries) {
    if (!e.preset) { problems.push('a capture report entry has no preset name'); continue; }
    seen.add(e.preset);
    const { budget, from } = budgetOf(budgets, e.preset);
    if (!budget) { warnings.push(`preset ${e.preset} is unbudgeted: set visual.budgets.${e.preset} or visual.budgets.default`); continue; }
    judgePreset(e, budget, from, problems, checked);
  }
  for (const name of Object.keys(isObj(budgets) ? budgets : {})) {
    if (name !== 'default' && !seen.has(name)) problems.push(`preset ${name} has a budget but the capture report does not measure it`);
  }
  return { ok: problems.length === 0, problems, warnings, checked };
}
