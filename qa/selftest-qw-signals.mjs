/**
 * qa/selftest-qw-signals.mjs — the named telemetry signals: one event line each, unknown names refused, a log that
 * cannot be written does not stop the caller.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftest({ dir, report }) {
  const { signal, SIGNALS } = await import(pathToFileURL(path.join(dir, 'harness', 'signals.mjs')).href);
  const seen = [];
  const ev = signal('ladder_step', { from: 8, to: 10 }, { task: 'T-1', msg: 'green', emit: (e) => { seen.push(e); return e; } });
  report('QW-0: a signal is one event of type signal.<name> with its facts under meta',
    ev?.type === 'signal.ladder_step' && ev.meta.to === 10 && ev.task === 'T-1' && seen.length === 1, JSON.stringify(ev));
  let threw = '';
  try { signal('ladder_stepp', {}); } catch (err) { threw = err.message; }
  report('QW-0: a name outside SIGNALS throws and names the list', /unknown signal "ladder_stepp"/.test(threw), threw);
  const warned = [];
  const lost = signal('restart_reuse', { kept: 3 }, { emit: () => { throw new Error('disk full'); }, warn: (m) => warned.push(m) });
  report('QW-0: a log that cannot be written is said once and returns null', lost === null && /restart_reuse could not be written: disk full/.test(warned[0] || ''), warned.join('|'));
  const need = ['refused_already_queued', 'parked_laneless', 'auto_lane_resolved', 'restart_reuse', 'compile_key_hit', 'compile_key_error',
    'post_land_preempted', 'bisect_unit_pinned', 'ladder_step', 'gate2_idle_reason', 'ram_trace_written', 'stage_reserve_gb',
    'media_job_queued', 'tier_model_picked', 'stats_tick_rows', 'train_cancelled', 'rules_red_verdict'];
  report('QW-0: every signal the 12-17 packet asks for is registered', need.every((n) => SIGNALS.includes(n)), need.filter((n) => !SIGNALS.includes(n)).join());
}
