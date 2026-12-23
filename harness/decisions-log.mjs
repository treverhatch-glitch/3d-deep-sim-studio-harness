/**
 * harness/decisions-log.mjs — who decided what for the studio, one line each in studio/decisions.jsonl: an approval, a release, a
 * switch. as: the authority it was made under (person, beta mode, a permission line an agent recorded).
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { actId } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';

const file = (root) => path.join(root, 'studio', 'decisions.jsonl');
export const asOf = (x = {}) =>
  x.standIn || x.via === 'beta' ? 'beta' : x.permission ? 'permission' : 'person';
export const asCaller = (d, env = process.env) => (d?.via === 'person' && !env.STUDIO_LOCK_OWNER ? 'person' : asOf(d || {}));
export function logDecision({
  action,
  subject = null,
  by,
  as = 'person',
  why = '',
  evidence = '',
  undo = null,
  act = actId(),
  root = mainRoot(),
}) {
  const rec = {
    id: act,
    at: new Date().toISOString(),
    action,
    subject,
    by,
    as,
    why: String(why).slice(0, 400),
    evidence: String(evidence).slice(0, 400),
    ...(undo ? { undo } : {}),
  };
  fs.mkdirSync(path.dirname(file(root)), { recursive: true });
  fs.appendFileSync(file(root), `${JSON.stringify(rec)}\n`);
  emitEvent({
    type: 'decision',
    agent: by,
    task: /^T-\d+$/.test(String(subject)) ? subject : undefined,
    msg: `${by} decided ${action}${subject ? ` (${subject})` : ''} as ${as}${why ? `: ${why}` : ''}`.slice(0, 500),
    meta: { act, as },
  });
  return rec;
}
