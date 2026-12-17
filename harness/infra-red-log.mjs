/**
 * harness/infra-red-log.mjs — the records of a classified red (harness/infra-red.mjs): one `reds` row for the stats
 * logbook (harness/stats/spool.mjs, loaded lazily so a missing module costs nothing), the final category of a lane the
 * train handed back (dropCategory, through infra-red.mjs finalCategory), and the infraRetry switch.
 * Nothing here throws into its caller.
 */
import { FAIL_CATEGORIES } from './stats/schema.mjs';
import { finalCategory, isInfraCat, classifyRed } from './infra-red.mjs';
import { cancelledTrainOf } from './truth-qw.mjs';

/**
 * One `reds` row: { train_id, task, stage, tests_n, first_test, fail_category, why }. A category outside the
 * logbook's list (a red that is not yet told apart as the lane's or the target's) is stored as none. Resolves true
 * when written, false otherwise (stats off, no spool module, any error). Callers need not wait for it.
 */
export function spoolRed(root, row = {}) {
  if (!root) return Promise.resolve(false);
  // A red of a train a person cancelled is classified with that fact: `cancelled`, never infra_* or the lane's.
  const cx = row.fail_category === 'cancelled' ? null : cancelledTrainOf(root, row.train_id);
  const cat = cx ? classifyRed({ cancelled: true }).cat : row.fail_category;
  const why = `${cx ? `the train ${cx.train} was cancelled by a person; ` : ''}${String(row.why || '')}`;
  const r = {
    train_id: String(row.train_id || ''), task: String(row.task || ''), stage: String(row.stage || ''),
    tests_n: Number(row.tests_n) || 0, first_test: String(row.first_test || ''),
    fail_category: FAIL_CATEGORIES.includes(cat) ? cat : null, why: why.slice(0, 300),
  };
  return import('./stats/spool.mjs').then((m) => Boolean(m.spool(root, 'reds', r))).catch((err) => {
    console.error(`[stats] a reds row was not written (${err.message})`);
    return false;
  });
}

/** engines.<x>.infraRetry: false turns the retries of an infra red off (classification and telemetry stay). */
export const infraRetryOn = (cfg) => cfg?.infraRetry !== false;

// Drop causes that are no red of the lane's work: it waits, it is out of scope, or a person decides.
const NOT_A_RED = new Set(['waiting', 'scope', 'person']);
/**
 * The final category of a lane a train handed back, from the drop event's own facts (meta: cause, class, cat, flaky,
 * targetRed): infra-red.mjs finalCategory, or null when the drop is not a red (it waits, scope, a person's call).
 */
export function dropCategory(meta = {}) {
  const m = meta && typeof meta === 'object' ? meta : {};
  if (NOT_A_RED.has(m.class)) return null;
  const cat = isInfraCat(m.cat) ? m.cat : m.class === 'machine' || m.cause === 'infra' || m.cause === 'env' ? 'infra_host' : m.cat || null;
  const fc = finalCategory({ cat, harnessError: m.cause === 'harness', flaky: Boolean(m.flaky), targetRed: Boolean(m.targetRed) });
  return FAIL_CATEGORIES.includes(fc) ? fc : null;
}
