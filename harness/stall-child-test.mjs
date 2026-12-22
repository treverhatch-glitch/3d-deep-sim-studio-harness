/**
 * harness/stall-child-test.mjs — U-1219d-8: active child test-process stall immunity.
 * Inspects a builder session's live child process tree for `dotnet`, `testhost`, or `Unity.exe -batchmode`
 * without ever killing or signalling inspected processes. While a child test process is alive and consuming CPU
 * or writing to its log, the session is treated as progressing up to `studio/game.json#stall.testMaxMin` (default 120).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson } from './fsafe.mjs';

export const DEFAULT_STALL_TEST_MAX_MIN = 120;

/** Read studio/game.json#stall.testMaxMin (default 120). */
export function stallTestMaxMin(root) {
  const v = root ? readJson(path.join(root, 'studio', 'game.json'), null)?.stall?.testMaxMin : undefined;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_STALL_TEST_MAX_MIN;
}

/** True when a process record is a recognized active test runner (`dotnet`, `testhost`, or `Unity.exe -batchmode`). */
export function isTestRunnerProc(p = {}) {
  const name = String(p.name || '').toLowerCase();
  const cmd = String(p.cmd || p.commandLine || '');
  if (/\b(dotnet(?:\.exe)?|testhost(?:\.exe)?)\b/i.test(name) || /\b(dotnet(?:\.exe)?|testhost(?:\.exe)?)\b/i.test(cmd)) {
    return true;
  }
  const isUnity = /\bunity(?:\.exe)?\b/i.test(name) || /\bunity(?:\.exe)?\b/i.test(cmd);
  return isUnity && /-batchmode\b/i.test(cmd);
}

let procCache = { at: 0, rows: [] };
const PROC_CACHE_MS = 10000;

/** Read-only snapshot of OS processes [{ pid, ppid, name, cmd, cpuMs }]. Cached 10s, bounded timeout, never signals. */
export function listOsProcesses(now = Date.now()) {
  if (now - procCache.at < PROC_CACHE_MS && procCache.rows.length) return procCache.rows;
  if (process.platform === 'win32') {
    const cols = 'ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime';
    const ps = `Get-CimInstance Win32_Process | Select-Object ${cols} | ConvertTo-Json -Compress`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 16 * 1024 * 1024,
    });
    if (r.status !== 0 || !r.stdout) return [];
    try {
      const parsed = JSON.parse(r.stdout.trim());
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const out = rows.map((x) => ({
        pid: Number(x.ProcessId), ppid: Number(x.ParentProcessId),
        name: String(x.Name || ''), cmd: String(x.CommandLine || ''),
        cpuMs: Math.round(((Number(x.KernelModeTime) || 0) + (Number(x.UserModeTime) || 0)) / 10000),
      })).filter((x) => Number.isInteger(x.pid) && x.pid > 0);
      procCache = { at: now, rows: out };
      return out;
    } catch { return []; }
  }
  const r = spawnSync('ps', ['-eo', 'pid=,ppid=,times=,comm=,args='], {
    encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0 || !r.stdout) return [];
  const out = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), cpuMs: Number(m[3]) * 1000, name: m[4], cmd: m[5] || m[4] });
  }
  procCache = { at: now, rows: out };
  return out;
}

/** Find all descendant processes of `rootPid` from a process list. */
export function descendantProcesses(rootPid, procs = []) {
  const pid = Number(rootPid);
  if (!Number.isInteger(pid) || pid <= 0) return [];
  const byParent = new Map();
  for (const p of procs) {
    const arr = byParent.get(p.ppid) || [];
    arr.push(p);
    byParent.set(p.ppid, arr);
  }
  const seen = new Set([pid]);
  const queue = [pid];
  const out = [];
  while (queue.length) {
    const cur = queue.shift();
    for (const ch of byParent.get(cur) || []) {
      if (seen.has(ch.pid)) continue;
      seen.add(ch.pid);
      out.push(ch);
      queue.push(ch.pid);
    }
  }
  return out;
}

/** Stat a log file safely: { size, mtimeMs } or null. */
function statLogFile(file) {
  if (!file) return null;
  try { const st = fs.statSync(file); return { size: st.size, mtimeMs: st.mtimeMs }; } catch { return null; }
}

/**
 * Inspect a session's child process tree for an active test runner consuming CPU or writing to its log,
 * bounded by `testMaxMin` (default from studio/game.json#stall.testMaxMin = 120).
 * Returns { active, expired, child?, since?, testMaxMin, why? }.
 */
export function activeTestChildStatus({
  session = {}, prev = null, root = null, now = Date.now(), logFile = null,
  listProcs = null, statLog = statLogFile, testMaxMin = null,
} = {}) {
  const maxMin = Number(testMaxMin) > 0 ? Number(testMaxMin) : stallTestMaxMin(root);
  const pid = Number(session?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return { active: false, expired: false, testMaxMin: maxMin };
  let procs = [];
  try { procs = typeof listProcs === 'function' ? (listProcs(pid) || []) : listOsProcesses(); } catch { procs = []; }
  const tree = descendantProcesses(pid, procs);
  const runners = tree.filter(isTestRunnerProc);
  if (!runners.length) return { active: false, expired: false, testMaxMin: maxMin };
  const child = runners[0];
  const log = statLog(logFile || session?.log || null);
  const prevChild = prev?.testChild || null;
  const samePid = prevChild && prevChild.pid === child.pid;
  const cpuMoved = !samePid || (Number.isFinite(child.cpuMs) && child.cpuMs > Number(prevChild.cpuMs ?? -1));
  const logMoved = Boolean(
    log && (!samePid || log.size > Number(prevChild.logSize ?? -1) || log.mtimeMs > Number(prevChild.logMtimeMs ?? -1)),
  );
  if (!cpuMoved && !logMoved) {
    return { active: false, expired: false, testMaxMin: maxMin, why: 'child test process idle (no CPU or log growth)' };
  }
  const since = prevChild?.since || new Date(now).toISOString();
  const elapsedMin = (now - Date.parse(since)) / 60000;
  if (elapsedMin >= maxMin) {
    return {
      active: false, expired: true, testMaxMin: maxMin, since,
      why: `child test runner (${child.name} pid ${child.pid}) exceeded stall.testMaxMin (${maxMin} min)`,
    };
  }
  return {
    active: true, expired: false, testMaxMin: maxMin, since,
    child: {
      pid: child.pid, name: child.name, cmd: String(child.cmd || '').slice(0, 160),
      cpuMs: Number(child.cpuMs) || 0, since,
      ...(log ? { logSize: log.size, logMtimeMs: log.mtimeMs } : {}),
    },
  };
}
