/**
 * harness/rules-slow.mjs — 3.00: a rules shard or part that runs past twice its usual time (the median of its recorded
 * runs; none on record: no alarm) raises one alarm: one engine.rules.slow event, and a line in `train status` and
 * `rules show` while it runs. Nothing is ended: its time limit stays as it was. What runs now is in
 * .studio/engine/<x>-rules-running.json; a small detached watcher per run wakes at twice the usual time.
 *   node harness/rules-slow.mjs <job json>   (the watcher; slowStart starts it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readJson, writeAtomic } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { pidAlive } from './proc-identity.mjs';
import { engineFileOf } from './helpers.mjs';

const SELF = fileURLToPath(import.meta.url);
const fileOf = engineFileOf('rules-running.json');
const edit = (root, engine, fn) => { try { const j = readJson(fileOf(root, engine), null) || {}; fn(j); fs.mkdirSync(path.dirname(fileOf(root, engine)), { recursive: true }); writeAtomic(fileOf(root, engine), `${JSON.stringify(j)}\n`); } catch { /* the alarm is a help, never a requirement */ } };
const mins = (ms) => { const m = ms / 60000; return m >= 10 ? Math.round(m) : Math.round(m * 100) / 100; };
let seq = 0;

/** The line of one run past twice its usual time, or ''. */
const lineOf = (x, now) => (now - x.since > 2 * x.usual * 1000 ? `${x.filter} has run ${mins(now - x.since)} min, ${Math.round(((now - x.since) / 1000 / x.usual) * 10) / 10} times its usual ${mins(x.usual * 1000)}` : '');

/** Start watching one run of `filter` (usualSec: its usual seconds, or null). { stop() }, called when the run ends. */
export function slowStart(root, engine, { filter, usualSec, train = '' }) {
  if (!(Number(usualSec) > 0)) return { stop() {} };
  const id = `${process.pid}-${Date.now()}-${++seq}`;
  const since = Date.now();
  let w = null;
  try {
    w = spawn(process.execPath, [SELF, JSON.stringify({ root, engine, id, wakeAt: since + 2 * usualSec * 1000 + 200 })], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
    w.on('error', () => {}); w.unref();
  } catch { w = null; }
  edit(root, engine, (j) => { for (const k of Object.keys(j)) if (!pidAlive(j[k].owner)) delete j[k]; j[id] = { filter, since, usual: Number(usualSec), train, owner: process.pid, watcher: w?.pid || 0 }; });
  return { stop() { edit(root, engine, (j) => { delete j[id]; }); try { if (w?.pid) process.kill(w.pid); } catch { /* it ended */ } } };
}

/** The lines for train status and rules show: each run going on now past twice its usual time. */
export function slowLines(root, engine, now = Date.now()) {
  const j = readJson(fileOf(root, engine), null) || {};
  return Object.values(j).filter((x) => x && pidAlive(x.owner)).map((x) => lineOf(x, now)).filter(Boolean);
}

/** 3.40 (v): where a split check is, for train status (display only): { total, done, names } while it runs, null to clear. */
export function runNote(root, engine, rec) { edit(root, engine, (j) => { if (rec) j._run = { ...rec, owner: process.pid }; else delete j._run; }); }

/** The line for train status while a split check runs: "rules check: 41 of 69 parts done, 3 running (A, B, C)", or ''. */
export function runLine(root, engine) {
  const r = (readJson(fileOf(root, engine), null) || {})._run;
  if (!r || !pidAlive(r.owner) || !(r.total > 0) || !Array.isArray(r.names)) return '';
  const n = r.names.slice(0, 6).join(', ');
  return `rules check: ${Math.min(Math.max(0, Number(r.done) || 0), r.total)} of ${r.total} parts done, ${r.names.length} running${n ? ` (${n}${r.names.length > 6 ? ', ...' : ''})` : ''}`;
}

async function watch(job) {
  await new Promise((r) => { setTimeout(r, Math.max(0, job.wakeAt - Date.now())); });
  const x = (readJson(fileOf(job.root, job.engine), null) || {})[job.id];
  if (!x || x.told || !pidAlive(x.owner)) return;
  const line = lineOf(x, Date.now());
  if (!line) return;
  edit(job.root, job.engine, (j) => { if (j[job.id]) j[job.id].told = true; });
  try { emitEvent({ type: 'engine.rules.slow', agent: `${job.engine}-train`, track: `engine:${job.engine}`, status: 'warn', msg: `${job.engine} rules check: ${line} (its time limit stays as it is)`, meta: { engine: job.engine, filter: x.filter, usualSec: x.usual, sinceMin: mins(Date.now() - x.since), train: x.train } }); } catch { /* said in the lines */ }
}

if (isMain(import.meta.url)) watch(JSON.parse(process.argv[2] || '{}')).then(() => process.exit(0), () => process.exit(1));
