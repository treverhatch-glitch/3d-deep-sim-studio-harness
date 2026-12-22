/**
 * harness/pipelines/visual-qa/perf-budgets.mjs — the perf stage: what the running player costs, from the sample the smoke
 * run leaves (the bridge's perf answer: windows of frame times, draw and set-pass calls, texture memory, managed
 * allocation), against perf.budgets.<quality preset> of studio/game.json (harness/config-schemas/perf.mjs). Engine-agnostic.
 *   perfFacts(sample)           the figures of the steady windows: the first window is the start-up and is left out
 *   perfVerdict({ sample, game, machine })   { problems, warnings, data }
 * A figure the player could not measure fails its budget. One the player does not know at all (an older bridge) is a
 * warning. A machine too light for the game's preset cannot judge its frame time: over budget is a warning there.
 */
import path from 'node:path';
import { PERF_BUDGETS, PERF_METRICS } from '../../config-schemas/perf.mjs';
import { presetOf } from '../../config-schemas/quality.mjs';
import { readJson } from '../../fsafe.mjs';
import { hardwareProfile } from '../../hardware-profile.mjs';
import { r1 } from '../../helpers.mjs';

/** Fewer frames than this in the steady windows say nothing about a 95th percentile. */
const MIN_FRAMES = 60;
/** How heavy a preset is on the machine, lightest first. */
const WEIGHT = ['pixel-crisp', 'mobile-light', 'standard', 'high', 'best-graphics'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The highest value of the windows; null when one of them has none, undefined when no window has the field. */
function worst(windows, pick) {
  const all = windows.map(pick);
  if (all.every((v) => v === undefined)) return undefined;
  return all.every(isNum) ? Math.max(...all) : null;
}

/** { frames, metrics: { <PERF_METRICS key>: number | null (not measured) | undefined (this bridge does not send it) } } */
export function perfFacts(sample) {
  const all = Array.isArray(sample?.windows) ? sample.windows : [];
  const steady = all.length > 1 ? all.slice(1) : all;
  const draw = (k) => (w) => (w.draw === null ? null : w.draw?.[k]);
  return { frames: steady.reduce((n, w) => n + (Number(w.frames) || 0), 0), metrics: {
    p95FrameMs: worst(steady, (w) => w.frameMs?.p95), drawCalls: worst(steady, draw('calls')), setPassCalls: worst(steady, draw('setPass')),
    textureMb: worst(steady, (w) => w.memory?.textureMb), gcKbPerFrame: worst(steady, (w) => w.gcAllocKbPerFrame) } };
}

/** The preset the game is held to, and the one this machine is good for. */
export function presetInForce(game, machine) {
  const good = machine?.derivedEnvelope?.recommendedQualityPreset || 'standard';
  const own = game?.assets?.qualityPreset || game?.dimension === '2d';
  return { preset: own ? presetOf(game) : good, machine: good };
}

export function perfVerdict({ sample, game = {}, machine = null }) {
  const { preset, machine: good } = presetInForce(game, machine);
  const budget = { ...PERF_BUDGETS[preset], ...game?.perf?.budgets?.[preset] };
  const data = { preset, machine: good };
  if (!sample) return { problems: ['the player gave no perf sample'], warnings: [], data };
  if (sample.ok === false) {
    const old = /unknown command|not in this build's caps/.test(sample.error || '');
    const said = `the player's perf probe said: ${sample.error || 'no reason'}`;
    return { problems: old ? [] : [said], warnings: old ? [said] : [], data };
  }
  const { frames, metrics } = perfFacts(sample);
  if (frames < MIN_FRAMES) return { problems: [`${frames} steady frame(s) were sampled, ${MIN_FRAMES} are needed`], warnings: [], data };
  const problems = [];
  const warnings = [];
  for (const [k, words] of Object.entries(PERF_METRICS)) {
    const v = metrics[k];
    const limit = budget[k];
    if (v === undefined) warnings.push(`${words} not measured: this project's bridge does not send it`);
    else if (v === null) problems.push(`${words} could not be measured (budget ${limit} of ${preset})`);
    else if (v > limit) {
      const light = k === 'p95FrameMs' && WEIGHT.indexOf(good) < WEIGHT.indexOf(preset);
      const over = `${words} ${r1(v)} is over the ${limit} of ${preset}`;
      if (light) warnings.push(`${over}, on a machine good for ${good}: not judged here`);
      else problems.push(over);
    }
  }
  return { problems, warnings, data: { ...data, frames, ...metrics } };
}

/** The stage's run: a red is also a check of the smoke report, which is what the fix tasks are filed from. */
export function perfStage(c) {
  const game = readJson(path.join(c.root, 'studio', 'game.json'), null) || {};
  const machine = (c.deps?.hardware || hardwareProfile)({ root: c.root });
  const { problems, warnings, data } = perfVerdict({ sample: c.smoke.perf, game, machine });
  const why = problems.join('; ');
  c.smoke.checks.push({ id: 'perf', ok: !problems.length, why: why || `within the budgets of ${data.preset}` });
  return { ok: !problems.length, why, ...(warnings.length ? { warn: warnings } : {}), data };
}

/** Is there a sample to judge? Only the bridge can be asked for one: a release player has none. */
export function perfApplies(c) {
  if (!c.smoke || c.smoke.skipped || c.smoke.kind === 'refused') return 'the player was not run';
  return c.smoke.contract === 'bridge' || 'a release build gives no perf sample';
}
