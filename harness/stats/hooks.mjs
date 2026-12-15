/**
 * harness/stats/hooks.mjs — the one-call hooks other harness code makes into the stats logbook. Each one only appends to
 * a spool (spool.mjs): no database is opened, nothing is thrown into the caller, and with `"stats": false` in
 * studio/game.json nothing is written. Measuring (memory, queues, sessions) stays with the caller; these only shape rows.
 */
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot } from '../event.mjs';
import { spool, spoolPerMinute, minuteDue, statsOn } from './spool.mjs';

const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const who = (env = process.env) => env.STUDIO_LOCK_OWNER || env.STUDIO_AGENT || 'person';

/** gate_usage: one row per gate a gate run decided (rows of scripts/run-gates.mjs) and one per gate it skipped. */
export function gateUsage(root, rows = [], skipped = [], { caller = who(), now = Date.now() } = {}) {
  try {
    if (!statsOn(root)) return 0;
    let n = 0;
    for (const r of rows) {
      const result = r.cached || r.notRun ? 'skip' : r.ok ? 'pass' : r.required === false ? 'error' : 'block';
      if (spool(root, 'gate_usage', { gate: r.id, result, ms: r.cached ? 0 : num(r.ms), caller }, { now })) n++;
    }
    for (const s of skipped) {
      const gate = String(s).replace(/\s*\(.*$/, '');
      if (gate && spool(root, 'gate_usage', { gate, result: 'skip', ms: 0, caller }, { now })) n++;
    }
    return n;
  } catch { return 0; }
}

/** The source a finished train stage is recorded under. */
const stageSource = (name) => (name === 'deciding' ? 'deciding' : name === 'overseer window' ? 'overseer_window' : 'finished_stages');

/** train_stages: one finished stage of a running train (its seconds and the train's total so far). */
export function trainStageDone(root, { train_id, engine = null, stage, seconds, total_seconds, now = Date.now() }) {
  try {
    return spool(root, 'train_stages', { train_id, engine, stage, status: 'done', seconds: num(seconds),
      total_seconds: num(total_seconds), source: stageSource(stage) }, { now });
  } catch { return false; }
}

/** train_stages: the stages a land run reported (name, status, seconds), with a running total, source land_stages. */
export function landStages(root, { train_id, engine = null, stages = [], now = Date.now() }) {
  try {
    if (!Array.isArray(stages) || !stages.length || !statsOn(root)) return 0;
    let total = 0;
    let n = 0;
    for (const s of stages) {
      if (!s || !s.name) continue;
      const seconds = num(s.seconds);
      total += seconds || 0;
      const row = { train_id, engine, stage: String(s.name), status: s.status ? String(s.status) : null, seconds,
        total_seconds: Math.round(total * 1000) / 1000, source: 'land_stages' };
      if (spool(root, 'train_stages', row, { now })) n++;
    }
    return n;
  } catch { return 0; }
}

/**
 * Marks a lane's job record with what the train verified (landed or handed back). Only the deterministic train or gate
 * calls it; fail_category stays NULL unless a classifier gives one.
 */
export function stampJob(root, { task, train_id = null, verified_outcome, fail_category = null, now = Date.now() }) {
  try {
    if (!task || !verified_outcome) return false;
    return spool(root, 'job_stamps', { task, train_id, verified_outcome, fail_category }, { now });
  } catch { return false; }
}

/** True when a supervisor pass should measure for the per-minute samples (stats on, a minute since the last). */
export function samplesDue(root, now = Date.now()) {
  try { return statsOn(root) && (minuteDue(root, 'queue_health', now) || minuteDue(root, 'resources', now)); } catch { return false; }
}

/** queue_health: at most one row a minute. waiting_on_train is 1 when lanes wait in a train queue or a train runs. */
export function queueHealth(root, { builders_busy, slots, queued_lanes, train_running }, { now = Date.now() } = {}) {
  const row = { builders_busy: num(builders_busy), slots: num(slots), queued_lanes: num(queued_lanes),
    train_running: train_running ? 1 : 0, waiting_on_train: num(queued_lanes) > 0 || train_running ? 1 : 0 };
  return spoolPerMinute(root, 'queue_health', row, { now });
}

/** resources: at most one sample a minute from machine-headroom's probe figures (GB) and the free disk. */
export function resourcesSample(root, { availGb, commitUsedGb, commitLimitGb, diskFreeGb }, { now = Date.now() } = {}) {
  const row = { commit_used_gb: num(commitUsedGb), commit_limit_gb: num(commitLimitGb), ram_free_gb: num(availGb),
    disk_free_gb: num(diskFreeGb), source: 'machine-headroom' };
  return spoolPerMinute(root, 'resources', row, { now });
}

/**
 * The exact sizes of a session's first prompt, for its session.start event: role (the stable prefix), brief (the part
 * written for this session) and task (the task's brief file, when it has one). Undefined with stats off.
 */
export function promptCharsOf({ stable = '', volatile = '', task = null, root = process.cwd() } = {}) {
  try {
    if (!statsOn(root)) return undefined;
    let taskChars = null;
    if (task && /^[\w.-]+$/.test(String(task))) {
      const f = path.join(boardRoot(root), '.studio', 'briefs', `${task}.md`);
      try { taskChars = fs.readFileSync(f, 'utf8').length; } catch { taskChars = null; }
    }
    return { role: String(stable).length, brief: String(volatile).length, task: taskChars };
  } catch { return undefined; }
}
