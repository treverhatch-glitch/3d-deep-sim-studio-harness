/**
 * harness/engines/threejs/editor.mjs — checking, testing and building a Three.js game, for harness/engines/editor.mjs.
 * There is no editor: Node, a compiler and a browser do it.
 */
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { mainRoot } from '../../main-root.mjs';
import { runTool } from './deps.mjs';
import { TUNING, version } from './layout.mjs';
import { build, playTests, TARGETS } from './play.mjs';
import { nodeTests, play, ready, sim } from './rules.mjs';
import { purity, stage } from './statics.mjs';

const settings = (root) => readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.threejs || {};
const LIMIT_MIN = 30;

/** The compiler reads the whole game: a wrong type is a finding before anything starts. */
function types({ dir, log }) {
  const r = runTool(dir, 'tsc', ['--noEmit', '--pretty', 'false'], { log });
  if (r.why) return { ran: false, results: [], why: r.why };
  const found = `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).filter((l) => /error TS\d+/.test(l));
  if (r.status !== 0 && !found.length)
    return { ran: false, results: [], why: `the compiler ended with ${r.error?.code || `exit ${r.status}`}` };
  return { ran: true, ok: !found.length, why: found[0] || '', results: [{ id: 'types', problems: found.slice(0, 20) }] };
}

const NAMES = Object.freeze({ edit: 'Node', play: 'Browser' });
function run(dir, platform, { heavyRoot, log = () => {}, extraArgs = [] } = {}) {
  if (platform === NAMES.play) return playTests(dir, { heavyRoot, log });
  if (extraArgs.length) return { ok: false, problems: ['a test of a Three.js game cannot be left out by name'] };
  const r = nodeTests(dir, 'tests/unit', { log });
  const { total, passed, skipped, failed, failures } = r;
  return { ok: r.ok, results: { total, passed, skipped, failed, failures: failures.map((name) => ({ name })) }, problems: r.problems };
}

export const editor = Object.freeze({
  version,
  rules: { ready, plays: () => '', play, tuning: TUNING },
  sim,
  tests: { run, names: NAMES, plan: () => ({ run: [NAMES.edit, NAMES.play] }), allowEmpty: () => false },
  heavy: 'browser',
  build,
  outputOf: (target) => TARGETS[target] || TARGETS.web,
  statics: {
    stage: (dir, { root = mainRoot() } = {}) => stage(dir, { allowed: settings(root).packages || {} }),
    config: () => ({ dimension: '3d', game: {} }),
    purity,
    drift: () => null,
  },
  validators: types,
  limitMin: LIMIT_MIN,
  service: async () => ({ startEditor: null, checkBranch: null }),
  warm: null,
});
