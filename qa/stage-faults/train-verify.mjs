/** qa/stage-faults/train-verify.mjs — one planted fault for each stage that judges a red run's failing tests (judgeRun). */
import fs from 'node:fs';
import path from 'node:path';
import { judgeRun } from '../../harness/pipelines/train-verify/core.mjs';

const TEST = 'Fishing.Tests.Bites';

export function faults({ tmp }) {
  let n = 0;
  /** The stage rows, from the run's record, of a red with these failing tests; TEST is the one quarantined name. */
  const judge = ({ failures = [TEST], text = 'Failed: 1' } = {}) => () => {
    const root = path.join(tmp, `s${n += 1}`);
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.writeFileSync(path.join(root, 'studio', 'game.json'), '{}');
    const r = judgeRun({ root, engine: 'unity', train: 'tr-1', stage: 'play', failures, names: [TEST], text, emit: () => {} });
    return JSON.parse(fs.readFileSync(r.record, 'utf8')).stages;
  };
  return [
    { stage: 'names', what: 'a red that names no failing test', says: /names no failing test/,
      bad: judge({ failures: [] }), good: judge() },
    { stage: 'judge', what: 'a failing test that is on no list', says: /on no list: Shop\.Tests\.Buys/,
      bad: judge({ failures: [TEST, 'Shop.Tests.Buys'], text: 'Failed: 2' }), good: judge() },
    { stage: 'whole-list', what: 'a run that counted more failures than it named', says: /did not name/,
      bad: judge({ text: 'Failed: 3' }), good: judge() },
  ];
}
