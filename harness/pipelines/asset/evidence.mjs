/**
 * harness/pipelines/asset/evidence.mjs — what the asset record must be able to say about a file, however it was made:
 *   source       where it came from (the ledger row's source or madeBy); for an AI-made one the terms it was made under
 *   styleLock    the id of the style lock it was made to, when the studio has one: "styleLock" in <name>.asset.json or the row
 *   lookReview   for a model, whether somebody looked at it (harness/asset-review.mjs): the state must be known here;
 *                task done itself waits for a look that is still due
 * A row that intake never stamped was recorded before evidence existed: what it lacks is a warning, not a failure.
 */
import path from 'node:path';
import { isModel, underPaths } from '../../asset-gate.mjs';
import { readJson } from '../../fsafe.mjs';
import { PREPROD_STORYBOARDS_REL, STYLE_LOCK_REL } from '../../storyboard.mjs';

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const sidecarOf = (rel) => `${rel.slice(0, -path.extname(rel).length)}.asset.json`;
/** The frames a style lock is made of are not made to it. */
const isLockFrame = (rel) => underPaths(rel, [STYLE_LOCK_REL, PREPROD_STORYBOARDS_REL]);

function lookOf(rel, { gate, cfg }) {
  if (!isModel(rel)) return 'not required: not a model';
  if (!gate) return '';
  if (!gate.review?.required) return 'not required: the look review is off';
  const item = (gate.review.items || []).find((it) => it.model === rel);
  if (item) return item.state === 'none' ? 'not asked yet' : item.state;
  if ((gate.failures || []).length) return 'waits for the failed checks';
  return cfg.previewRequired ? '' : 'not required: assets.previewRequired is false and there is no preview';
}

/**
 * One file's evidence: { file, source, terms, styleLock, lookReview, legacy, missing: [{ field, why, fix }] }.
 * lock: readStyleLock's answer; gate: runAssetGate's result (null when it did not finish).
 */
export function evidenceOf(rel, { root, row, lock, gate, cfg }) {
  const side = readJson(path.join(root, sidecarOf(rel)), null);
  const lockId = lock?.frames?.length && !isLockFrame(rel) ? text(lock.lookRubricId) : '';
  const out = { file: rel, source: text(row.source) || text(row.madeBy), terms: text(row.generated?.terms) || null,
    styleLock: text(side?.styleLock) || text(row.styleLock) || null, lookReview: lookOf(rel, { gate, cfg }),
    legacy: !row.intake, missing: [] };
  const need = (field, why, fix) => out.missing.push({ field, why, fix });
  if (row.generated && !out.terms) {
    need('generation terms', 'its row says it is AI-made and not under which terms',
      `record it again with --generated "<tool>:<model>" --terms "<plan or terms>" (npm run asset -- add ${rel})`);
  } else if (!row.generated && !out.source) {
    need('source', 'its row does not say where it came from or who made it',
      `record it again with --source "<where from>" or --made-by <who> (npm run asset -- add ${rel} --use game)`);
  }
  if (lockId && !out.styleLock) {
    need('style-lock id', `the studio's look is locked (${lockId}) and nothing says the asset was made to it`,
      `check it against the locked frames, then write "styleLock": "${lockId}" in ${sidecarOf(rel)}`);
  } else if (lockId && out.styleLock !== lockId) {
    need('style-lock id', `it was made to ${out.styleLock}, and the look is now locked as ${lockId}`,
      `check it against the frames locked now, then write "styleLock": "${lockId}" in ${sidecarOf(rel)}`);
  }
  if (!out.lookReview) {
    need('look review', 'the gate did not say whether anybody looked at it',
      'read the other failures: the review is asked for once the gate runs to its end');
  }
  return out;
}
