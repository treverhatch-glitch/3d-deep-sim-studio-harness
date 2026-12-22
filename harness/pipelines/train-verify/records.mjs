/**
 * harness/pipelines/train-verify/records.mjs — keeps .studio/records/train-verify/ small: the judge calls it after each
 * record it writes, so no sweep has to know this folder. The newest KEEP_PER_TRAIN records of the train at hand stay,
 * and the newest KEEP_ALL of all trains.
 */
import fs from 'node:fs';
import path from 'node:path';

export const KEEP_PER_TRAIN = 20;
export const KEEP_ALL = 400;

/** dir: the records folder; prefix: "<train>-". Returns how many files went; a file that cannot be removed is said. */
export function pruneRecords(dir, prefix, { perTrain = KEEP_PER_TRAIN, all = KEEP_ALL } = {}) {
  let gone = 0;
  try {
    const names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
    const mine = names.filter((n) => n.startsWith(prefix));
    if (mine.length <= perTrain && names.length <= all) return 0;
    const age = (n) => ({ n, at: fs.statSync(path.join(dir, n)).mtimeMs });
    const past = (list, keep) => list.map(age).sort((a, b) => b.at - a.at).slice(keep).map((x) => x.n);
    for (const n of new Set([...past(mine, perTrain), ...past(names, all)])) { fs.rmSync(path.join(dir, n), { force: true }); gone += 1; }
  } catch (e) { process.stderr.write(`[train-verify] old records were not removed: ${e.message}\n`); }
  return gone;
}
