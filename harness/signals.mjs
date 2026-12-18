/**
 * harness/signals.mjs — the named telemetry signals a studio's logs are audited by.
 *
 * Each signal is one line in .studio/events.jsonl: type "signal.<name>", the facts under `meta`, a short sentence in
 * `msg`. A reader finds every occurrence with one text search for the name. A name outside SIGNALS throws: a misspelt
 * signal would read as "it never happened" in an audit. A log that cannot be written is said on stderr and the caller
 * goes on (the work is worth more than its record).
 */
import { emitEvent } from './event.mjs';

export const SIGNALS = Object.freeze([
  'refused_already_queued', 'parked_laneless', 'auto_lane_resolved',
  'restart_reuse', 'compile_key_hit', 'compile_key_error',
  'post_land_preempted', 'bisect_unit_pinned', 'ladder_step', 'gate2_idle_reason',
  'ram_trace_written', 'stage_reserve_gb', 'media_job_queued',
  'tier_model_picked', 'stats_tick_rows', 'train_cancelled', 'rules_red_verdict',
  'stale_lane_rebased', 'left_out_held', 'lone_overlap_held', 'priority_pick', 'auto_start_expired', 'headroom_guard',
  'rules_limit', 'rules_finish_run', 'rules_timeout',
]);

/**
 * Writes one signal. meta: plain JSON facts (ids, counts, reasons). o: { task, agent, msg, track, emit, warn }.
 * Returns the event written, or null when the log could not be written.
 */
export function signal(name, meta = {}, o = {}) {
  if (!SIGNALS.includes(name)) throw new Error(`unknown signal "${name}": add it to SIGNALS in harness/signals.mjs`);
  const ev = { type: `signal.${name}`, agent: o.agent || 'harness', to: 'overseer', status: 'info', task: o.task || null,
    msg: o.msg || '', meta: { ...meta }, ...(o.track ? { track: o.track } : {}) };
  try {
    return (o.emit || emitEvent)(ev);
  } catch (err) {
    (o.warn || console.error)(`[signals] ${name} could not be written: ${err.message}`);
    return null;
  }
}
