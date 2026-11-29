#!/usr/bin/env node
/**
 * harness/land-hooks.mjs — studio commands run after every landing of an engine train, so a studio script can count it.
 * engines.<x>.onLanded: [{ name, run: "<command: {train} {tasks} {from} {to}>", timeoutMin: 2 }]. {tasks} is a file
 * listing the landed task ids and titles; {from} and {to} are the target's commits. No build is needed.
 * unity-train.mjs calls onLandedStart after a landing; it starts a detached runner and never waits or throws.
 * One event per run (engine.onlanded.done / .failed). A failing or hanging hook (ended at timeoutMin) is recorded
 * and never touches the train. Commands run as harness/studio-cmd.mjs says. Nothing configured: nothing runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { runLimitedSync } from './run-limited.mjs';
import { fill, studioEnv } from './studio-cmd.mjs';

const dirOf = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-on-landed`);
const ev = (engine, type, status, msg, meta = {}) => { try { emitEvent({ type: `engine.onlanded.${type}`, agent: `${engine}-on-landed`, to: status === 'ok' ? undefined : 'producer', status, track: `engine:${engine}`, msg: msg.slice(0, 500), meta: { engine, ...meta } }); } catch { /* the hook stands without its record */ } };

/** The valid hooks of engines.<x>.onLanded: [{ name, run, timeoutMin }]. */
export function hooksOf(root, engine) {
  const list = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.onLanded;
  return (Array.isArray(list) ? list : []).filter((h) => h && /^[A-Za-z0-9._-]+$/.test(String(h.name || '')) && typeof h.run === 'string' && h.run.trim())
    .map((h) => ({ name: h.name, run: h.run, timeoutMin: Number(h.timeoutMin) > 0 ? Number(h.timeoutMin) : 2 }));
}

const titlesOf = async (deps) => {
  if (deps.titles) return deps.titles;
  const t = {};
  try { const q = (await import('./task.mjs')).parseNextQueue(); for (const x of [...q.inProgress, ...q.backlog, ...q.done]) t[x.id] = x.title; } catch { /* ids alone */ }
  return t;
};

/** Run the hooks of one job one after another. Never throws. job: { root, engine, train, hooks, vars, out }. */
export function runHooks(job, env = process.env) {
  for (const h of job.hooks) {
    const meta = { hook: h.name, train: job.train };
    try {
      const log = path.join(job.out, `${h.name}.log`);
      const fd = fs.openSync(log, 'w');
      let r;
      try { r = runLimitedSync(fill(h.run, job.vars), { timeoutMs: Math.round(h.timeoutMin * 60000), cwd: job.root, env: studioEnv(env), stdio: ['ignore', fd, fd] }); } finally { fs.closeSync(fd); }
      const why = r.error?.code === 'ETIMEDOUT' ? `it ran over its ${h.timeoutMin} min limit and was ended` : r.error ? `it could not run: ${r.error.message}` : r.status !== 0 ? `it exited with ${r.status}` : '';
      if (why) ev(job.engine, 'failed', 'warn', `On-landed hook ${h.name} (train ${job.train}) failed: ${why}. Its log: ${log.split(path.sep).join('/')}`, meta);
      else ev(job.engine, 'done', 'ok', `On-landed hook ${h.name} (train ${job.train}) done`, meta);
    } catch (e) { ev(job.engine, 'failed', 'warn', `On-landed hook ${h.name} (train ${job.train}) failed: ${e?.message || e}`, meta); }
  }
}

/** Called by the train after a landing. { started } or { why }. Never throws. deps (tests): { spawn, titles }. */
export async function onLandedStart({ root, engine, train, tasks = [], from = null, to, env = process.env, deps = {} }) {
  try {
    const hooks = hooksOf(root, engine);
    if (!hooks.length) return { why: 'none configured' };
    const out = path.join(dirOf(root, engine), String(train));
    fs.mkdirSync(out, { recursive: true });
    const titles = await titlesOf(deps);
    const tasksFile = path.join(out, 'tasks.txt');
    fs.writeFileSync(tasksFile, `${tasks.map((t) => `${t} ${String(titles[t] || '').replace(/\s+/g, ' ').trim()}`.trim()).join('\n')}\n`);
    const jobFile = path.join(out, 'job.json');
    fs.writeFileSync(jobFile, `${JSON.stringify({ root, engine, train, hooks, out, vars: { train: String(train), tasks: tasksFile, from: from || '', to: to || '' } })}\n`);
    const child = (deps.spawn || spawn)(process.execPath, [fileURLToPath(import.meta.url), 'run', jobFile], { cwd: root, env: studioEnv(env), detached: true, stdio: 'ignore', windowsHide: true });
    child.on?.('error', (e) => ev(engine, 'failed', 'warn', `On-landed hooks (train ${train}) could not start: ${e.message}`, { train }));
    child.unref?.();
    if (!child.pid) throw new Error('the runner did not start');
    return { started: true };
  } catch (e) {
    ev(engine, 'failed', 'warn', `On-landed hooks (train ${train}) could not start: ${e?.message || e}`, { train });
    return { why: String(e?.message || e) };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) && process.argv[2] === 'run' && process.argv[3]) {
  const job = readJson(path.resolve(process.argv[3]), null);
  if (job?.hooks) runHooks(job, { ...process.env });
  import('./exit-drain.mjs').then((m) => m.exitWhenDrained(0));
}
