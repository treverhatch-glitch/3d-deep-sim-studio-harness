/**
 * qa/stage-faults/visual-qa.mjs — one planted fault for each stage of the pipeline a landing is looked at with (runVisual).
 * The player, the machine's figures and the judge's answer file are stand-ins. plan has none: it refuses nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { runVisual } from '../../harness/pipelines/visual-qa/core.mjs';
import { encodePng } from '../../harness/png.mjs';
import { tone } from '../pipeline-probes/audio.mjs';
import { landStudio, putPlayer } from '../pipeline-probes/visual-qa.mjs';

const REPORT = '.studio/gates/unity-visual-capture.json';
const MACHINE = { player: { headroom: () => ({ availRamGb: 64, commitHeadroomGb: 64 }) },
  hardware: () => ({ derivedEnvelope: { recommendedQualityPreset: 'standard' } }) };

export function faults({ root, tmp }) {
  let landed = null;
  let made = 0;
  /** One engine repo with a queued lane for all the runs, removed when the process ends. */
  const repo = () => {
    if (!landed) {
      landed = landStudio(root);
      process.once('exit', landed.end);
    }
    return landed;
  };
  /** A studio of its own; with a build, its stand-in player behaves as `how` says. */
  const studio = ({ game = {}, how = {}, build = true, files = {} } = {}) => {
    const dir = path.join(tmp, `s${made += 1}`);
    const builds = path.join(dir, 'builds');
    const put = (rel, v) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), Buffer.isBuffer(v) || typeof v === 'string' ? v : JSON.stringify(v));
    };
    put('studio/game.json', { assets: { qualityPreset: 'standard' }, ...game, engines: { unity: { builds: { dir: builds } } } });
    put('studio/world/visual-presets.json', fs.readFileSync(path.join(root, 'studio', 'world', 'visual-presets.json')));
    for (const [rel, v] of Object.entries(files)) put(rel, v);
    if (build) putPlayer(root, path.join(builds, 'gate-1'), how);
    return { dir, put };
  };
  /** The stage rows of one landing in `s`. Events go to a file under tmp; alerts, notices and fix tasks go nowhere. */
  const look = async (s, request = {}, more = {}) => {
    const was = process.env.AGENT_EVENTS_FILE;
    process.env.AGENT_EVENTS_FILE = path.join(tmp, 'events.jsonl');
    try {
      const l = repo();
      const req = { adapter: 'unity', project: '', repo: l.repo, to: l.head, verdict: 'green', lanes: [{ task: 'T-1' }],
        graphics: ['Assets/Art/hull.mat'], sound: [], ...request };
      const deps = { ...MACHINE, alert: () => {}, notice: () => {}, tasks: { addTask: () => ({ id: 'T-100' }) },
        bless: { emit: () => {}, spool: () => {} } };
      const r = await runVisual(req, { root: s.dir, engine: 'unity', train: 'tr-1', out: path.join(s.dir, 'out'), deps, ...more });
      return r.stages;
    } finally {
      if (was === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = was;
    }
  };
  const run = (opts, request, more) => () => look(studio(opts), request, more);

  /** The studio's own capture of the landed commit, with a picture file that the report names or does not. */
  const ownReport = (named) => async () => {
    const rgba = new Uint8Array(64 * 36 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 37) % 251));
    const preset = { preset: 'a', frameFiles: named ? ['a.png'] : [] };
    const report = { commit: repo().head, tier: 'full', presets: [preset] };
    const files = { [REPORT]: report, '.studio/gates/a.png': encodePng({ width: 64, height: 36, rgba }) };
    return look(studio({ build: false, files }));
  };
  /** A graphics lane whose look the judge passed; `files` are what the studio has before the run. */
  const blessed = (files) => async () => {
    const judge = { scores: { hall: { score: 9 } }, asserts: [{ name: 'hall scores at least 6', pass: true }] };
    const s = studio({ files: { 'judge.json': judge, ...files } });
    return look(s, { lanes: [{ task: 'T-1', lookRubricId: 'look' }] }, { judgeResults: path.join(s.dir, 'judge.json') });
  };
  const mix = (files) => run({ build: false, files: { 'studio/audio/bus-targets.json':
    fs.readFileSync(path.join(root, 'studio', 'audio', 'bus-targets.json')), ...files } },
  { graphics: [], sound: ['Assets/Audio/a.wav'] });
  const captures = { '.studio/audio-captures/default.wav': tone(0.5), '.studio/audio-captures/duck.wav': tone(0.1) };
  const budget = (drawCalls) => run({ game: { visual: { budgets: { default: { drawCalls } } } } });
  const sample = (calls) => ({ ok: true, windows: Array.from({ length: 4 }, () => ({ frames: 60, frameMs: { p95: 8 },
    gcAllocKbPerFrame: 2, memory: { textureMb: 100 }, draw: { calls, setPass: 20 } })) });
  const stacked = ['Play', 'Quit'].map((name) => ({ name, rect: [500, 300, 200, 60] }));

  return [
    { stage: 'tour', what: 'a landing with no build to take pictures of', says: /no build/, bad: run({ build: false }), good: run() },
    { stage: 'shots', what: 'a capture report that names no picture', says: /NO_PICTURES/, bad: ownReport(false), good: ownReport(true) },
    { stage: 'pixels', what: 'a frame with error-shader magenta', says: /magenta/,
      bad: run({ how: { frames: 'magenta' } }), good: run() },
    { stage: 'budgets', what: 'more draw calls in the tour than the budget', says: /draw calls 90 is over/,
      bad: budget(50), good: budget(500) },
    { stage: 'bless', what: 'a golden folder that cannot be written', says: /the bless failed/,
      bad: blessed({ '.studio/visual/golden': 'a file where the folder has to be' }), good: blessed({}) },
    { stage: 'capture', what: 'a changed sound with no captured mix', says: /no captured WAV/, bad: mix({}), good: mix(captures) },
    { stage: 'smoke', what: 'a player that logs an exception', says: /NullReferenceException/,
      bad: run({ how: { log: ['NullReferenceException: no hull'] } }), good: run() },
    { stage: 'perf', what: 'a running player over its draw call budget', says: /draw calls 99999/,
      bad: run({ how: { perf: sample(99999) } }), good: run({ how: { perf: sample(90) } }) },
    { stage: 'rubric', what: 'two buttons on top of each other', says: /uiHudLegibility/,
      bad: run({ how: { buttons: stacked } }), good: run() },
  ];
}
