/**
 * harness/ram-hogs.mjs — which processes hold the machine's memory while a land run waits for it. Read-only: it names them,
 * it never ends one. topHogs gives the largest ones that are not the studio's own; a process a studio session started is left
 * out too, unless it holds STRAY_GB or more (then it says whose it is). Orphans, whose starter is gone, are nobody's.
 *   node harness/ram-hogs.mjs note --file <x-land-wait.json> --root <studio> --pid <the land run>
 * harness/land-waits.mjs starts this beside a waiting run: it writes <x>-land-hogs.json for `train status`, and once per
 * wait, after train.landWait.hogAlertMin, puts one notice on the Studio Status with one engine.land.ram_wait event.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listProcesses, psEnv, winProcsFrom } from './proc-identity.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { queueNotice } from './comm-notice.mjs';
import { emitEvent } from './event.mjs';
import { landSettings } from './config-schemas/land.mjs';
import { hogsFile, hogText } from './land-waits.mjs';

const GB = 1024 ** 3;
export const STRAY_GB = 4;
export const HOGS = 3;
const MIN_GB = 0.1;
const LIST_MS = 60000;

/** Windows: every process with its working set, in one query (one more line per process: "ws|<pid>|<bytes>"). */
function winProcs() {
  const script = "'self|' + $PID; Get-CimInstance Win32_Process | ForEach-Object { $ms = '';"
    + ' if ($_.CreationDate) { $ms = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() };'
    + " '{0}|{1}|{2}|{3}' -f $_.ProcessId, $_.ParentProcessId, $ms, $_.Name; 'ws|{0}|{1}' -f $_.ProcessId, $_.WorkingSetSize }";
  const t0 = Date.now();
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: psEnv(), encoding: 'utf8', timeout: LIST_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`the process list could not be read (${r.error?.code || `exit ${r.status}`})`);
  return withSizes(winProcsFrom(r.stdout, t0), r.stdout);
}

/** The "ws|<pid>|<bytes>" lines of a listing on its processes: [{ pid, ppid, start, cmd, gb }]. */
export function withSizes(procs, stdout) {
  const ws = new Map([...String(stdout).matchAll(/^ws\|(\d+)\|(\d+)\s*$/gm)].map((m) => [Number(m[1]), Number(m[2]) / GB]));
  return procs.map((p) => ({ ...p, gb: ws.get(p.pid) ?? null }));
}

/** Every process now with its resident memory: [{ pid, ppid, start, cmd, gb }]. Throws when the OS cannot be asked. */
export function processSizes({ platform = process.platform } = {}) {
  if (platform === 'win32') return winProcs();
  const procs = listProcesses();
  if (platform !== 'linux') {
    const r = spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'rss='],
      { encoding: 'utf8', timeout: LIST_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    if (r.error || r.status !== 0) throw new Error(`ps could not be read (${r.error?.code || `exit ${r.status}`})`);
    return withSizes(procs, String(r.stdout).replace(/^\s*(\d+)\s+(\d+)\s*$/gm, (_, pid, kb) => `ws|${pid}|${Number(kb) * 1024}`));
  }
  const rss = (pid) => {
    let text = '';
    try { text = fs.readFileSync(`/proc/${pid}/status`, 'utf8'); } catch { return null; } // it ended since the listing
    const kb = /^VmRSS:\s+(\d+) kB/m.exec(text)?.[1];
    return kb ? Number(kb) * 1024 / GB : null;
  };
  return procs.map((p) => ({ ...p, gb: rss(p.pid) }));
}

/** The studio's own programs now: Map pid -> name (session records, the locks' holders, the supervisor). */
export function studioPids(root) {
  const out = new Map();
  const add = (pid, name) => { if (Number(pid) > 0 && !out.has(Number(pid))) out.set(Number(pid), name); };
  const each = (dir, ext) => {
    try { return fs.readdirSync(path.join(root, '.studio', dir)).filter((n) => n.endsWith(ext)); } catch (e) {
      if (e.code !== 'ENOENT') process.stderr.write(`[ram-hogs] .studio/${dir} could not be listed: ${e.message}\n`);
      return [];
    }
  };
  for (const n of each('agents', '.json')) {
    const s = readJson(path.join(root, '.studio', 'agents', n), null);
    if (s?.status === 'running') for (const k of ['pid', 'runnerPid']) add(s[k], `session ${n.slice(0, -5)}`);
  }
  for (const n of each('locks', '.lock')) {
    add(readJson(path.join(root, '.studio', 'locks', n), null)?.pid, `the harness (${n.slice(0, -5)})`);
  }
  add(readJson(path.join(root, '.studio', 'supervisor.json'), null)?.pid, 'the supervisor');
  return out;
}

