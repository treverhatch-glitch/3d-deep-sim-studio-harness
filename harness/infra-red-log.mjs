/**
 * harness/infra-red-log.mjs — the records of a classified red (harness/infra-red.mjs): one `reds` row for the stats
 * logbook (harness/stats/spool.mjs, loaded lazily so a missing module costs nothing), and the infraRetry switch.
 * Nothing here throws into its caller.
 */

/**
 * One `reds` row: { train_id, task, stage, tests_n, first_test, fail_category, why }. Resolves true when written,
 * false otherwise (stats off, no spool module, any error). Callers need not wait for it.
 */
export function spoolRed(root, row = {}) {
  if (!root) return Promise.resolve(false);
  const r = {
    train_id: String(row.train_id || ''), task: String(row.task || ''), stage: String(row.stage || ''),
    tests_n: Number(row.tests_n) || 0, first_test: String(row.first_test || ''),
    fail_category: String(row.fail_category || 'unknown'), why: String(row.why || '').slice(0, 300),
  };
  return import('./stats/spool.mjs').then((m) => Boolean(m.spool(root, 'reds', r))).catch(() => false);
}

/** engines.<x>.infraRetry: false turns the retries of an infra red off (classification and telemetry stay). */
export const infraRetryOn = (cfg) => cfg?.infraRetry !== false;
