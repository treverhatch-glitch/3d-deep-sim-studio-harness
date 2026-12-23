#!/usr/bin/env node
/**
 * harness/director-console/jobs.mjs — work a button starts that takes longer than a click: it runs beside the console, says how far
 * it is, can be
 * stopped, and goes on when the console is closed. One folder each, .studio/jobs/<id>/: job.json (written by the job's own process
 * alone once it runs) and out.log. A program says how far it is with a line "[progress] 3/8 what it does now".
 *   startJob({ root, key, title, steps: [[file, ...args], ...] }) -> { ok, message, id }      one of a key at a time
 *   jobsOf(root) -> [{ id, key, title, status: running|done|failed|stopped, at, share, line, message }]      stopJob(root, id, by)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from '../is-main.mjs';
import { readJson, writeJson } from '../fsafe.mjs';
import { killHolderTree } from '../heavy.mjs';
import { cut } from '../helpers.mjs';
import { liveAs, selfIdentity, spawnedIdentity } from '../proc-identity.mjs';

const SELF = fileURLToPath(import.meta.url);
const HARNESS = path.resolve(path.dirname(SELF), '..');
const KEPT = 20;
const START_MS = 20000;
const home = (root) => path.join(root, '.studio', 'jobs');
const fileOf = (root, id) => path.join(home(root), id, 'job.json');
const no = (message) => ({ ok: false, message });

const textOf = (root, id) => {
  try {
    return fs.readFileSync(path.join(home(root), id, 'out.log'), 'utf8');
  } catch {
    return '';
  }
};
const alive = (j) => (j.pid ? liveAs(j.pid, j.identity) : Date.now() - Date.parse(j.at) < START_MS);

/** A job as the page shows it. */
function seen(root, j) {
  const lines = textOf(root, j.id)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const told = lines
    .map((l) => /^\[progress\] (\d+)\/(\d+) ?(.*)$/.exec(l))
    .filter(Boolean)
    .at(-1);
  const status = j.status === 'running' && !alive(j) ? 'failed' : j.status;
  const step = j.steps.length;
  const inner = told ? Number(told[1]) / Math.max(1, Number(told[2])) : 0;
  return {
    id: j.id,
    key: j.key,
    title: j.title,
    status,
    at: j.at,
    endedAt: j.endedAt || '',
    share: status === 'done' ? 1 : Math.min(1, ((j.step || 0) + inner) / step),
    line: cut(told?.[3] || lines.at(-1) || 'starting', 160),
    message: status === 'running' ? '' : cut(j.message || lines.slice(-3).join(' ') || 'it ended and did not say why', 500),
  };
}

export function jobsOf(root) {
  let ids = [];
  try {
    ids = fs.readdirSync(home(root)).filter((d) => /^J-\d+$/.test(d));
  } catch {
    return [];
  }
  return ids
    .sort((a, b) => Number(b.slice(2)) - Number(a.slice(2)))
    .map((id) => readJson(fileOf(root, id)))
    .filter(Boolean)
    .map((j) => seen(root, j));
}

export function startJob({ root, key, title, steps }) {
  const all = jobsOf(root);
  const same = all.find((j) => j.key === key && j.status === 'running');
  if (same) return no(`"${same.title}" is at work already.`);
  for (const old of all.slice(KEPT))
    if (old.status !== 'running') fs.rmSync(path.join(home(root), old.id), { recursive: true, force: true });
  const id = `J-${1 + Math.max(0, ...all.map((j) => Number(j.id.slice(2))))}`;
  writeJson(fileOf(root, id), { id, key, title, steps, status: 'running', step: 0, at: new Date().toISOString() });
  const out = fs.openSync(path.join(home(root), id, 'out.log'), 'a');
  const child = spawn(process.execPath, [SELF, '--run', id, root], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  fs.closeSync(out);
  return { ok: true, message: `${title}: started.`, id };
}

/** Ends a job and every program it started. */
export function stopJob(root, id, by) {
  const j = /^J-\d+$/.test(id) ? readJson(fileOf(root, id)) : null;
  if (!j) return no(`there is no job ${id}`);
  if (seen(root, j).status !== 'running') return no(`"${j.title}" is not at work.`);
  if (j.pid) killHolderTree({ pid: j.pid, identity: j.identity });
  writeJson(fileOf(root, id), {
    ...readJson(fileOf(root, id)),
    status: 'stopped',
    endedAt: new Date().toISOString(),
    message: `stopped by ${by}`,
  });
  return { ok: true, message: `${j.title}: stopped.` };
}

/** The job's own process: one step after the other, and the first that fails ends it. */
async function run(id, root) {
  const file = fileOf(root, id);
  const j = { ...readJson(file), pid: process.pid, identity: selfIdentity() };
  writeJson(file, j);
  let code = 0;
  for (const [i, [program, ...args]] of j.steps.entries()) {
    j.step = i;
    writeJson(file, j);
    code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.resolve(HARNESS, program), ...args], { cwd: root, windowsHide: true, stdio: 'inherit' });
      Object.assign(j, { child: { pid: child.pid, identity: spawnedIdentity(child.pid, process.execPath) } });
      child.on('error', () => resolve(127));
      child.on('exit', (c) => resolve(c ?? 1));
    });
    if (code) break;
  }
  const last = textOf(root, id)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('[progress]'))
    .slice(-3)
    .join(' ');
  writeJson(file, {
    ...j,
    step: j.steps.length,
    status: code ? 'failed' : 'done',
    endedAt: new Date().toISOString(),
    message: cut(last, 500),
  });
}

if (isMain(import.meta.url) && process.argv[2] === '--run') await run(process.argv[3], process.argv[4]);
