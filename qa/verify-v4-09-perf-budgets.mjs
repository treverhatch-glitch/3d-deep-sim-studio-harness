#!/usr/bin/env node
/**
 * qa/verify-v4-09-perf-budgets.mjs — the perf stage of the visual pipeline: each budget by quality preset, the machine it
 * is held against, figures that could not be measured, and a real engine train whose landed build is over a budget (a
 * stand-in player, qa/pipeline-probes/visual-qa.mjs). "structure" ids read C# as text only: nothing here compiles it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import perf, { PERF_BUDGETS, PERF_METRICS } from '../harness/config-schemas/perf.mjs';
import { perfFacts, perfVerdict } from '../harness/pipelines/visual-qa/perf-budgets.mjs';
import { landOne, landStudio, putPlayer } from './pipeline-probes/visual-qa.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let [passed, total] = [0, 0];
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${JSON.stringify(detail)}`.slice(0, 1600));
};
const machine = (preset) => ({ derivedEnvelope: { recommendedQualityPreset: preset } });
const win = ({ p95 = 8, calls = 90, setPass = 20, textureMb = 100, gc = 2, frames = 60 } = {}) => ({ frames, frameMs: { p95 }, gcAllocKbPerFrame: gc,
  memory: { textureMb }, draw: { calls, setPass } });
const sample = (o, n = 4) => ({ ok: true, windows: Array.from({ length: n }, () => win(o)) });
const judge = (s, game = {}, m = 'standard') => perfVerdict({ sample: s, game, machine: machine(m) });

function rules() {
  ok('V409-01: a steady run inside every budget passes', !judge(sample()).problems.length, judge(sample()));
  const over = { p95FrameMs: { p95: 17 }, drawCalls: { calls: 1501 }, setPassCalls: { setPass: 201 }, textureMb: { textureMb: 2049 }, gcKbPerFrame: { gc: 17 } };
  const red = Object.entries(over).map(([k, o]) => [k, judge(sample(o)).problems]);
  ok('V409-02: one figure over its budget is refused, for each of the five figures, and by name', red.length === Object.keys(PERF_METRICS).length
    && red.every(([k, p]) => p.length === 1 && p[0].startsWith(PERF_METRICS[k]) && /of standard/.test(p[0])), red);
  const s = sample({ calls: 400 });
  const own = judge(s, { assets: { qualityPreset: 'mobile-light' } }, 'high');
  ok('V409-03: with no preset of its own the game is held to what the machine is good for; its own preset wins',
    judge(s, {}, 'mobile-light').problems.length === 1 && !judge(s, {}, 'high').problems.length && own.data.preset === 'mobile-light' && own.problems.length === 1, own);
  const set = { perf: { budgets: { standard: { drawCalls: 50 } } } };
  ok('V409-04: perf.budgets.<preset> replaces one figure and leaves the others', /90 is over the 50/.test(judge(sample(), set).problems.join())
    && judge(sample({ gc: 17 }), set).problems.length === 2, judge(sample(), set));
  const blind = judge({ ok: true, windows: [win(), { ...win(), draw: null }, win()] });
  const old = judge({ ok: true, windows: sample().windows.map((w) => ({ ...w, memory: {}, draw: { calls: 90 } })) });
  ok('V409-05: a figure the player could not measure is refused; one an older bridge does not know is a warning',
    blind.problems.length === 2 && blind.problems.every((p) => /could not be measured/.test(p)) && !old.problems.length && old.warnings.length === 2, { blind, old });
  const none = [null, sample({ frames: 5 }), { ok: true }, { ok: false, error: 'perf is not started (op start first)' }].map((x) => judge(x).problems.length);
  ok('V409-06: no sample, too few frames and a failed probe are refused; a bridge without the command is a warning', none.join() === '1,1,1,1'
    && !judge({ ok: false, error: 'unknown command perf' }).problems.length, none);
  const heavy = judge(sample({ p95: 30, calls: 9000 }), { assets: { qualityPreset: 'best-graphics' } }, 'standard');
  ok('V409-07: a machine too light for the preset does not judge the frame time, and still judges what is drawn',
    heavy.problems.length === 1 && /^draw calls/.test(heavy.problems[0]) && /machine good for standard/.test(heavy.warnings.join()), heavy);
  const spike = { ok: true, windows: [win({ p95: 400, gc: 9000 }), win(), win({ gc: 40 }), win()] };
  const start = { ok: true, windows: [win({ p95: 400, gc: 9000 }), win(), win()] };
  ok('V409-08: an allocation spike in one steady window is found; the start-up window is not steady play',
    judge(spike).problems.length === 1 && !judge(start).problems.length && perfFacts(spike).metrics.gcKbPerFrame === 40, judge(spike));
  const bad = perf.validate({ perf: { x: 1, budgets: { ultra: {}, high: { drawCalls: 0, fps: 3 } } } });
  ok('V409-09: the settings are checked: an unknown key, preset or figure and a budget of 0 are named', bad.length === 4
    && !perf.validate({ perf: { budgets: { high: { drawCalls: 10 } } } }).length, bad);
}

async function train() {
  const seen = [];
  for (const o of [{ calls: 99999 }, {}]) {
    const l = landStudio(ROOT, { game: { assets: { qualityPreset: 'standard' } } });
    try {
      putPlayer(ROOT, path.join(l.builds, 'gate-1'), { perf: sample(o) });
      seen.push(await landOne(l));
    } finally { l.end(); }
  }
  const stage = (r) => r.record?.stages.find((s) => s.id === 'perf');
  const said = seen.map((r) => ({ verdict: r.verdict, perf: stage(r), alerts: r.alerts, text: r.text }));
  ok('V409-10: after a real landing, with no setting, a build over a budget is a red record and an alert, and the train has landed',
    seen[0].train?.landed?.join() === 'T-901' && stage(seen[0])?.status === 'fail' && /draw calls 99999/.test(seen[0].alerts.join()), said[0]);
  ok('V409-11: the same landing within the budgets passes, with the figures in the record', stage(seen[1])?.status === 'pass' && stage(seen[1]).data.drawCalls === 90, said[1]);
}

function structure() {
  const read = (f) => fs.readFileSync(path.join(ROOT, 'engine/_unity/Assets', f), 'utf8');
  const cs = read('Tests/PlayMode/StudioPerfBudgetTests.cs');
  const rows = Object.fromEntries([...cs.matchAll(/\{ "([\w-]+)", new\[\] \{ ([\d., ]+) \} \}/g)].map((m) => [m[1], m[2].split(',').map(Number)]));
  ok('V409-12-structure: StudioPerfBudgetTests.cs has the budgets of the settings file (text only: not compiled)',
    JSON.stringify(rows) === JSON.stringify(Object.fromEntries(Object.entries(PERF_BUDGETS).map(([k, v]) => [k, Object.values(v)]))), rows);
  const bridge = read('Game/StudioBridge.Perf.cs');
  ok('V409-13-structure: the bridge\'s sample has set-pass calls and texture memory (text only: not compiled)',
    /Field\("setPass", x\.SetPass\)/.test(bridge) && /Field\("textureMb", x\.TextureMb\)/.test(bridge) && /"SetPass Calls Count"/.test(bridge));
}

try { rules(); await train(); structure(); } catch (err) { ok('V409-99: the script runs to its end', false, err.stack); }
console.log(`V4-09 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