/** Who a process belongs to: { kind: 'land' | 'studio' | '', name }. A parent that started after its child is another program. */
function ownerOf(p, by, land, studio) {
  const seen = new Set();
  for (let x = p; x && !seen.has(x.pid); x = by.get(x.ppid)) {
    if (x !== p && Number.isFinite(x.start) && Number.isFinite(p.start) && x.start > p.start + 1000) break;
    seen.add(x.pid);
    if (land.has(x.pid)) return { kind: 'land', name: '' };
    if (studio.has(x.pid)) return { kind: 'studio', name: studio.get(x.pid) };
  }
  return { kind: '', name: '' };
}

/**
 * The largest processes that are not the studio's: [{ pid, name, gb, start, from? }], at most n. procs: processSizes's;
 * land: the run's own pids (it and all it started are left out); studio: studioPids's.
 */
export function topHogs({ procs, land = [], studio = new Map(), n = HOGS }) {
  const by = new Map(procs.map((p) => [p.pid, p]));
  const mine = new Set(land.map(Number));
  const row = (p) => ({ pid: p.pid, name: p.cmd || '?', gb: Math.round(p.gb * 10) / 10, start: p.start || null });
  return procs.filter((p) => p.gb >= MIN_GB && !p.zombie).sort((a, b) => b.gb - a.gb).flatMap((p) => {
    const o = ownerOf(p, by, mine, studio);
    if (o.kind === 'land' || (o.kind === 'studio' && (studio.has(p.pid) || p.gb < STRAY_GB))) return [];
    return [{ ...row(p), ...(o.name ? { from: o.name } : {}) }];
  }).slice(0, n);
}

/**
 * One look for a waiting run: writes the largest processes by its wait's file and says the alert when the wait is long
 * enough, once per wait. deps: { procs(), notice, emit, now }. Returns the record written, or null (no run waits).
 */
export function noteHogs({ file, root, pid = 0, deps = {} }) {
  const now = deps.now ?? Date.now();
  const wait = readJson(file, null);
  if (!wait?.waiting) return null;
  const at = hogsFile(file);
  const was = readJson(at, null);
  const told = was?.since === wait.since && was.told === true;
  let hogs = null; let why = '';
  try { hogs = topHogs({ procs: (deps.procs || processSizes)(), land: [pid, process.pid], studio: studioPids(root) }); } catch (e) {
    why = String(e?.message || e).slice(0, 200);
    process.stderr.write(`[ram-hogs] ${why}\n`);
  }
  const due = !told && wait.waitedMin >= landSettings(readJson(path.join(root, 'studio', 'game.json'), {})).landWait.hogAlertMin;
  const rec = { since: wait.since, at: now, hogs, ...(why ? { why } : {}), told: told || due };
  writeJson(at, rec);
  if (due) sayHogs({ root, wait, hogs, why, deps });
  return rec;
}

function sayHogs({ root, wait, hogs, why, deps }) {
  const list = hogs?.length ? hogs.map(hogText).join('; ') : why || 'no other process holds 0.1 GB or more';
  const free = wait.freeGb ?? '?';
  const text = `The ${wait.engine} land run${wait.train ? ` of train ${wait.train}` : ''} has waited ${wait.waitedMin} min for RAM `
    + `(needs ${wait.needGb ?? '?'} GB, ${free} GB free). Largest other processes: ${list}. The harness ends none of them: `
    + 'close what is not needed and the run goes on by itself.';
  const facts = Object.fromEntries(['engine', 'train', 'waitedMin', 'needGb', 'freeGb'].map((k) => [k, wait[k]]));
  (deps.notice || queueNotice)({ key: `land-ram-wait:${wait.engine}:${wait.since}`, text, root });
  (deps.emit || emitEvent)({ type: 'engine.land.ram_wait', agent: 'gates', to: 'producer', status: 'warn', track: `engine:${wait.engine}`,
    msg: text.slice(0, 600), meta: { ...facts, hogs } });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : ''; };
  if (process.argv[2] !== 'note' || !flag('file') || !flag('root')) {
    console.error('usage: node harness/ram-hogs.mjs note --file <x-land-wait.json> --root <studio> [--pid <the land run>]');
    process.exit(2);
  }
  noteHogs({ file: path.resolve(flag('file')), root: path.resolve(flag('root')), pid: Number(flag('pid')) || 0 });
}
