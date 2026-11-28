/**
 * harness/upgrade-trial.mjs — 3.0: the first train of each kind after a harness upgrade is a trial.
 * `npm run upgrade -- --merge` writes .studio/upgrade-trial.json: { from, to, backup, by, at, pending: [kinds], failed }.
 * A train that ENDS by itself (green, red, hand-backs) passes the trial for its kind. A train that ends by a harness
 * error (an uncaught error, a crash exit, a death record) fails it: automatic starts for that kind pause (the drain's
 * place in the train daemon and the Line Producer), one alert goes out, and a person rolls back or carries on.
 * A cancel, a signal or a refusal (memory, drain, busy) settles nothing. No marker file: nothing else is read.
 * A leaf module: train.mjs and unity-train.mjs call trialRun() once; nothing here imports them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, readRecentEvents } from './event.mjs';
import { readJson, writeAtomic } from './fsafe.mjs';
import { queueNotice } from './comm-notice.mjs';

export const trialFile = (root) => path.join(root, '.studio', 'upgrade-trial.json');
export const readTrial = (root) => readJson(trialFile(root), null);
const first = (s) => String(s ?? '').split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 200) || 'no message';
const save = (root, t) => {
  if (!t.pending.length && !Object.keys(t.failed).length) { fs.rmSync(trialFile(root), { force: true }); return; }
  fs.mkdirSync(path.dirname(trialFile(root)), { recursive: true });
  writeAtomic(trialFile(root), `${JSON.stringify(t, null, 2)}\n`);
};

/** An upgrade just merged: every kind (web and each engine) waits for its first train. */
export function startTrial(root, { from, to, backup = null, by = '', kinds = ['web'], now = Date.now() }) {
  save(root, { from, to, backup, by, at: new Date(now).toISOString(), pending: [...new Set(kinds)], failed: {} });
}

/** `trial clear` and a rollback: the marker goes. True when there was one. */
export function clearTrial(root) {
  const had = fs.existsSync(trialFile(root));
  fs.rmSync(trialFile(root), { force: true });
  return had;
}

/** Settle <kind>'s trial once: { ok } passes it, { error } fails it. Null when that kind has none pending. */
export function settleTrial(root, kind, { ok = false, error = '', train = null, now = Date.now() } = {}) {
  const t = readTrial(root);
  if (!t || !t.pending?.includes(kind)) return null;
  t.pending = t.pending.filter((k) => k !== kind);
  t.failed ||= {};
  if (ok) {
    emitEvent({ type: 'upgrade.trial.passed', agent: 'upgrade', to: 'producer', status: 'ok', msg: `The first ${kind} train on ${t.to} ended by itself: the upgrade passes its trial for ${kind}.`, meta: { kind, train, from: t.from, to: t.to } });
  } else {
    const why = first(error);
    t.failed[kind] = { at: new Date(now).toISOString(), error: why, train };
    const text = `The first ${kind} train on ${t.to} ended with a harness error: ${why}. Trains are paused. Roll back: npm run upgrade -- --rollback --by <you>; or carry on: npm run upgrade -- trial clear --by <you>`;
    emitEvent({ type: 'upgrade.trial.failed', agent: 'upgrade', to: 'producer', status: 'error', msg: text.slice(0, 600), meta: { kind, train, from: t.from, to: t.to, backup: t.backup, error: why } });
    try { queueNotice({ key: `upgrade-trial:${kind}:${t.to}`, text, kind: 'alert', root }); } catch { /* the event stands */ }
  }
  save(root, t);
  return { ok, kind, left: t.pending };
}

/** Why automatic <kind> trains do not start ('' when they do). First notices a web train a reaper recorded dead. */
export function trialPause(root, kind) {
  let t = readTrial(root);
  if (!t) return '';
  if (kind === 'web' && t.pending?.includes('web')) {
    const evs = readRecentEvents(3000).filter((e) => /^task\.train\.(died|cancelled)$/.test(e.type) && Date.parse(e.ts) >= Date.parse(t.at));
    const cancelled = new Set(evs.filter((e) => e.type === 'task.train.cancelled').map((e) => e.meta?.train));
    const dead = evs.find((e) => e.type === 'task.train.died' && !cancelled.has(e.meta?.train) && !/^stopped by SIG/.test(String(e.meta?.cause || '')));
    if (dead) { settleTrial(root, 'web', { error: dead.meta?.cause || dead.msg, train: dead.meta?.train }); t = readTrial(root); }
  }
  const f = t?.failed?.[kind];
  return f ? `the first ${kind} train on ${t.to} ended with a harness error (${f.error}); npm run upgrade -- trial clear --by <you>` : '';
}

/** What `npm run upgrade -- trial` and the owner page say: [] when there is no trial. */
export function trialLines(root) {
  const t = readTrial(root);
  if (!t) return [];
  const failed = Object.entries(t.failed || {});
  return [
    `Upgrade trial: ${t.from} -> ${t.to} (by ${t.by || '?'}, ${String(t.at).slice(0, 16).replace('T', ' ')} UTC${t.backup ? `, backup ${t.backup}` : ''}).`,
    ...(t.pending?.length ? [`Waiting for the first train of: ${t.pending.join(', ')}.`] : []),
    ...failed.map(([k, f]) => `FAILED ${k}: the first train ended with a harness error: ${f.error}. Automatic ${k} trains are paused. Roll back: npm run upgrade -- --rollback --by <you>; or carry on: npm run upgrade -- trial clear --by <you>`),
  ];
}

const SIGNAL_EXIT = new Set([129, 130, 149]);
/**
 * Run a train <run> and settle its trial. A done event of this process's train, not a dry run, cancel or refusal, passes;
 * a throw, an uncaught error or a crash exit fails. With no pending trial for <kind> it is just run().
 */
export async function trialRun(root, kind, run) {
  if (!readTrial(root)?.pending?.includes(kind)) return run();
  const t0 = Date.now();
  let settled = false;
  let seen = '';
  const mon = (e) => { seen = first(e?.message || e); };
  const onExit = (code) => {
    if (settled || !code || SIGNAL_EXIT.has(code)) return;
    settled = true;
    try { settleTrial(root, kind, { error: seen || `the process exited (code ${code}) mid-train` }); } catch { /* exiting */ }
  };
  process.on('uncaughtExceptionMonitor', mon);
  process.on('exit', onExit);
  let res;
  try {
    res = await run();
  } catch (e) {
    settled = true;
    settleTrial(root, kind, { error: e?.message || String(e) });
    throw e;
  } finally {
    process.off('uncaughtExceptionMonitor', mon);
    process.off('exit', onExit);
  }
  settled = true;
  const bad = !res || res.cancelled || res.killed || res.refused || res.notRun || res.busy || res.drained || res.restarted;
  const mine = new RegExp(`-${process.pid}(-\\d+)?$`);
  const done = bad ? null : readRecentEvents(3000).find((e) => /^task\.train\.(.+\.)?done$/.test(e.type) && Date.parse(e.ts) >= t0 - 1000 && mine.test(String(e.meta?.train || '')) && !e.meta?.dryRun && !e.meta?.cancelled && !e.meta?.killed && !e.meta?.refused && !e.meta?.notRun);
  if (done) settleTrial(root, kind, { ok: true, train: done.meta.train });
  return res;
}
